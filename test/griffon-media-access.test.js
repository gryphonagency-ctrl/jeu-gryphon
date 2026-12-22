const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Writable } = require('node:stream');
const test = require('node:test');
const { createMediaAdmin } = require('../media-admin');

const adminToken = 'a'.repeat(64);
const creatorToken = 'b'.repeat(64);

function createFixture(t, readJsonBody = () => {}, mediaAdminOptions = {}) {
    const mediaDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'griffon-media-access-'));
    t.after(() => fs.rmSync(mediaDirectory, { recursive: true, force: true }));

    for (const [username, token] of [['admin', adminToken], ['alice', creatorToken]]) {
        const userDirectory = path.join(mediaDirectory, 'users', username);
        fs.mkdirSync(userDirectory, { recursive: true });
        fs.writeFileSync(path.join(userDirectory, 'index.json'), JSON.stringify({
            files: [],
            alerts: {
                comment_griffon: { audio: 'c'.repeat(36) + '.mp3' },
                comment_bobo: { audio: 'd'.repeat(36) + '.mp3' },
                comment_city: { audio: 'e'.repeat(36) + '.mp3' }
            },
            carouselAlerts: {}
        }));
    }
    fs.writeFileSync(path.join(mediaDirectory, 'overlay-tokens.json'), JSON.stringify({
        admin: { token: adminToken },
        alice: { token: creatorToken }
    }));

    const handle = createMediaAdmin({
        mediaDirectory,
        getUser: req => req.username,
        canManage: () => true,
        canManageUser: () => true,
        isAdminUser: username => username === 'admin',
        canUseGriffon: (req, owner) => req.isAdmin === true && owner === 'admin',
        readJsonBody,
        ...mediaAdminOptions
    });
    const response = () => ({
        writeHead(status) { this.statusCode = status; },
        end(body) { this.body = body; }
    });
    return { handle, response, mediaDirectory };
}

test('only admin overlays expose the Griffon alert; other comment alerts remain available', t => {
    const { handle, response } = createFixture(t);
    const creatorResponse = response();
    const adminResponse = response();

    handle({ method: 'GET', headers: {} }, creatorResponse, '/api/overlay-alerts',
        new URLSearchParams(`token=${creatorToken}`));
    handle({ method: 'GET', headers: {} }, adminResponse, '/api/overlay-alerts',
        new URLSearchParams(`token=${adminToken}`));

    const creatorAlerts = JSON.parse(creatorResponse.body).alerts;
    const adminAlerts = JSON.parse(adminResponse.body).alerts;
    assert.equal(creatorAlerts.comment_griffon, undefined);
    assert.ok(creatorAlerts.comment_bobo);
    assert.ok(creatorAlerts.comment_city);
    assert.ok(adminAlerts.comment_griffon);
    assert.ok(adminAlerts.comment_bobo);
    assert.ok(adminAlerts.comment_city);
});

test('revoked account access blocks existing overlay links and the carousel API', t => {
    let authorized = true;
    const { handle, response } = createFixture(t, undefined, {
        canManageUser: username => username === 'admin' || authorized,
        canManageCarousel: (_req, username) => username === 'admin' || authorized
    });

    assert.equal(handle.findOverlayOwner(creatorToken), 'alice');
    const beforeRevocation = response();
    handle({ method: 'GET', headers: {} }, beforeRevocation, '/api/overlay-alerts',
        new URLSearchParams(`token=${creatorToken}`));
    assert.equal(beforeRevocation.statusCode, 200);

    authorized = false;
    assert.equal(handle.findOverlayOwner(creatorToken), null);
    const overlayAfterRevocation = response();
    handle({ method: 'GET', headers: {} }, overlayAfterRevocation, '/api/overlay-alerts',
        new URLSearchParams(`token=${creatorToken}`));
    assert.equal(overlayAfterRevocation.statusCode, 403);

    const linkedMediaAfterRevocation = response();
    handle({ method: 'GET', headers: {} }, linkedMediaAfterRevocation,
        `/media-files/alice/${'f'.repeat(36)}.mp3`, new URLSearchParams());
    assert.equal(linkedMediaAfterRevocation.statusCode, 404);

    const carouselAfterRevocation = response();
    handle({ method: 'GET', headers: {}, username: 'alice' }, carouselAfterRevocation,
        '/api/gift-carousel', new URLSearchParams());
    assert.equal(carouselAfterRevocation.statusCode, 403);
});

test('private media links are not cached and stop serving after access is revoked', async t => {
    let authorized = true;
    const { handle, mediaDirectory } = createFixture(t, undefined, {
        canManageUser: username => username === 'admin' || authorized
    });
    const fileId = `${'f'.repeat(36)}.mp3`;
    fs.writeFileSync(path.join(mediaDirectory, 'users', 'alice', fileId), Buffer.from('audio'));

    const result = new Writable({
        write(_chunk, _encoding, callback) {
            callback();
        }
    });
    result.writeHead = (status, headers = {}) => {
        result.statusCode = status;
        result.headers = headers;
    };
    const finished = new Promise((resolve, reject) => {
        result.once('finish', resolve);
        result.once('error', reject);
    });
    handle({ method: 'GET', headers: {} }, result, `/media-files/alice/${fileId}`,
        new URLSearchParams());
    await finished;

    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['Cache-Control'], 'private, no-store');

    authorized = false;
    const denied = {
        writeHead(status, headers = {}) {
            this.statusCode = status;
            this.headers = headers;
        },
        end() {}
    };
    handle({ method: 'GET', headers: {} }, denied, `/media-files/alice/${fileId}`,
        new URLSearchParams());
    assert.equal(denied.statusCode, 404);
    assert.equal(denied.headers['Cache-Control'], 'no-store');
});

test('the game media API never exposes Griffon alerts to non-admin requests', t => {
    const { handle, response } = createFixture(t);
    const creatorResponse = response();
    const adminResponse = response();

    handle({ method: 'GET', headers: {}, isAdmin: false }, creatorResponse, '/api/media-alerts',
        new URLSearchParams('user=admin'));
    handle({ method: 'GET', headers: {}, isAdmin: true }, adminResponse, '/api/media-alerts',
        new URLSearchParams('user=admin'));

    assert.equal(JSON.parse(creatorResponse.body).alerts.comment_griffon, undefined);
    assert.ok(JSON.parse(creatorResponse.body).alerts.comment_bobo);
    assert.ok(JSON.parse(creatorResponse.body).alerts.comment_city);
    assert.ok(JSON.parse(adminResponse.body).alerts.comment_griffon);
});

test('non-admins cannot save a Griffon alert, even by bypassing the interface', async t => {
    const { handle, response } = createFixture(t, (_req, _res, callback) => callback({
        action: 'set-alert',
        event: 'comment_griffon'
    }));
    const result = response();

    handle({ method: 'POST', headers: {}, username: 'alice', resume() {} }, result,
        '/api/media', new URLSearchParams());
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(result.statusCode, 403);
    assert.match(JSON.parse(result.body).message, /réservée aux comptes administrateur/i);
});

test('media manager returns permission state and hides legacy Griffon alerts from non-admins', t => {
    const { handle, response } = createFixture(t);
    const creatorResponse = response();
    const adminResponse = response();

    handle({ method: 'GET', headers: {}, username: 'alice', isAdmin: false }, creatorResponse,
        '/api/media', new URLSearchParams());
    handle({ method: 'GET', headers: {}, username: 'admin', isAdmin: true }, adminResponse,
        '/api/media', new URLSearchParams());

    const creatorData = JSON.parse(creatorResponse.body);
    const adminData = JSON.parse(adminResponse.body);
    assert.equal(creatorData.canUseGriffon, false);
    assert.equal(creatorData.isAdmin, false);
    assert.equal(creatorData.alerts.comment_griffon, undefined);
    assert.ok(creatorData.alerts.comment_bobo);
    assert.ok(creatorData.alerts.comment_city);
    assert.equal(adminData.canUseGriffon, true);
    assert.equal(adminData.isAdmin, true);
    assert.ok(adminData.alerts.comment_griffon);
});

test('carousel reads the global gift catalog instead of a creator’s stale cached list', t => {
    const globalGiftCatalog = [{ id: 987, name: 'Current gift', coinValue: 20, imageUrl: '' }];
    const { handle, response } = createFixture(t, undefined, {
        getGlobalGiftCatalog: () => globalGiftCatalog
    });
    const result = response();

    handle({ method: 'GET', headers: {}, username: 'alice' }, result,
        '/api/gift-carousel', new URLSearchParams());

    const data = JSON.parse(result.body);
    assert.deepEqual(data.giftCatalog, globalGiftCatalog);
    assert.equal(data.giftCatalogIsGlobal, true);
});

test('carousel cache cannot insert unverified gifts into the global catalog', async t => {
    const globalGiftCatalog = [{ id: 987, name: 'Verified gift', coinValue: 20, imageUrl: '' }];
    const { handle, response } = createFixture(t, (_req, _res, callback) => callback({
        action: 'cache-tiktok-gift-catalog',
        gifts: [{ id: 432, name: 'Live gift', coinValue: 8, imageUrl: '' }]
    }), {
        getGlobalGiftCatalog: () => globalGiftCatalog
    });
    const postResult = response();

    handle({ method: 'POST', headers: {}, username: 'alice', resume() {} }, postResult,
        '/api/gift-carousel', new URLSearchParams());
    await new Promise(resolve => setImmediate(resolve));
    const getResult = response();
    handle({ method: 'GET', headers: {}, username: 'alice' }, getResult,
        '/api/gift-carousel', new URLSearchParams());

    assert.equal(JSON.parse(postResult.body).success, true);
    assert.deepEqual(JSON.parse(getResult.body).giftCatalog, globalGiftCatalog);
});
