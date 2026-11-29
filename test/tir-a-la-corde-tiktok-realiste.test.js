const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
const game = fs.readFileSync(path.join(root, 'tir_a_la_corde_tiktok_realiste.html'), 'utf8');

test('registers the realistic rope game for subscribers and serves its vitrine image', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/tir_a_la_corde_tiktok_realiste\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/tir_a_la_corde_tiktok_realiste\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/tir_a_la_corde_tiktok_realiste\.html['"],\s*['"]\/tir_a_la_corde_tiktok_realiste\.html['"]/);
    assert.match(server, /['"]\/tir_a_la_corde_tiktok_realiste\.html['"],\s*\[path\.join\(__dirname,\s*['"]tir_a_la_corde_tiktok_realiste\.html['"]/);
    assert.match(server, /images-vitrine\/tir-a-la-corde-tiktok-realiste\.png/);
    assert.match(homepage, /data-game-id="\/tir_a_la_corde_tiktok_realiste\.html"[\s\S]*?NOUVEAU \/ ABONNEMENT/);
});

test('keeps game scripts parseable and uses a save key distinct from the other rope game', () => {
    const scripts = Array.from(game.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
        .filter(script => script.trim());
    assert.ok(scripts.length > 0, 'expected inline game scripts');
    for (const [index, script] of scripts.entries()) {
        assert.doesNotThrow(() => new vm.Script(script, { filename: `inline-${index + 1}.js` }));
    }
    assert.match(game, /data-save-key="tir-a-la-corde-tiktok-realiste-save"/);
    assert.doesNotMatch(game, /ws:\/\/localhost|wsUrlInput|connectRealWebSocket/);
});

function extractFunction(source, functionName) {
    const start = source.indexOf(`function ${functionName}(`);
    assert.notEqual(start, -1, `expected ${functionName} to exist`);
    const bodyStart = source.indexOf('{', start);
    let depth = 0;
    let quote = '';
    let escaped = false;

    for (let index = bodyStart; index < source.length; index += 1) {
        const character = source[index];
        if (quote) {
            if (escaped) escaped = false;
            else if (character === '\\') escaped = true;
            else if (character === quote) quote = '';
            continue;
        }
        if (character === '"' || character === "'" || character === '`') {
            quote = character;
        } else if (character === '{') {
            depth += 1;
        } else if (character === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(start, index + 1);
        }
    }

    assert.fail(`unterminated function ${functionName}`);
}

test('a relay gift queues pulls and the current viewer can select an unpulled rope in chat', () => {
    const calls = [];
    const elements = {
        ropesFor1Coin: { value: '1' },
        ropesFor10Coins: { value: '3' },
        chatPickToggle: { checked: true }
    };
    const context = {
        document: { getElementById: (id) => elements[id] },
        state: {
            playerQueue: [],
            ropes: [
                { label: '01', pulled: false },
                { label: '42', pulled: false }
            ]
        },
        enqueuePlayerPulls: (...args) => calls.push(['enqueue', ...args]),
        addEventLog: (message) => calls.push(['log', message]),
        pullRope: (rope) => calls.push(['pull', rope.label])
    };
    vm.runInNewContext([
        extractFunction(game, 'getTikTokGiftCoinCount'),
        extractFunction(game, 'handleTikTokGift'),
        extractFunction(game, 'handleTikTokRopeChoice')
    ].join('\n'), context);

    context.handleTikTokGift({
        uniqueId: 'liveuser',
        coinValue: 4,
        repeatCount: 3,
        coinCount: 12,
        giftName: 'Cadeau'
    });
    context.state.playerQueue.push({ username: '@liveuser' });
    context.handleTikTokRopeChoice({
        uniqueId: 'liveuser',
        comment: '!corde 42'
    });

    assert.deepEqual(calls[0].slice(0, 4), ['enqueue', 'liveuser', 3, 'Cadeau']);
    assert.equal(calls[0][4].isReal, true);
    assert.ok(calls.some(([type, message]) =>
        type === 'log' && message.includes('!corde 42')
    ));
    assert.ok(calls.some(([type, ropeNumber]) => type === 'pull' && ropeNumber === '42'));
});

test('rope choice comments cannot pull for another viewer or select an already pulled rope', () => {
    const pulls = [];
    const events = [];
    const elements = { chatPickToggle: { checked: true } };
    const context = {
        document: { getElementById: (id) => elements[id] },
        state: {
            playerQueue: [{ username: '@liveuser' }],
            ropes: [{ label: '42', pulled: false }, { label: '43', pulled: true }]
        },
        addEventLog: (message) => events.push(message),
        pullRope: (rope) => pulls.push(rope.label)
    };
    vm.runInNewContext(extractFunction(game, 'handleTikTokRopeChoice'), context);

    context.handleTikTokRopeChoice({ username: 'otheruser', comment: '!corde 42' });
    context.handleTikTokRopeChoice({ username: 'liveuser', comment: '!corde 43' });

    assert.deepEqual(pulls, []);
    assert.equal(events.length, 2);
});
