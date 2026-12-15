const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('les videos bloquees sont relancees puis passees apres deux echecs', () => {
    const mediaOverlay = fs.readFileSync(path.join(root, 'media-overlay.html'), 'utf8');
    const arcadeEffects = fs.readFileSync(path.join(root, 'arcade-effects.js'), 'utf8');
    assert.match(mediaOverlay, /video\.onwaiting\s*=\s*video\.onstalled\s*=\s*recoverStalledVideo/);
    assert.match(mediaOverlay, /stallRetries\s*<=\s*1/);
    assert.match(mediaOverlay, /video\.load\(\)/);
    assert.match(mediaOverlay, /setTimeout\(\(\) => \{ pending = 1; done\(\); \}, 20000\)/);
    assert.match(arcadeEffects, /mediaAlertVideo\.onwaiting\s*=\s*mediaAlertVideo\.onstalled\s*=\s*recoverStalledVideo/);
    assert.match(arcadeEffects, /stallRetries\s*<=\s*1/);
});
