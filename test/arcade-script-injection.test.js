const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const fixedImageIds = source => {
    const match = source.match(/const fixedGameImageIds = new Set\(\[([\s\S]*?)\]\);/);
    assert.ok(match);
    return new Set([...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]));
};

test('serveur injecte les scripts hors du HTML du coffre embarqué', () => {
    const server = read('../serveur.js');
    const start = server.indexOf('function injectArcadeScripts(');
    const end = server.indexOf('\nfunction normalizeAdminDashboardLayout', start);
    assert.ok(start >= 0 && end > start);
    const inject = vm.runInNewContext(`(${server.slice(start, end).trim()})`, {
        tiktokFreeGames: { requiresTikTokAccess: () => false }
    });
    const game = read('../machine_cadeaux_atelier_d_horlogerie_royale.html');
    const served = inject(game, '/machine_cadeaux_atelier_d_horlogerie_royale.html');
    const inlineScripts = [...served.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
        .map(match => match[1])
        .filter(script => script.trim());

    assert.match(served, /f\.srcdoc=COFFRE_HTML;/);
    assert.match(served, /<script src="\/arcade-presence\.js" defer><\/script><script src="\/arcade-mobile-controls\.js" defer><\/script><\/body>/);
    assert.ok(inlineScripts.length > 0);
    for (const script of inlineScripts) assert.doesNotThrow(() => new vm.Script(script));
});

test('Atelier conserve uniquement son image de vitrine fixe', () => {
    const gameId = '/machine_cadeaux_atelier_d_horlogerie_royale.html';
    const homepage = read('../accueil.html');
    const server = read('../serveur.js');

    assert.ok(fixedImageIds(homepage).has(gameId));
    assert.ok(fixedImageIds(server).has(gameId));
    assert.match(homepage, /data-game-id="\/machine_cadeaux_atelier_d_horlogerie_royale\.html"[\s\S]*?<img[^>]*src="\/images-vitrine\/machine-cadeaux\.png"/);
    assert.match(homepage, /!fixedGameImageIds\.has\(card\.dataset\.gameId\)/);
    assert.match(server, /if \(fixedGameImageIds\.has\(gameId\)\)/);
});
