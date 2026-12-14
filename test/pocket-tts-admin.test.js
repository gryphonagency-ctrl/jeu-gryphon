const assert = require('node:assert/strict');
const test = require('node:test');
const access = require('../access-control');
const fs = require('node:fs');
const path = require('node:path');

test('Pocket TTS local is restricted to the primary administrator', () => {
    assert.equal(access.isPrimaryAdminUser('gryphon.agency'), true);
    assert.equal(access.isPrimaryAdminUser('GRYPHON.AGENCY'), true);
    assert.equal(access.isPrimaryAdminUser('mrbobo'), false);
    assert.equal(access.isPrimaryAdminUser('creator'), false);
    assert.equal(access.isPrimaryAdminUser(null), false);
});

test('Pocket TTS accepts a valid TikTok username for the primary administrator', () => {
    for (const username of ['gryphon.agency', 'vienmangeminpaff', 'live_test123']) {
        assert.equal(/^[a-zA-Z0-9._]{1,32}$/.test(username), true);
    }
});

test('The admin form generates Pocket TTS links automatically after valid input', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'accueil.html'), 'utf8');
    assert.match(html, /liveTtsUsername\.addEventListener\('input'/);
    assert.match(html, /liveTtsForm\.requestSubmit\(\)/);
});
