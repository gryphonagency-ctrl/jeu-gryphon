const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('la lecture native reprend sans recharger la video depuis le debut', () => {
    const mediaOverlay = fs.readFileSync(path.join(root, 'media-overlay.html'), 'utf8');
    const arcadeEffects = fs.readFileSync(path.join(root, 'arcade-effects.js'), 'utf8');
    const game = fs.readFileSync(path.join(root, 'coin-pusher-tiktok.html'), 'utf8');
    const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');

    assert.match(mediaOverlay, /video\.onended = video\.onerror = endVideo/);
    assert.match(mediaOverlay, /video\.play\(\)\.catch\(error =>/);
    assert.match(mediaOverlay, /setTimeout\(\(\) => \{ pending = 1; done\(\); \}, 60000\)/);
    assert.doesNotMatch(mediaOverlay, /recoverStalledVideo|stallRetries|video\.src\s*=\s*source/);
    assert.match(mediaOverlay, /firstLiveEvent\('gift-alert', data\.gift \|\| \{\}\)/);

    assert.match(arcadeEffects, /mediaAlertVideo\.onended = mediaAlertVideo\.onerror = finishItem/);
    assert.match(arcadeEffects, /mediaAlertVideo\.play\(\)\.catch\(error =>/);
    assert.doesNotMatch(arcadeEffects, /recoverStalledVideo|stallRetries|mediaAlertVideo\.src\s*=\s*source/);
    assert.match(arcadeEffects, /if \(!alert \|\| alert\.videoUrl \|\| \(!alert\.audioUrl && !alert\.imageUrl\)\) return;/);
    assert.match(server, /gameMessage\.suppressInGameHeartOfDayVideo = true/);
    assert.match(game, /!data\.suppressInGameHeartOfDayVideo && !alreadyHandled/);
    assert.match(game, /handledHeartOfDayGiftIds\.has\(messageId\)/);
});
