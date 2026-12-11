const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'account-store.js'), 'utf8');

function createFavoritesStore(initial = {}) {
    const start = source.indexOf('function getGameFavorites(username)');
    const end = source.indexOf('\nfunction isUserRevoked', start);
    assert(start >= 0 && end > start, 'game favorite store functions are present');

    const store = { gameFavorites: initial };
    const context = {
        readStore: () => store,
        updateStore: mutator => mutator(store)
    };
    vm.runInNewContext(
        `${source.slice(start, end)}; globalThis.favorites = { getGameFavorites, setGameFavorite, listGameFavorites };`,
        context
    );
    return context.favorites;
}

function createGameDeletionStore(initial) {
    const start = source.indexOf('function deleteGame(gameId)');
    const end = source.indexOf('\nfunction getGameFilesDirectory', start);
    assert(start >= 0 && end > start, 'game deletion store function is present');

    const store = initial;
    const context = {
        updateStore: mutator => mutator(store)
    };
    vm.runInNewContext(
        `${source.slice(start, end)}; globalThis.deleteGame = deleteGame;`,
        context
    );
    return { store, deleteGame: context.deleteGame };
}

test('game favorites are unique per account and case-insensitive', () => {
    const favorites = createFavoritesStore();

    assert.deepEqual(
        Array.from(favorites.setGameFavorite('Alice', '/pendu.html', true)),
        ['/pendu.html']
    );
    favorites.setGameFavorite('ALICE', '/pendu.html', true);
    favorites.setGameFavorite('Alice', '/plinko.html', true);

    assert.deepEqual(Array.from(favorites.getGameFavorites('alice')), ['/pendu.html', '/plinko.html']);
    assert.deepEqual(Array.from(favorites.listGameFavorites(), user => user.username), ['alice']);
});

test('removing the last favorite removes the account from the admin list', () => {
    const favorites = createFavoritesStore({ bob: ['/pendu.html'] });

    assert.deepEqual(
        Array.from(favorites.setGameFavorite('Bob', '/pendu.html', false)),
        []
    );
    assert.deepEqual(Array.from(favorites.getGameFavorites('bob')), []);
    assert.deepEqual(Array.from(favorites.listGameFavorites()), []);
});

test('deleting an uploaded game removes its favorite references', () => {
    const { store, deleteGame } = createGameDeletionStore({
        games: { removed: { uploaded: true }, retained: { uploaded: true } },
        hiddenGames: { removed: true },
        gameAccess: { alice: ['removed', 'retained'] },
        gameFavorites: { alice: ['removed'], bob: ['removed', 'retained'] }
    });

    assert.equal(deleteGame('removed').uploaded, true);
    assert.deepEqual(JSON.parse(JSON.stringify(store.gameFavorites)), { bob: ['retained'] });
    assert.deepEqual(JSON.parse(JSON.stringify(store.gameAccess)), { alice: ['retained'] });
    assert.deepEqual(JSON.parse(JSON.stringify(store.hiddenGames)), {});
});
