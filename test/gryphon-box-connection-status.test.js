const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const gameHtml = fs.readFileSync(path.join(__dirname, '..', 'gryphon-box.html'), 'utf8');
const gameScript = Array.from(gameHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
    .filter(script => script.trim())
    .at(-1);
assert(gameScript, 'the Gryphon Box game script is present');

const start = gameScript.indexOf('function handleGryphonArcadeEvent(');
const end = gameScript.indexOf('function handleIncomingGift(', start);
assert(start >= 0 && end > start, 'the event handler is present');

function createHarness() {
    const calls = [];
    const context = {
        gameState: {
            liveConnected: false,
            tiktokUsername: 'vienmangeminpaff'
        },
        updateLiveStatusUI(...args) {
            calls.push(args);
        }
    };
    vm.runInNewContext(gameScript.slice(start, end), context);
    return { context, calls };
}

test('the server live-connected status is recognized as an upstream connection', () => {
    const harness = createHarness();

    harness.context.handleGryphonArcadeEvent({
        type: 'STATUS',
        message: 'Direct TikTok connecté · @vienmangeminpaff'
    });

    assert.equal(harness.context.gameState.liveConnected, true);
    assert.deepEqual(harness.calls[0], [
        true,
        'vienmangeminpaff',
        'En direct · @vienmangeminpaff'
    ]);
});

test('an ended live is not presented as connected', () => {
    const harness = createHarness();

    harness.context.handleGryphonArcadeEvent({
        type: 'STATUS',
        message: 'Direct TikTok terminé · @vienmangeminpaff'
    });

    assert.equal(harness.context.gameState.liveConnected, false);
    assert.equal(harness.calls[0][0], false);
    assert.match(harness.calls[0][2], /Direct TikTok terminé/);
});
