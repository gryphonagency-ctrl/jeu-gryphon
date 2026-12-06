const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const test = require('node:test');

const DeepFaceLiveRelay = require('../deepface-live-relay');

const WebSocketState = { OPEN: 1 };
const DEVICE_ID = 'a'.repeat(32);
const PAIRING_TOKEN = 'b'.repeat(43);
const MODEL_ID = 'Irina_Arty.dfm';

class FakeSocket extends EventEmitter {
    constructor() {
        super();
        this.readyState = WebSocketState.OPEN;
        this.sent = [];
    }

    send(message) {
        this.sent.push(JSON.parse(message));
    }

    close() {
        this.readyState = 3;
        this.emit('close');
    }

    terminate() {
        this.readyState = 3;
        this.emit('close');
    }

    receive(message) {
        this.emit('message', Buffer.from(JSON.stringify(message)));
    }
}

function connectedRelay() {
    const relay = new DeepFaceLiveRelay(WebSocketState);
    const socket = new FakeSocket();
    relay.attach(socket);
    socket.receive({
        type: 'hello',
        deviceId: DEVICE_ID,
        pairingToken: PAIRING_TOKEN,
        deviceName: 'DeepFaceLive local',
        localAvailable: true,
        models: [{ id: MODEL_ID, name: 'Irina Arty' }],
        selectedModelId: null
    });
    return { relay, socket };
}

test('registers a local connector and exposes only validated model metadata', () => {
    const { relay, socket } = connectedRelay();

    assert.deepEqual(socket.sent, [{ type: 'ready' }]);
    assert.deepEqual(relay.list().map(connector => ({
        deviceId: connector.deviceId,
        pairingPreview: connector.pairingPreview,
        models: connector.models
    })), [{
        deviceId: DEVICE_ID,
        pairingPreview: PAIRING_TOKEN.slice(0, 6),
        models: [{ id: MODEL_ID, name: 'Irina Arty' }]
    }]);
    assert.equal('pairingToken' in relay.list()[0], false);
});

test('only the paired device and installed model can receive a selection', () => {
    const { relay, socket } = connectedRelay();
    const result = relay.sendSelection({
        deviceId: DEVICE_ID,
        pairingPreview: PAIRING_TOKEN.slice(0, 6),
        modelId: MODEL_ID
    });

    assert.equal(result.status, 202);
    assert.equal(socket.sent[1].type, 'select_model');
    assert.equal(socket.sent[1].modelId, MODEL_ID);
});

test('rejects incorrect pairing previews, absent models, and path-like model ids', () => {
    const { relay } = connectedRelay();

    assert.equal(relay.sendSelection({
        deviceId: DEVICE_ID,
        pairingPreview: 'xxxxxx',
        modelId: MODEL_ID
    }).status, 403);
    assert.equal(relay.sendSelection({
        deviceId: DEVICE_ID,
        pairingPreview: PAIRING_TOKEN.slice(0, 6),
        modelId: 'other.dfm'
    }).status, 404);
    assert.equal(relay.sendSelection({
        deviceId: DEVICE_ID,
        pairingPreview: PAIRING_TOKEN.slice(0, 6),
        modelId: '..\\other.dfm'
    }).status, 400);
});

test('rejects malformed or oversized connector model lists', () => {
    const relay = new DeepFaceLiveRelay(WebSocketState);
    const socket = new FakeSocket();
    relay.attach(socket);
    socket.receive({
        type: 'hello',
        deviceId: DEVICE_ID,
        pairingToken: PAIRING_TOKEN,
        deviceName: 'DeepFaceLive local',
        localAvailable: true,
        models: [{ id: '..\\outside.dfm', name: 'Outside' }]
    });

    assert.equal(socket.readyState, 3);
    assert.deepEqual(relay.list(), []);
});

test('limits unauthenticated connector handshakes', () => {
    const relay = new DeepFaceLiveRelay(WebSocketState);
    for (let index = 0; index < 16; index++) relay.attach(new FakeSocket());
    const excessSocket = new FakeSocket();

    relay.attach(excessSocket);

    assert.equal(excessSocket.readyState, 3);
    assert.equal(relay.pendingSockets.size, 16);
});
