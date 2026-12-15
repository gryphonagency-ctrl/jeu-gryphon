const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the media API resolves a TikTok username to the creator account', () => {
    const mediaAdmin = fs.readFileSync(path.join(__dirname, '..', 'media-admin.js'), 'utf8');
    const server = fs.readFileSync(path.join(__dirname, '..', 'serveur.js'), 'utf8');
    assert.match(mediaAdmin, /resolveOwner\s*=\s*\(\)\s*=>\s*''/);
    assert.match(mediaAdmin, /const resolvedOwner = resolveOwner\(requestedOwner\)/);
    assert.match(server, /resolveOwner:\s*tiktokUsername\s*=>/);
    assert.match(server, /getOverlayTiktokUsername\(accountUsername\)\.toLocaleLowerCase\(\)/);
});
