const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const homepage = fs.readFileSync(path.join(__dirname, '..', 'accueil.html'), 'utf8').replace(/\r\n/g, '\n');
const functionStart = homepage.indexOf('async function refreshGameAccessVisibility()');
const functionEnd = homepage.indexOf('\n        }\n\n        logoutButton.addEventListener', functionStart);
assert(functionStart >= 0 && functionEnd > functionStart, 'the game visibility refresh function is present');
const refreshFunction = homepage.slice(functionStart, functionEnd + '\n        }'.length);

test('the hidden attribute hides cards and admin controls despite component display styles', () => {
    assert.match(homepage, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

async function refreshVisibility(hiddenIds, game) {
    const card = { hidden: false, dataset: {} };
    let managedRefreshes = 0;
    const context = {
        fetch: async () => ({
            ok: true,
            json: async () => ({ hidden: hiddenIds, allowedGameIds: [] })
        }),
        gameCardsById: new Map([['/game.html', card]]),
        gameCatalogById: new Map([['/game.html', game]]),
        FREE_TRIAL_GAMES: new Set(),
        refreshManagedGameFields() {
            managedRefreshes += 1;
        },
        updateGameLaunchVisibility() {}
    };

    await vm.runInNewContext(
        `(async () => { ${refreshFunction}; await refreshGameAccessVisibility(); })()`,
        context
    );
    return { card, game, managedRefreshes };
}

test('a hidden game stays hidden and shows its restore state after reloading the catalog', async () => {
    const result = await refreshVisibility(['/game.html'], { hidden: false });

    assert.equal(result.card.hidden, true);
    assert.equal(result.game.hidden, true);
    assert.equal(result.managedRefreshes, 1);
});

test('restoring a game clears its hidden state and makes its card visible', async () => {
    const result = await refreshVisibility([], { hidden: true });

    assert.equal(result.card.hidden, false);
    assert.equal(result.game.hidden, false);
    assert.equal(result.managedRefreshes, 1);
});
