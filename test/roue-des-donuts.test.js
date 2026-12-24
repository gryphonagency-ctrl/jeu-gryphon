const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('La Roue des Donuts est servie, protégée et enregistrée comme jeu statique', () => {
    const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');

    assert.match(server, /'\/roue-des-donuts\.html'/);
    assert.match(server, /store\.grantGameAccessToExistingCreators\('\/roue-des-donuts\.html'\)/);
    assert.match(server, /'\/roue-des-donuts\.html': 'La Roue des Donuts'/);
    assert.match(server, /\['\/roue-des-donuts\.html', '\/roue-des-donuts\.html'\]/);
    assert.ok(server.includes("'/images-vitrine/roue-des-donuts.png'"));
});

test('La carte d’accueil et son aperçu pointent vers le jeu et sa capture', () => {
    const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');

    assert.match(homepage, /data-game-id="\/roue-des-donuts\.html"/);
    assert.match(homepage, /\/images-vitrine\/roue-des-donuts\.png/);
    assert.match(homepage, /'\/roue-des-donuts\.html': \{ title: 'La Roue des Donuts'/);
});

test('Le jeu traite les RUN réels, la sauvegarde et les simulateurs d’effets', () => {
    const game = fs.readFileSync(path.join(root, 'roue-des-donuts.html'), 'utf8');

    assert.match(game, /window\.addEventListener\("arcade:wallet-run",handleWalletRun\)/);
    assert.match(game, /window\.ArcadeStars\.award/);
    assert.match(game, /data-save-key="roue-des-donuts-save"/);
    assert.match(game, /ArcadeEffects\?\.simulateBigGift/);
    assert.match(game, /ArcadeEffects\?\.simulateShare/);
});

test('La sourdine coupe aussi la voix des annonces sans bloquer leur fin', () => {
    const game = fs.readFileSync(path.join(root, 'roue-des-donuts.html'), 'utf8');

    assert.match(game, /Voix narrative de Donny \(décochez pour couper\)/);
    assert.match(game, /if\(!son\|\|!cfg\.voix\)\{if\(done\)done\(\);return\}/);
});
