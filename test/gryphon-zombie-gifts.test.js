const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const gameHtml = fs.readFileSync(path.join(__dirname, '..', 'gryphon-zombie.html'), 'utf8');
const giftPoolMatch = gameHtml.match(/r=Math\.max\(Pt\.round\.maxAlive,(\d+)\),i=e\.rng/);
assert(giftPoolMatch, 'the zombie engine pool size is present');
const giftPoolSize = Number(giftPoolMatch[1]);
assert(giftPoolSize > 32, 'gift mode has more capacity than the former shared pool');
assert.match(
    gameHtml,
    /if\(c\.count>=\(e\.game&&e\.game\.spawnMode==="gifts"\?r:Math\.max\(Pt\.round\.maxAlive,32\)\)\)return null;let Me=f\(\)/
);
assert.match(gameHtml, /round:\{total:e=>6\+4\*e,maxAlive:24,spawnInterval:/);
const adapterScript = Array.from(gameHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
    .filter(script => script.trim())
    .at(-1);
assert(adapterScript, 'the TikTok gift adapter is present');

function createGiftHarness(spawnMode = 'gifts') {
    const listeners = new Map();
    const timers = [];
    let active = 0;
    let spawned = 0;
    let nextId = 1;
    const activity = { textContent: '' };
    const game = {
        spawnMode,
        state: 'playing',
        runIndex: 1,
        director: { phase: 'gifts' },
        receiveTikTokGift() { return 0; }
    };
    const engine = {
        game,
        level: { spawnPoints: [{}], doors: [], openDoor() { return true; } },
        events: { on(name, listener) { listeners.set(name, listener); } },
        zombies: {
            spawn() {
                const maxAlive = game.spawnMode === 'gifts' ? giftPoolSize : 32;
                if (active >= maxAlive) return null;
                active += 1;
                spawned += 1;
                return nextId++;
            }
        }
    };
    const makeElement = () => ({ append() {}, className: '', textContent: '' });
    const context = {
        window: { __G: engine, setTimeout(callback) { timers.push(callback); } },
        document: {
            getElementById() { return null; },
            createElement: makeElement,
            head: { append() {} },
            querySelector() { return activity; }
        },
        console
    };

    vm.runInNewContext(adapterScript, context, { filename: 'gryphon-zombie-gifts.html' });
    return {
        game,
        timers,
        activity,
        get active() { return active; },
        get spawned() { return spawned; },
        removeOne() {
            active -= 1;
            listeners.get('zombie:remove')();
        }
    };
}

test('a 1,000-coin gift spawns up to the gift-only safety limit and drains the full queue', () => {
    const harness = createGiftHarness();

    assert.equal(harness.game.receiveTikTokGift({ coinCount: 1000 }), 1000);
    assert.equal(harness.active, giftPoolSize);
    assert.equal(harness.spawned, giftPoolSize);
    assert.equal(harness.timers.length, 1);
    harness.timers[0]();
    assert.match(harness.activity.textContent, /900 en attente/);

    for (let count = giftPoolSize; count < 1000; count += 1) {
        harness.removeOne();
    }

    assert.equal(harness.active, giftPoolSize);
    assert.equal(harness.spawned, 1000);
});

test('gifts spawn zombies in wave mode and drain the queue at the normal engine limit', () => {
    const harness = createGiftHarness('waves');

    assert.equal(harness.game.receiveTikTokGift({ coinCount: 33 }), 33);
    assert.equal(harness.game.spawnMode, 'waves');
    assert.equal(harness.active, 32);
    assert.equal(harness.spawned, 32);

    harness.removeOne();

    assert.equal(harness.active, 32);
    assert.equal(harness.spawned, 33);
});
