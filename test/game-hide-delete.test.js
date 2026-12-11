const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const homepage = fs.readFileSync(path.join(__dirname, '..', 'accueil.html'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'serveur.js'), 'utf8');

test('hiding or deleting a game removes its whole grid shell', () => {
    assert.match(homepage, /function setGameCardVisibility\(card, hidden\)[\s\S]*?gridItem\.hidden = hidden/);
    assert.match(homepage, /function removeGameCardFromGrid\(card\)[\s\S]*?getGameGridItem\(card\)\.remove\(\)/);
    assert.match(homepage, /shell\.hidden = card\.hidden/);
    assert.match(homepage, /removeGameCardFromGrid\(gameCardsById\.get\(game\.id\)\)/);
    assert.match(homepage, /setGameCardVisibility\(card, isHidden\)/);
    assert.match(homepage, /document\.getElementById\('free-games-title'\)\?\.remove\(\)/);
    assert.match(homepage, /document\.getElementById\('paid-games-title'\)\?\.remove\(\)/);
});

test('hidden games are absent from public listings and blocked by direct routes', () => {
    assert.match(server, /game\.uploaded && \(session\.isAdmin \|\| !hiddenGames\.includes\(game\.id\)\)/);
    assert.match(server, /store\.getHiddenGames\(\)\.includes\(game\.id\) && !access\.isAdmin\(req\)/);
    assert.match(server, /gameId && store\.getHiddenGames\(\)\.includes\(gameId\) && !access\.isAdmin\(req\)/);
});
