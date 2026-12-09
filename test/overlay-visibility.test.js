const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('Maison Overlay remains available by link and is scalable across game pages', () => {
    const homepage = fs.readFileSync(path.join(__dirname, '..', 'accueil.html'), 'utf8');
    const navigation = homepage.match(/<nav class="nav wrap"[\s\S]*?<\/nav>/)?.[0];
    const server = fs.readFileSync(path.join(__dirname, '..', 'serveur.js'), 'utf8');
    const gameRoutes = server.match(/const gameRouteIds = new Map\(\[([\s\S]*?)\]\);\s*const staticGameIds/)?.[1];
    const effects = fs.readFileSync(path.join(__dirname, '..', 'arcade-effects.js'), 'utf8');
    const overlayPage = fs.readFileSync(path.join(__dirname, '..', 'arcade-treasure-overlay.html'), 'utf8');
    const giftRenderer = effects.match(/function addTreasureGift\(gift, sourceUsername\) \{([\s\S]*?)\n    \}\n\n    window\.addEventListener\('storage'/)?.[1];
    const treasureSocketGuard = server.match(/const canUseTreasureOverlay = Boolean\(([\s\S]*?)\);/)?.[1];

    assert.ok(navigation, 'main navigation should exist');
    assert.ok(gameRoutes, 'game routes should exist');
    assert.ok(giftRenderer, 'Maison Overlay gift handler should exist');
    assert.ok(treasureSocketGuard, 'Maison Overlay WebSocket access guard should exist');
    assert.match(navigation, /id="creator-overlays-nav"[^>]*href="#creator-overlays"/);
    assert.match(navigation, /id="admin-overlays-nav"[^>]*href="#admin-overlays"/);
    assert.doesNotMatch(gameRoutes, /arcade-treasure-overlay/);
    assert.match(giftRenderer, /location\.pathname !== '\/arcade-treasure-overlay\.html'/);
    assert.match(giftRenderer, /arcade:gingerbread-gift/);
    assert.doesNotMatch(giftRenderer, /ensureTreasureStage|renderTreasureGifts/);
    assert.doesNotMatch(treasureSocketGuard, /arcadeTreasureChestEnabled/);
    assert.match(server, /visible:\s*settings\.arcadeTreasureOverlayVisible/);
    assert.match(homepage, /arcadeTreasureOverlayVisible:\s*visible/);
    assert.match(overlayPage, /arcade:gingerbread-visibility/);
    assert.match(overlayPage, /settings\.visible === true/);
    assert.match(server, /gameRouteIds\.has\(pathname\)/);
    assert.match(server, /window\.__ARCADE_GAME_PAGE__=true/);
    assert.match(effects, /function ensureTreasureGameOverlay\(token\)/);
    assert.match(effects, /display=game/);
    assert.match(effects, /treasureOverlayScale\s*\/\s*100/);
    assert.match(homepage, /id="creator-treasure-overlay-scale"[^>]*min="1"[^>]*max="100"/);
    assert.match(homepage, /arcadeTreasureOverlayScale:\s*scale/);
});
