const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('WebSocket URL follows the app origin and accepts browser-friendly HTTP URLs', () => {
    const html = fs.readFileSync(path.join(root, 'roue_mystere_trou_realiste.html'), 'utf8');
    const start = html.indexOf('function defaultArcadeWsUrl()');
    const end = html.indexOf('function connect()', start);
    assert(start >= 0 && end > start, 'WebSocket URL helpers are present');

    const context = {
        URL,
        location: {
            host: 'arcade.example',
            protocol: 'https:',
            href: 'https://arcade.example/roue_mystere_trou_realiste.html'
        }
    };
    vm.runInNewContext(
        `${html.slice(start, end)}; globalThis.getDefault = defaultArcadeWsUrl; globalThis.normalize = normalizeArcadeWsUrl;`,
        context
    );

    assert.equal(context.getDefault(), 'wss://arcade.example/');
    assert.equal(context.normalize('https://arcade.example/live'), 'wss://arcade.example/live');
    assert.equal(context.normalize('http://192.168.1.8:3000'), 'ws://192.168.1.8:3000/');
    assert.throws(() => context.normalize('ftp://arcade.example'), /ws:\/\/ ou wss:\/\//);
});

test('RUN credits only the local wheel wallet and schedules spins', () => {
    const html = fs.readFileSync(path.join(root, 'roue_mystere_trou_realiste.html'), 'utf8');
    const start = html.indexOf('function applyWalletRun(');
    const end = html.indexOf('\nwindow.addEventListener', start);
    assert(start >= 0 && end > start, 'local RUN accounting helper is present');

    const context = { dirty: false };
    vm.runInNewContext(
        `${html.slice(start, end)}; globalThis.apply = applyWalletRun;`,
        context
    );
    const player = { stars: 25, bet: 5 };

    assert.equal(context.apply(player, 100), 3);
    assert.equal(player.stars, 125);
    assert.equal(player.bet, 105);
    assert.equal(context.dirty, true);

    assert.equal(context.apply(player, 0), 0);
    assert.equal(player.stars, 125);
    assert.equal(context.apply(player, 500), 5);
    assert.equal(player.stars, 625);
});

test('Roue Mystère is registered, listed, and uses an exportable save key', () => {
    const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
    const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'roue_mystere_trou_realiste.html'), 'utf8');

    assert.match(server, /'\/roue_mystere_trou_realiste\.html'/);
    assert.match(server, /'\/images-vitrine\/roue-mystere-trou-realiste\.svg'/);
    assert.match(homepage, /data-game-id="\/roue_mystere_trou_realiste\.html"/);
    assert.match(html, /data-save-key="roue-mystere-trou-realiste-save"/);
    assert.match(html, /id="walletBanner" hidden/);
    assert.match(html, /id="wsUrl"/);
});
