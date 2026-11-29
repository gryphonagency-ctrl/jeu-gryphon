const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
const game = fs.readFileSync(path.join(root, 'tir_a_la_corde_tiktok_realiste.html'), 'utf8');

test('registers the realistic rope game for subscribers and serves its vitrine image', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/tir_a_la_corde_tiktok_realiste\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/tir_a_la_corde_tiktok_realiste\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/tir_a_la_corde_tiktok_realiste\.html['"],\s*['"]\/tir_a_la_corde_tiktok_realiste\.html['"]/);
    assert.match(server, /['"]\/tir_a_la_corde_tiktok_realiste\.html['"],\s*\[path\.join\(__dirname,\s*['"]tir_a_la_corde_tiktok_realiste\.html['"]/);
    assert.match(server, /images-vitrine\/tir-a-la-corde-tiktok-realiste\.png/);
    assert.match(homepage, /data-game-id="\/tir_a_la_corde_tiktok_realiste\.html"[\s\S]*?NOUVEAU \/ ABONNEMENT/);
});

test('keeps game scripts parseable and uses a save key distinct from the other rope game', () => {
    const scripts = Array.from(game.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
        .filter(script => script.trim());
    assert.ok(scripts.length > 0, 'expected inline game scripts');
    for (const [index, script] of scripts.entries()) {
        assert.doesNotThrow(() => new vm.Script(script, { filename: `inline-${index + 1}.js` }));
    }
    assert.match(game, /data-save-key="tir-a-la-corde-tiktok-realiste-save"/);
    assert.doesNotMatch(game, /ws:\/\/localhost|wsUrlInput|connectRealWebSocket/);
});
