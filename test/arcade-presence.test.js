const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const presenceScript = fs.readFileSync(path.join(__dirname, '..', 'arcade-presence.js'), 'utf8');

async function runPresenceScript({ embedded }) {
    const calls = [];
    const context = {
        crypto: { randomUUID: () => '12345678-1234-1234-1234-123456789abc' },
        fetch: async (...args) => {
            calls.push(args);
            return { ok: true, status: 200, json: async () => ({ authenticated: true }) };
        },
        navigator: {},
        window: {
            location: { pathname: '/jeu.html' },
            top: {},
            self: {},
            setInterval() { return 1; },
            clearInterval() {},
            addEventListener() {}
        }
    };
    if (!embedded) context.window.top = context.window.self;

    vm.runInNewContext(presenceScript, context);
    await new Promise(resolve => setImmediate(resolve));
    return calls;
}

test('les pages intégrées ne créent pas de présence distincte', async () => {
    assert.deepEqual(await runPresenceScript({ embedded: true }), []);
});

test('une page de jeu ouverte directement continue d’envoyer sa présence', async () => {
    const calls = await runPresenceScript({ embedded: false });

    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], '/api/session');
    assert.equal(JSON.parse(calls[1][1].body).action, 'heartbeat');
});
