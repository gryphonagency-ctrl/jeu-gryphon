const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');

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
