const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const game = fs.readFileSync(path.join(root, 'carte-pusher.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
const gameScript = Array.from(game.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
    .find(script => script.trim());

test('enregistre Carte Pusher, son accès, sa carte et son visuel', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/carte-pusher\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/carte-pusher\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/carte-pusher\.html['"],\s*['"]\/carte-pusher\.html['"]/);
    assert.match(server, /['"]\/carte-pusher\.html['"],\s*\[path\.join\(__dirname,\s*['"]carte-pusher\.html['"]/);
    assert.match(server, /['"]\/images-vitrine\/carte-pusher\.svg['"]/);
    assert.ok(fs.existsSync(path.join(root, 'images-vitrine', 'carte-pusher.svg')));
    assert.match(homepage, /data-game-id="\/carte-pusher\.html"/);
    assert.match(homepage, /src="\/images-vitrine\/carte-pusher\.svg"/);
    assert.match(game, /data-save-key="carte-pusher-save"/);
});

test('le script de Carte Pusher est syntaxiquement valide', () => {
    assert.ok(gameScript);
    assert.doesNotThrow(() => new vm.Script(gameScript, { filename: 'carte-pusher.js' }));
});
