const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const test = require('node:test');

let connectionInstance;

class MockTikTokLiveConnection extends EventEmitter {
    constructor(username) {
        super();
        this.username = username;
        this.disconnectCalls = 0;
        this.connectCalls = 0;
        this.giftRequest = null;
        this.connectPromise = null;
        this.disconnectPromise = null;
        this.webClient = {
            clientParams: { aid: '1988' },
            getJsonObjectFromWebcastApi: (...args) => {
                this.giftRequest = args;
                return Promise.resolve({
                    statusCode: 0,
                    data: {
                        gifts: [{ id: 123, name: 'Rose', diamond_count: 1 }]
                    }
                });
            }
        };
        connectionInstance = this;
    }

    connect() {
        this.connectCalls++;
        if (this.connectPromise) return this.connectPromise;
        this.emit('websocketConnected');
        return Promise.resolve({
            roomId: 'test-room',
            roomInfo: {
                owner: {
                    avatarThumb: {
                        urlList: ['https://p16-sign-va.tiktokcdn.com/test-avatar.webp']
                    }
                }
            }
        });
    }

    disconnect() {
        this.disconnectCalls++;
        return this.disconnectPromise || Promise.resolve();
    }
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'tiktok-live-connector') {
        return { TikTokLiveConnection: MockTikTokLiveConnection };
    }
    return originalLoad.apply(this, arguments);
};
let createTikTokSession;
try {
    ({ createTikTokSession } = require('../tiktok-session'));
} finally {
    Module._load = originalLoad;
}

function createHarness() {
    const messages = [];
    const roomStates = [];
    let now = 1000;
    let watchdog;
    let reconnectCallback = null;
    let reconnectTimer = null;
    let disconnectTimeoutCallback = null;
    let disconnectTimeoutTimer = null;
    const originalNow = Date.now;
    const originalSetInterval = global.setInterval;
    const originalClearInterval = global.clearInterval;
    const originalSetTimeout = global.setTimeout;
    const originalClearTimeout = global.clearTimeout;

    Date.now = () => now;
    global.setInterval = (callback, delay) => {
        if (delay === 30_000) {
            watchdog = callback;
            return { unref() {} };
        }
        return originalSetInterval(callback, delay);
    };
    global.clearInterval = () => {};
    global.setTimeout = (callback, delay, ...args) => {
        if (delay === 30_000) {
            reconnectCallback = () => callback(...args);
            reconnectTimer = { unref() {} };
            return reconnectTimer;
        }
        if (delay === 10_000) {
            disconnectTimeoutCallback = () => callback(...args);
            disconnectTimeoutTimer = { unref() {} };
            return disconnectTimeoutTimer;
        }
        return originalSetTimeout(callback, delay, ...args);
    };
    global.clearTimeout = timer => {
        if (timer === reconnectTimer) {
            reconnectCallback = null;
            reconnectTimer = null;
            return;
        }
        if (timer === disconnectTimeoutTimer) {
            disconnectTimeoutCallback = null;
            disconnectTimeoutTimer = null;
            return;
        }
        return originalClearTimeout(timer);
    };

    const stop = createTikTokSession(
        message => messages.push(message),
        'test_user',
        state => roomStates.push(state)
    );
    return {
        messages,
        roomStates,
        connection: connectionInstance,
        get currentConnection() { return connectionInstance; },
        stop,
        get now() { return now; },
        set now(value) { now = value; },
        watchdog: () => watchdog(),
        reconnect() {
            const callback = reconnectCallback;
            reconnectCallback = null;
            callback?.();
        },
        expireDisconnectTimeout() {
            const callback = disconnectTimeoutCallback;
            disconnectTimeoutCallback = null;
            callback?.();
        },
        async restore() {
            await stop();
            Date.now = originalNow;
            global.setInterval = originalSetInterval;
            global.clearInterval = originalClearInterval;
            global.setTimeout = originalSetTimeout;
            global.clearTimeout = originalClearTimeout;
        }
    };
}

test('reports the live creator profile photo with the TikTok room state', async () => {
    const harness = createHarness();
    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(harness.roomStates[0], {
            connected: true,
            roomId: 'test-room',
            avatarUrl: 'https://p16-sign-va.tiktokcdn.com/test-avatar.webp'
        });
    } finally {
        await harness.restore();
    }
});

test('forwards TikTok likes and viewer counts', async () => {
    const harness = createHarness();
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
        await new Promise(resolve => setImmediate(resolve));
        const giftsMessage = harness.messages.find(message => message.type === 'AVAILABLE_GIFTS');
        assert.deepEqual(harness.connection.giftRequest, [
            'gift/list/',
            { aid: '1988', room_id: 'test-room' },
            false
        ]);
        assert.deepEqual(giftsMessage.gifts, [{
            id: 123,
            name: 'Rose',
            coinValue: 1,
            imageUrl: ''
        }]);
        harness.connection.emit('roomUser', { viewerCount: 77 });
        harness.connection.emit('like', {
            count: 5,
            common: { msgId: 'like-1' },
            user: { uniqueId: 'viewer1', nickname: 'Viewer' }
        });
        await new Promise(resolve => setImmediate(resolve));

        assert(harness.messages.some(message =>
            message.type === 'viewerCount' && message.viewerCount === 77
        ));
        assert(harness.messages.some(message =>
            message.type === 'like' && message.likeData.likeCount === 5
        ));
    } finally {
        console.warn = originalWarn;
        await harness.restore();
    }
});

test('refreshes the gift catalog from the connected live on demand', async () => {
    const harness = createHarness();
    try {
        await new Promise(resolve => setImmediate(resolve));
        const gifts = await harness.stop.refreshAvailableGifts();

        assert.deepEqual(gifts, [{
            id: 123,
            name: 'Rose',
            coinValue: 1,
            imageUrl: ''
        }]);
        assert.equal(
            harness.messages.filter(message => message.type === 'AVAILABLE_GIFTS').length,
            2
        );
        assert.deepEqual(harness.connection.giftRequest[1], {
            aid: '1988',
            room_id: 'test-room'
        });
    } finally {
        await harness.restore();
    }
});

test('forwards a gift with its avatar in the same message', async () => {
    const harness = createHarness();
    const originalFetch = global.fetch;
    const originalWarn = console.warn;
    global.fetch = async () => ({
        ok: true,
        headers: {
            get: name => name.toLowerCase() === 'content-type'
                ? 'image/png'
                : String(Buffer.from([137,80,78,71]).length)
        },
        arrayBuffer: async () => Buffer.from([137,80,78,71])
    });
    console.warn = () => {};
    try {
        await new Promise(resolve => setImmediate(resolve));
        harness.connection.emit('gift', {
            common: { msgId: 'gift-avatar-1' },
            giftType: 1,
            repeatEnd: true,
            repeatCount: 1,
            coinValue: 1,
            user: {
                userId: '123',
                displayId: 'winner',
                uniqueId: 'winner',
                nickname: 'Winner',
                avatarLarge: 'https://example.test/avatar.png'
            },
            giftDetails: { giftName: 'Rose', diamondCount: 1 }
        });
        await new Promise(resolve => setTimeout(resolve, 20));
        const gift = harness.messages.find(message =>
            message.type === 'gift' && message.gift?.messageId === 'gift-avatar-1'
        );
        assert(gift);
        assert.match(gift.gift.avatarDataUri, /^data:image\/png;base64,/);
    } finally {
        global.fetch = originalFetch;
        console.warn = originalWarn;
        await harness.restore();
    }
});

test('reconnects after websocket frames stop arriving', async () => {
    const harness = createHarness();
    try {
        await new Promise(resolve => setImmediate(resolve));
        harness.now = 60_000;
        harness.connection.emit('websocketData');
        harness.now += 89_999;
        harness.watchdog();
        assert.equal(harness.connection.disconnectCalls, 0);

        harness.now++;
        harness.watchdog();
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(harness.connection.disconnectCalls, 1);
        assert(harness.messages.some(message =>
            message.type === 'STATUS' && message.message.includes('Flux TikTok silencieux')
        ));
    } finally {
        await harness.restore();
    }
});

test('reconnects when websocket frames continue but decoded TikTok data stops', async () => {
    const harness = createHarness();
    try {
        await new Promise(resolve => setImmediate(resolve));
        harness.now += 4 * 60_000;
        harness.connection.emit('websocketData');
        harness.connection.emit('decodedData', 'WebcastRoomUserSeqMessage', {});
        harness.now += 4 * 60_000;
        harness.connection.emit('websocketData');
        harness.watchdog();
        assert.equal(harness.connection.disconnectCalls, 0);

        harness.now += 60_000;
        harness.connection.emit('websocketData');
        harness.watchdog();
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(harness.connection.disconnectCalls, 1);
        assert(harness.roomStates.some(state => state.connected === false));
        assert(harness.messages.some(message =>
            message.type === 'STATUS' && message.message.includes('Flux d’événements TikTok bloqué')
        ));
        harness.reconnect();
        await new Promise(resolve => setImmediate(resolve));
        assert.notEqual(harness.currentConnection, harness.connection);
        assert.equal(harness.roomStates[harness.roomStates.length - 1].connected, true);
    } finally {
        await harness.restore();
    }
});

test('disconnects and reconnects after a websocket transport error', async () => {
    const harness = createHarness();
    const originalConnection = harness.connection;
    try {
        await new Promise(resolve => setImmediate(resolve));
        originalConnection.emit('error', {
            info: 'WebSocket Error after connecting',
            exception: new Error('socket closed')
        });
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(originalConnection.disconnectCalls, 1);
        assert(harness.messages.some(message =>
            message.type === 'STATUS' && message.message.includes('reconnexion automatique')
        ));

        harness.reconnect();
        await new Promise(resolve => setImmediate(resolve));
        assert.notEqual(harness.currentConnection, originalConnection);
        assert.equal(originalConnection.connectCalls, 1);
        assert.equal(harness.currentConnection.connectCalls, 1);
    } finally {
        await harness.restore();
    }
});

test('replaces a connection whose disconnect hangs and reconnects on the new instance', async () => {
    const harness = createHarness();
    const originalConnection = harness.connection;
    const originalWarn = console.warn;
    let finishDisconnect;
    console.warn = () => {};
    try {
        await new Promise(resolve => setImmediate(resolve));
        originalConnection.disconnectPromise = new Promise(resolve => {
            finishDisconnect = resolve;
        });
        originalConnection.emit('error', {
            info: 'WebSocket Error after connecting',
            exception: new Error('socket closed')
        });
        await new Promise(resolve => setImmediate(resolve));
        assert(harness.roomStates.some(state => state.connected === false));

        harness.expireDisconnectTimeout();
        await new Promise(resolve => setImmediate(resolve));
        assert.notEqual(harness.currentConnection, originalConnection);
        assert.equal(originalConnection.listenerCount('disconnected'), 0);

        harness.reconnect();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(harness.currentConnection.connectCalls, 1);
        harness.currentConnection.emit('roomUser', { viewerCount: 17 });
        originalConnection.emit('roomUser', { viewerCount: 18 });
        assert(harness.messages.some(message =>
            message.type === 'viewerCount' && message.viewerCount === 17
        ));
        assert(!harness.messages.some(message =>
            message.type === 'viewerCount' && message.viewerCount === 18
        ));
    } finally {
        originalConnection.disconnectPromise = null;
        finishDisconnect?.();
        console.warn = originalWarn;
        await harness.restore();
    }
});

test('replaces a connection whose connect attempt hangs and ignores its late result', async () => {
    const harness = createHarness();
    const originalConnection = harness.connection;
    let finishConnect;
    try {
        await new Promise(resolve => setImmediate(resolve));
        originalConnection.emit('disconnected');
        originalConnection.connectPromise = new Promise(resolve => {
            finishConnect = resolve;
        });
        harness.reconnect();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(originalConnection.connectCalls, 1);
        assert.notEqual(harness.currentConnection, originalConnection);

        harness.now += 90_000;
        harness.watchdog();
        await new Promise(resolve => setImmediate(resolve));
        assert.notEqual(harness.currentConnection, originalConnection);

        harness.reconnect();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(harness.currentConnection.connectCalls, 1);
        finishConnect({ roomId: 'stale-room' });
        await new Promise(resolve => setImmediate(resolve));
        assert(!harness.roomStates.some(state => state.roomId === 'stale-room'));
    } finally {
        finishConnect?.({ roomId: 'stale-room' });
        await harness.restore();
    }
});

test('replaces a reconnect attempt that hangs after the live ends', async () => {
    const harness = createHarness();
    let finishConnect;
    try {
        await new Promise(resolve => setImmediate(resolve));
        harness.connection.emit('streamEnd', { action: 1 });
        await new Promise(resolve => setImmediate(resolve));

        const stalledConnection = harness.currentConnection;
        stalledConnection.connectPromise = new Promise(resolve => {
            finishConnect = resolve;
        });
        harness.reconnect();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(stalledConnection.connectCalls, 1);

        harness.now += 90_000;
        harness.watchdog();
        await new Promise(resolve => setImmediate(resolve));

        assert.notEqual(harness.currentConnection, stalledConnection);
        assert(harness.messages.some(message =>
            message.type === 'STATUS' && message.message.includes('Connexion TikTok bloquée')
        ));
    } finally {
        finishConnect?.({ roomId: 'stale-room' });
        await harness.restore();
    }
});

test('does not reconnect for a non-transport websocket error', async () => {
    const harness = createHarness();
    try {
        await new Promise(resolve => setImmediate(resolve));
        harness.connection.emit('error', {
            info: 'Websocket message decoding failed',
            exception: new Error('invalid message')
        });
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(harness.connection.disconnectCalls, 0);
        harness.reconnect();
        assert.equal(harness.connection.connectCalls, 1);
    } finally {
        await harness.restore();
    }
});

test('replaces the TikTok instance after a normal disconnected event', async () => {
    const harness = createHarness();
    const originalConnection = harness.connection;
    try {
        await new Promise(resolve => setImmediate(resolve));
        originalConnection.emit('disconnected');
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(originalConnection.disconnectCalls, 1);
        assert(harness.messages.some(message =>
            message.type === 'STATUS' && message.message.includes('reconnexion automatique')
        ));
        harness.reconnect();
        await new Promise(resolve => setImmediate(resolve));
        assert.notEqual(harness.currentConnection, originalConnection);
    } finally {
        await harness.restore();
    }
});

test('replaces the TikTok instance when a live stream ends', async () => {
    const harness = createHarness();
    const originalConnection = harness.connection;
    try {
        await new Promise(resolve => setImmediate(resolve));
        originalConnection.emit('streamEnd', { action: 1 });
        await new Promise(resolve => setImmediate(resolve));

        assert(harness.messages.some(message => message.type === 'LIVE_END'));
        assert(harness.messages.some(message =>
            message.type === 'STATUS' && message.message.includes('Direct TikTok terminé')
        ));
        harness.reconnect();
        await new Promise(resolve => setImmediate(resolve));
        assert.notEqual(harness.currentConnection, originalConnection);
    } finally {
        await harness.restore();
    }
});
