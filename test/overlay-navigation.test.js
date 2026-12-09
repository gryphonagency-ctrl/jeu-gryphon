const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('overlay configuration is absent from the main menu but remains available after login', () => {
    const homepage = fs.readFileSync(path.join(__dirname, '..', 'accueil.html'), 'utf8');
    const mainNavigation = homepage.match(/<nav class="nav wrap"[\s\S]*?<\/nav>/)?.[0];

    assert.ok(mainNavigation, 'main navigation should exist');
    assert.doesNotMatch(mainNavigation, /(?:admin|creator)-overlays-nav|href="#(?:admin|creator)-overlays"/);
    assert.match(homepage, /id="login-overlay-link"[^>]*hidden/);
    assert.match(homepage, /loginOverlayLink\.href = session\.isAdmin \? '#admin-overlays' : '#creator-overlays'/);
});
