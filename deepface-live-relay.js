const crypto = require('node:crypto');

const DEVICE_ID_PATTERN = /^[a-f0-9]{32}$/;
const PAIRING_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,64}$/;
const MODEL_ID_PATTERN = /^[A-Za-z0-9._ -]{1,128}\.dfm$/i;
const MAX_MODELS = 64;
const MAX_CONNECTORS = 8;
const MAX_PENDING_CONNECTIONS = 16;

function isValidModelId(value) {
    return typeof value === 'string' && MODEL_ID_PATTERN.test(value);
}

function normalizeModels(models) {
    if (!Array.isArray(models) || models.length > MAX_MODELS) return null;
    const result = [];
    const seen = new Set();
    for (const model of models) {
        if (!model || !isValidModelId(model.id) ||
            typeof model.name !== 'string' || model.name.length < 1 || model.name.length > 128 ||
            seen.has(model.id)) return null;
        seen.add(model.id);
        result.push({ id: model.id, name: model.name });
    }
    return result;
}

function safeEqual(left, right) {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

class DeepFaceLiveRelay {
    constructor(WebSocket) {
        this.WebSocket = WebSocket;
        this.connectors = new Map();
        this.pendingSockets = new Set();
    }

    attach(socket) {
        if (this.pendingSockets.size >= MAX_PENDING_CONNECTIONS) {
            socket.close(1013, 'Trop de connexions en attente');
            return;
        }
        const context = { socket, connectorId: null, handshakeTimer: null };
        this.pendingSockets.add(socket);
        context.handshakeTimer = setTimeout(() => {
            if (!context.connectorId && socket.readyState === this.WebSocket.OPEN) {
                socket.close(1008, 'Identification du connecteur expirée');
            }
        }, 10000);
        context.handshakeTimer.unref?.();
        socket.on('message', message => this.handleMessage(context, message));
        socket.once('close', () => this.remove(context));
        socket.once('error', () => this.remove(context));
    }

    handleMessage(context, message) {
        let request;
        try {
            request = JSON.parse(message.toString());
        } catch {
            context.socket.close(1007, 'Message JSON invalide');
            return;
        }
        if (!request || typeof request !== 'object' || Array.isArray(request)) {
            context.socket.close(1008, 'Message invalide');
            return;
        }

        if (!context.connectorId) {
            this.register(context, request);
            return;
        }

        const connector = this.connectors.get(context.connectorId);
        if (!connector || connector.socket !== context.socket) {
            context.socket.close(1008, 'Connecteur remplacé');
            return;
        }
        if (request.type === 'status') {
            const models = normalizeModels(request.models);
            if (!models || typeof request.localAvailable !== 'boolean') {
                context.socket.close(1008, 'État du connecteur invalide');
                return;
            }
            connector.models = models;
            connector.localAvailable = request.localAvailable;
            connector.selectedModelId = models.some(model => model.id === request.selectedModelId)
                ? request.selectedModelId
                : null;
            connector.lastSeenAt = Date.now();
            return;
        }
        if (request.type === 'command_result') {
            connector.lastCommand = {
                requestId: typeof request.requestId === 'string' ? request.requestId.slice(0, 64) : '',
                accepted: request.accepted === true,
                message: typeof request.message === 'string' ? request.message.slice(0, 180) : ''
            };
            connector.lastSeenAt = Date.now();
            return;
        }
        context.socket.close(1008, 'Type de message non autorisé');
    }

    register(context, request) {
        const deviceName = typeof request.deviceName === 'string'
            ? request.deviceName.replace(/[\x00-\x1f\x7f]/g, '').trim()
            : '';
        const models = normalizeModels(request.models);
        if (request.type !== 'hello' ||
            typeof request.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(request.deviceId) ||
            typeof request.pairingToken !== 'string' || !PAIRING_TOKEN_PATTERN.test(request.pairingToken) ||
            deviceName.length < 1 || deviceName.length > 64 ||
            !models || typeof request.localAvailable !== 'boolean') {
            context.socket.close(1008, 'Identification du connecteur invalide');
            return;
        }
        const existing = this.connectors.get(request.deviceId);
        if (existing && existing.socket.readyState === this.WebSocket.OPEN &&
            !safeEqual(existing.pairingToken, request.pairingToken)) {
            context.socket.close(1008, 'Identifiant de connecteur déjà utilisé');
            return;
        }
        if (!existing && this.connectors.size >= MAX_CONNECTORS) {
            context.socket.close(1013, 'Trop de connecteurs actifs');
            return;
        }
        if (existing && existing.socket !== context.socket) existing.socket.terminate();

        const connector = {
            socket: context.socket,
            deviceId: request.deviceId,
            pairingToken: request.pairingToken,
            deviceName,
            pairingPreview: request.pairingToken.slice(0, 6),
            models,
            localAvailable: request.localAvailable,
            selectedModelId: models.some(model => model.id === request.selectedModelId)
                ? request.selectedModelId
                : null,
            connectedAt: Date.now(),
            lastSeenAt: Date.now(),
            lastSelectionAt: 0,
            lastCommand: null
        };
        clearTimeout(context.handshakeTimer);
        this.pendingSockets.delete(context.socket);
        context.connectorId = connector.deviceId;
        this.connectors.set(connector.deviceId, connector);
        context.socket.send(JSON.stringify({ type: 'ready' }));
    }

    remove(context) {
        clearTimeout(context.handshakeTimer);
        this.pendingSockets.delete(context.socket);
        if (!context.connectorId) return;
        const connector = this.connectors.get(context.connectorId);
        if (connector && connector.socket === context.socket) this.connectors.delete(context.connectorId);
        context.connectorId = null;
    }

    list() {
        return [...this.connectors.values()]
            .filter(connector => connector.socket.readyState === this.WebSocket.OPEN)
            .map(connector => ({
                deviceId: connector.deviceId,
                pairingPreview: connector.pairingPreview,
                deviceName: connector.deviceName,
                models: connector.models,
                localAvailable: connector.localAvailable,
                selectedModelId: connector.selectedModelId,
                lastCommand: connector.lastCommand,
                lastSeenAt: connector.lastSeenAt
            }));
    }

    sendSelection({ deviceId, pairingPreview, modelId }) {
        if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId) ||
            typeof pairingPreview !== 'string' || !/^[A-Za-z0-9_-]{6}$/.test(pairingPreview) ||
            !isValidModelId(modelId)) {
            return { status: 400, body: { success: false, message: 'Paramètres de sélection invalides.' } };
        }
        const connector = this.connectors.get(deviceId);
        if (!connector || connector.socket.readyState !== this.WebSocket.OPEN) {
            return { status: 404, body: { success: false, message: 'Aucun connecteur DeepFaceLive actif sur ce PC.' } };
        }
        if (!safeEqual(connector.pairingPreview, pairingPreview)) {
            return { status: 403, body: { success: false, message: 'Le code d’appairage ne correspond pas.' } };
        }
        if (!connector.localAvailable || !connector.models.some(model => model.id === modelId)) {
            return { status: 404, body: { success: false, message: 'Ce modèle n’est pas disponible sur le PC connecté.' } };
        }
        const now = Date.now();
        if (now - connector.lastSelectionAt < 500) {
            return { status: 429, body: { success: false, message: 'Attends un instant avant de changer à nouveau de modèle.' } };
        }
        const requestId = crypto.randomUUID();
        try {
            connector.socket.send(JSON.stringify({ type: 'select_model', requestId, modelId }));
        } catch {
            connector.socket.terminate();
            return { status: 503, body: { success: false, message: 'Le connecteur DeepFaceLive est momentanément indisponible.' } };
        }
        connector.lastSelectionAt = now;
        connector.lastSeenAt = now;
        return { status: 202, body: { success: true, requestId, modelId } };
    }

    pruneInactive(maxIdleMs = 20000) {
        const cutoff = Date.now() - maxIdleMs;
        for (const connector of this.connectors.values()) {
            if (connector.lastSeenAt < cutoff && connector.socket.readyState === this.WebSocket.OPEN) {
                connector.socket.terminate();
            }
        }
    }
}

module.exports = DeepFaceLiveRelay;
