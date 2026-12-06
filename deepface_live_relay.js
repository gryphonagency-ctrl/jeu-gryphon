'use strict';

const fs = require('node:fs');
const path = require('node:path');

const RELAY_URL = 'wss://jeu6boite.onrender.com/deepface-live-connector';
const LOCAL_API = 'http://127.0.0.1';
const POLL_INTERVAL_MS = 2000;

const configPath = process.argv[2];
const localPort = Number(process.argv[3] || 38291);
if (!configPath || !Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
    throw new Error('Usage: node deepface_live_relay.js <config> <local-port>');
}

const config = JSON.parse(fs.readFileSync(path.resolve(configPath), 'utf8'));
if (!/^[a-f0-9]{32}$/.test(config.deviceId || '') ||
    !/^[A-Za-z0-9_-]{40,64}$/.test(config.pairingToken || '') ||
    !/^[a-f0-9]{64}$/.test(config.apiToken || '')) {
    throw new Error('Configuration du connecteur local invalide.');
}

let socket = null;
let reconnectTimer = null;
let statusTimer = null;
let reconnectDelay = 1000;
let stopping = false;
let currentModels = [];

function send(message) {
    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
    }
}

async function readLocalStatus() {
    const response = await fetch(`${LOCAL_API}:${localPort}/api/v1/status`, {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${config.apiToken}` },
        signal: AbortSignal.timeout(5000)
    });
    const result = await response.json();
    if (!response.ok || result.connected !== true || !Array.isArray(result.models)) {
        throw new Error(result.message || 'DeepFaceLive local indisponible.');
    }
    currentModels = result.models;
    return result;
}

async function publishStatus() {
    try {
        const status = await readLocalStatus();
        send({
            type: 'status',
            models: status.models,
            localAvailable: true,
            selectedModelId: status.selectedModelId || null
        });
    } catch {
        send({ type: 'status', models: [], localAvailable: false, selectedModelId: null });
    }
}

async function selectModel(message) {
    if (typeof message.modelId !== 'string' ||
        !currentModels.some(model => model.id === message.modelId)) {
        send({
            type: 'command_result',
            requestId: message.requestId,
            accepted: false,
            message: 'Modèle absent de la liste locale.'
        });
        return;
    }
    try {
        const response = await fetch(`${LOCAL_API}:${localPort}/api/v1/model`, {
            method: 'POST',
            cache: 'no-store',
            headers: {
                Authorization: `Bearer ${config.apiToken}`,
                'Content-Type': 'application/json'
            },
            signal: AbortSignal.timeout(5000),
            body: JSON.stringify({ modelId: message.modelId })
        });
        const result = await response.json();
        send({
            type: 'command_result',
            requestId: message.requestId,
            accepted: response.ok && result.accepted === true,
            message: response.ok ? 'Commande remise à DeepFaceLive.' : 'DeepFaceLive a refusé le modèle.'
        });
        if (response.ok) {
            setTimeout(publishStatus, 250);
        }
    } catch {
        send({
            type: 'command_result',
            requestId: message.requestId,
            accepted: false,
            message: 'Impossible de joindre DeepFaceLive sur ce PC.'
        });
    }
}

function scheduleReconnect() {
    if (stopping || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
    }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 30000);
}

function connect() {
    if (stopping) return;
    socket = new WebSocket(RELAY_URL);
    socket.addEventListener('open', () => {
        console.log(`Griffon relay connected (${config.pairingToken.slice(0, 6)}).`);
        readLocalStatus().then(status => {
            send({
                type: 'hello',
                deviceId: config.deviceId,
                pairingToken: config.pairingToken,
                deviceName: 'DeepFaceLive local',
                models: status.models,
                localAvailable: status.localAvailable === true,
                selectedModelId: status.selectedModelId || null
            });
        }).catch(() => {
            send({
                type: 'hello',
                deviceId: config.deviceId,
                pairingToken: config.pairingToken,
                deviceName: 'DeepFaceLive local',
                models: [],
                localAvailable: false,
                selectedModelId: null
            });
        });
    });
    socket.addEventListener('message', event => {
        let message;
        try {
            message = JSON.parse(String(event.data));
        } catch {
            return;
        }
        if (message && message.type === 'ready') {
            reconnectDelay = 1000;
            if (statusTimer) clearInterval(statusTimer);
            void publishStatus();
            statusTimer = setInterval(publishStatus, POLL_INTERVAL_MS);
        } else if (message && message.type === 'select_model') {
            void selectModel(message);
        }
    });
    socket.addEventListener('close', () => {
        if (statusTimer) clearInterval(statusTimer);
        statusTimer = null;
        scheduleReconnect();
    });
    socket.addEventListener('error', () => {
        console.error('Griffon Arcade WSS connection failed.');
        if (socket && socket.readyState === WebSocket.OPEN) socket.close();
    });
}

function stop() {
    stopping = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (statusTimer) clearInterval(statusTimer);
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
connect();
