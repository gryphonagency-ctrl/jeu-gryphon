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

function extractBetween(startMarker, endMarker) {
    const start = gameScript.indexOf(startMarker);
    const end = gameScript.indexOf(endMarker, start);
    assert(start >= 0 && end > start, `game functions between ${startMarker} and ${endMarker} are present`);
    return gameScript.slice(start, end);
}

const functions = [
    extractBetween('function fisherYatesShuffle(', 'function generateDerangedPermutation('),
    extractBetween('function generateDerangedPermutation(', 'function applyRandomDistribution('),
    extractBetween('function applyRandomDistribution(', 'function scheduleNextBoxRound('),
    extractBetween('function scheduleNextBoxRound(', 'function updateShuffleCountersUI('),
    extractBetween('function startNextQueuedGift(', 'function renderBoxesStarsSummary('),
    extractBetween('function openBox(', 'async function awardBoxReward('),
    extractBetween('function handleIncomingGift(', 'function processChatMessage(')
];
const restoreFunction = extractBetween(
    'function restoreSavedGameState()',
    '// STRICTEMENT 3 SEGMENTS UNIQUEMENT'
);

function createHarness() {
    const pool = [0, 5, 2, 10, 15, 100, 1000, 50, 88, 199, 0, 25];
    const timers = [];
    const spins = [];
    const awards = [];
    const boxes = pool.map((stars, index) => ({
        id: index + 1,
        stars,
        opened: false,
        winner: null
    }));
    const gameState = {
        phase: 'PLAYER_CHOICE',
        activePlayer: 'premier_joueur',
        activePlayerAvatar: '',
        realTurn: false,
        isSpinning: false,
        drawCount: 1,
        changedSlotsCount: 12,
        pendingGifts: []
    };
    const math = Object.create(Math);
    math.random = () => 0;
    const context = {
        boxes,
        gameState,
        MAX_PENDING_GIFTS: 100,
        BOX_REVEAL_DURATION_MS: 3400,
        INITIAL_STAR_POOL: pool,
        Math: math,
        window: {
            setTimeout(callback, delay = 0) {
                timers.push({ callback, delay });
                return timers.length;
            }
        },
        cleanTikTokUsername: username => String(username || '').trim().replace(/^@+/, ''),
        normalizeAvatarUrl: value => value,
        playGiftVideo() {},
        playFanfare() {},
        addLiveLog() {},
        renderBoxes() {},
        updateConfigUI() {},
        updateShuffleCountersUI() {},
        renderGiftQueue() {},
        saveGameState() {},
        awardBoxReward: async (box, username, avatarUrl) => {
            awards.push({ amount: box.stars, username, avatarUrl });
        },
        spinWheel(username, options) {
            spins.push({
                username,
                options,
                allBoxesClosed: context.boxes.every(box => !box.opened)
            });
        }
    };

    vm.runInNewContext(functions.join('\n'), context);
    return {
        get boxes() { return context.boxes; },
        gameState,
        pool,
        awards,
        spins,
        timers,
        context
    };
}

test('opening a box reveals its prize, then reshuffles all boxes before the next queued gift', async () => {
    const harness = createHarness();
    const previousDistribution = harness.boxes.map(box => box.stars);

    harness.context.openBox(1, 'premier_joueur', false);

    assert.equal(harness.gameState.phase, 'REVEALING');
    assert.equal(harness.boxes[0].opened, true);

    harness.context.handleIncomingGift('joueur_suivant', 'Cadeau', 100, '', true);
    assert.equal(harness.gameState.pendingGifts.length, 1);
    assert.equal(harness.spins.length, 0);

    const revealTimer = harness.timers.find(timer => timer.delay === 3400);
    assert(revealTimer, 'the prize reveal timer is scheduled');
    revealTimer.callback();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(harness.gameState.phase, 'IDLE');
    assert(harness.boxes.every(box => !box.opened), 'every box is closed before the next turn');
    assert(harness.boxes.every((box, index) => box.stars !== previousDistribution[index]),
        'no box keeps the same reward in consecutive distributions');
    assert.deepEqual(
        harness.boxes.map(box => box.stars).sort((a, b) => a - b),
        previousDistribution.slice().sort((a, b) => a - b),
        'the complete reward pool is preserved'
    );

    const queueTimer = harness.timers.find(timer => timer.delay === 0);
    assert(queueTimer, 'the queued gift is scheduled after the shuffle');
    queueTimer.callback();
    assert.equal(harness.spins.length, 1);
    assert.equal(harness.spins[0].username, 'joueur_suivant');
    assert.equal(harness.spins[0].allBoxesClosed, true);
});

test('a real win waits for the wallet credit before closing and shuffling the boxes', async () => {
    const harness = createHarness();
    let resolveAward;
    const award = new Promise(resolve => { resolveAward = resolve; });
    harness.context.awardBoxReward = () => award;
    harness.gameState.realTurn = true;

    harness.context.openBox(2, 'gagnant_reel', true);
    const revealTimer = harness.timers.find(timer => timer.delay === 3400);
    assert(revealTimer, 'the prize reveal timer is scheduled');
    revealTimer.callback();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(harness.boxes[1].opened, true);

    resolveAward();
    await new Promise(resolve => setImmediate(resolve));
    assert(harness.boxes.every(box => !box.opened));
});

test('a presenter-selected box credits every positive reward to the gift sender', () => {
    for (const stars of [5, 200, 1000]) {
        const harness = createHarness();
        harness.boxes[1].stars = stars;
        harness.gameState.phase = 'HOST_CHOICE';
        harness.gameState.realTurn = true;
        harness.gameState.activePlayer = 'donateur';
        harness.gameState.activePlayerAvatar = 'https://example.test/avatar.png';

        harness.context.openBox(2, 'Présentateur', false);

        assert.deepEqual(harness.awards, [{
            amount: stars,
            username: 'donateur',
            avatarUrl: 'https://example.test/avatar.png'
        }]);
        assert.equal(harness.boxes[1].winner, 'donateur');
    }
});

test('a presenter-selected zero-star box does not award the gift sender', () => {
    const harness = createHarness();
    harness.gameState.phase = 'HOST_CHOICE';
    harness.gameState.realTurn = true;
    harness.gameState.activePlayer = 'donateur';

    harness.context.openBox(1, 'Présentateur', false);

    assert.deepEqual(harness.awards, []);
});

test('restoring an older save with an open box starts a closed, reshuffled round', () => {
    const previousDistribution = [0, 5, 2, 10, 15, 100, 1000, 50, 88, 199, 0, 25];
    const savedBoxes = previousDistribution.map((stars, index) => ({
        id: index + 1,
        stars,
        opened: index === 0,
        winner: index === 0 ? 'ancien_joueur' : null
    }));
    const math = Object.create(Math);
    math.random = () => 0;
    const context = {
        GAME_SAVE_KEY: 'gryphon-box-save',
        BOX_REVEAL_DURATION_MS: 3400,
        boxes: [],
        gameState: { drawCount: 1, changedSlotsCount: 12 },
        Math: math,
        localStorage: {
            getItem: () => JSON.stringify({
                boxes: savedBoxes,
                drawCount: 4,
                changedSlotsCount: 12,
                spinSpeed: 100,
                soundEnabled: true,
                wheelSoundVolume: 80,
                giftVideoVolume: 100
            })
        },
        saveGameState() {}
    };

    vm.runInNewContext([
        functions[0],
        functions[1],
        restoreFunction
    ].join('\n'), context);

    assert.equal(context.restoreSavedGameState(), true);
    assert(context.boxes.every(box => !box.opened && box.winner === null));
    assert(context.boxes.every((box, index) => box.stars !== previousDistribution[index]));
    assert.equal(context.gameState.drawCount, 5);
});
