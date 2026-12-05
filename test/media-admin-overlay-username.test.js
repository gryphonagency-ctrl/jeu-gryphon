const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createMediaAdmin } = require('../media-admin');

test('media library exposes the increased per-file limit and keeps its account quota', t => {
    const mediaDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'griffon-media-limits-'));
    t.after(() => fs.rmSync(mediaDirectory, { recursive: true, force: true }));

    const handle = createMediaAdmin({
        mediaDirectory,
        getUser: () => 'alice',
        canManage: () => true,
        canManageUser: () => true,
        onOverlayRevoke: () => {},
        getTikTokUsername: () => 'alice',
        readJsonBody: () => {}
    });
    const response = {
        writeHead(status) { this.statusCode = status; },
        end(body) { this.body = body; }
    };

    handle({ method: 'GET', resume() {} }, response, '/api/media', new URLSearchParams());

    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body).limits, {
        fileBytes: 100 * 1024 * 1024,
        totalBytes: 300 * 1024 * 1024,
        files: 100
    });
});

test('existing overlay links use the current TikTok username without changing their token', t => {
    const mediaDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'griffon-overlay-'));
    t.after(() => fs.rmSync(mediaDirectory, { recursive: true, force: true }));

    const token = 'a'.repeat(64);
    fs.writeFileSync(path.join(mediaDirectory, 'overlay-tokens.json'), JSON.stringify({
        alice: { token, username: 'ancien_pseudo' }
    }));
    let currentUsername = 'nouveau_pseudo';
    let overlayAccessEnabled = true;
    const handle = createMediaAdmin({
        mediaDirectory,
        getUser: () => 'alice',
        canManage: () => true,
        canManageUser: () => overlayAccessEnabled,
        onOverlayRevoke: () => {},
        getTikTokUsername: () => currentUsername,
        readJsonBody: () => {}
    });

    assert.deepEqual(handle.findOverlay(token), {
        owner: 'alice',
        username: 'nouveau_pseudo'
    });
    assert.equal(JSON.parse(fs.readFileSync(path.join(mediaDirectory, 'overlay-tokens.json'), 'utf8'))
        .alice.token, token);

    currentUsername = 'pseudo_suivant';
    assert.equal(handle.findOverlay(token).username, 'pseudo_suivant');
    overlayAccessEnabled = false;
    assert.equal(handle.findOverlay(token), null);
});

test('changing the overlay username updates the active username without rotating the link', async t => {
    const mediaDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'griffon-overlay-username-'));
    t.after(() => fs.rmSync(mediaDirectory, { recursive: true, force: true }));

    const token = 'c'.repeat(64);
    fs.writeFileSync(path.join(mediaDirectory, 'overlay-tokens.json'), JSON.stringify({
        alice: { token, username: 'ancien_pseudo' }
    }));
    let currentUsername = 'ancien_pseudo';
    const handle = createMediaAdmin({
        mediaDirectory,
        getUser: () => 'alice',
        canManage: () => true,
        canManageUser: () => true,
        onOverlayRevoke: () => {},
        onOverlayUsernameChange: (_owner, username) => { currentUsername = username; },
        getTikTokUsername: () => currentUsername,
        readJsonBody: (_req, _res, callback) => callback({
            action: 'overlay-set-username',
            username: 'nouveau_pseudo'
        })
    });
    const response = {
        writeHead(status) { this.statusCode = status; },
        end(body) { this.body = body; }
    };

    handle({ method: 'POST', resume() {} }, response, '/api/media', new URLSearchParams());
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).overlayUsername, 'nouveau_pseudo');
    assert.equal(handle.findOverlay(token).username, 'nouveau_pseudo');
    assert.equal(JSON.parse(fs.readFileSync(path.join(mediaDirectory, 'overlay-tokens.json'), 'utf8'))
        .alice.token, token);
});

test('revoking an overlay link notifies the server and invalidates its token', async t => {
    const mediaDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'griffon-overlay-revoke-'));
    t.after(() => fs.rmSync(mediaDirectory, { recursive: true, force: true }));

    const token = 'b'.repeat(64);
    fs.writeFileSync(path.join(mediaDirectory, 'overlay-tokens.json'), JSON.stringify({
        alice: { token, username: 'pseudo' }
    }));
    let revokedOwner = '';
    const handle = createMediaAdmin({
        mediaDirectory,
        getUser: () => 'alice',
        canManage: () => true,
        canManageUser: () => true,
        onOverlayRevoke: owner => { revokedOwner = owner; },
        getTikTokUsername: () => 'pseudo',
        readJsonBody: (_req, _res, callback) => callback({ action: 'overlay-revoke' })
    });
    const response = {
        writeHead(status) { this.statusCode = status; },
        end(body) { this.body = body; }
    };

    handle({ method: 'POST', resume() {} }, response, '/api/media', new URLSearchParams());
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(response.statusCode, 200);
    assert.equal(revokedOwner, 'alice');
    assert.equal(handle.findOverlay(token), null);
});

test('revoked overlay access blocks alerts and media-file requests', t => {
    const mediaDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'griffon-overlay-access-'));
    t.after(() => fs.rmSync(mediaDirectory, { recursive: true, force: true }));

    const handle = createMediaAdmin({
        mediaDirectory,
        getUser: () => 'alice',
        canManage: () => true,
        canManageUser: () => false,
        onOverlayRevoke: () => {},
        readJsonBody: () => {}
    });
    const createResponse = () => ({
        writeHead(status) { this.statusCode = status; },
        end(body) { this.body = body; }
    });
    const alertsResponse = createResponse();
    const mediaResponse = createResponse();

    handle({ method: 'GET', headers: {} }, alertsResponse, '/api/media-alerts', new URLSearchParams('user=alice'));
    handle({ method: 'GET', headers: {} }, mediaResponse, `/media-files/alice/${'a'.repeat(36)}.mp3`, new URLSearchParams());

    assert.equal(alertsResponse.statusCode, 403);
    assert.equal(mediaResponse.statusCode, 404);
});
