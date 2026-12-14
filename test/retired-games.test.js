const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
const retiredGames = [
    '/telepusher.html',
    '/billes-tour.html',
    '/live-photo-printer-studio.html',
    '/dessiner-cest-gagne.html',
    '/coin-pusher-3d-preview.html'
];

test('retired games are absent while the realistic photo printer variant remains', () => {
    for (const gameId of retiredGames) {
        assert.equal(fs.existsSync(path.join(root, gameId.slice(1))), false, `${gameId} source is removed`);
        assert.equal(server.includes(gameId), false, `${gameId} has no server registration`);
        assert.equal(homepage.includes(gameId), false, `${gameId} has no homepage reference`);
    }

    assert.equal(
        fs.existsSync(path.join(root, 'live-photo-printer-studio-realiste.html')),
        true
    );
    assert.match(server, /\/live-photo-printer-studio-realiste\.html/);
    assert.match(homepage, /\/live-photo-printer-studio-realiste\.html/);
});
