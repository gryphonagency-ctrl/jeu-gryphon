const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');

test('Gryphon Box est protégé par abonnement et enregistré dans la vitrine', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/gryphon-box\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/gryphon-box\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/gryphon-box\.html['"],\s*['"]\/gryphon-box\.html['"]/);
    assert.match(server, /['"]\/gryphon-box\.html['"],\s*\[path\.join\(__dirname,\s*['"]gryphon-box\.html['"]/);
    assert.match(server, /['"]\/images-vitrine\/gryphon-box\.svg['"]/);

    const freeTrialRoutes = server.match(/const freeTrialRoutes = new Set\(\[([\s\S]*?)\]\);/)?.[1];
    assert.ok(freeTrialRoutes);
    assert.doesNotMatch(freeTrialRoutes, /gryphon-box/);

    const gameCard = homepage.match(/<a class="game-card" data-game-id="\/gryphon-box\.html"[\s\S]*?<\/a>/)?.[0];
    assert.ok(gameCard);
    assert.match(gameCard, /NOUVEAU \/ ABONNEMENT/);
    assert.match(gameCard, /\/images-vitrine\/gryphon-box\.svg/);
});
