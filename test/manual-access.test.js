const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'griffon-manual-access-'));
process.env.GAME_DATA_FILE = path.join(dataDirectory, 'accounts.json');
process.env.GAME_USERS_JSON = '{}';
const store = require('../account-store');
const access = require('../access-control');

after(() => {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
});

function passwordAccount(password, fields = {}) {
    const salt = crypto.randomBytes(16).toString('hex');
    return {
        salt,
        passwordHash: crypto.scryptSync(password, salt, 64).toString('hex'),
        status: 'ACTIVE',
        createdAt: new Date().toISOString(),
        ...fields
    };
}

function loginRequest(address = '127.0.0.1') {
    const request = {
        headers: {},
        socket: { remoteAddress: address },
    };
    request.response = { setHeader(name, value) { request.headers[name] = value; } };
    return request;
}

test('admin grant converts an existing account to permanent full access', () => {
    const username = 'city';
    const password = 'existing-member-password';
    const account = passwordAccount(password, {
        subscriptionId: 'legacy-paypal-subscription',
        plan: 'mensuel',
        lastPaymentAt: new Date().toISOString()
    });
    store.saveAccount(username, account);
    store.setUserRevoked(username, true);
    store.setCreatorGameAccess(username, ['/pendu.html']);
    store.setCreatorServiceAccess(username, 'games', false);
    store.setCreatorServiceAccess(username, 'tts', false);
    store.saveAccountLiveTts(username, {
        username: 'city_live',
        tokenHash: 'a'.repeat(64)
    });
    store.setAccountTtsLinkRevoked(username, true);

    const grant = store.grantManualAccess(username);
    const savedAccount = store.getAccount(username);

    assert.deepEqual(grant, { permanent: true });
    assert.equal(savedAccount.accessMode, 'MANUAL');
    assert.equal(savedAccount.accessExpiresAt, undefined);
    assert.equal(savedAccount.durationDays, undefined);
    assert.equal(savedAccount.subscriptionId, 'legacy-paypal-subscription');
    assert.equal(store.getCreatorGameAccess(username), null);
    assert.equal(store.isUserRevoked(username), false);
    assert.equal(store.isAccountTtsLinkRevoked(username), false);
    assert.equal(access.canUseCreatorService(username, 'games'), true);
    assert.equal(access.canUseCreatorService(username, 'tts'), true);
    assert.equal(store.getAccountLiveTts(username).tokenHash, 'a'.repeat(64));

    const request = loginRequest();
    assert.equal(access.login(username, password, request, request.response).success, true);
});

test('an active PayPal subscription alone grants no login, games, or TTS access', () => {
    const username = 'subscription-only';
    const password = 'subscription-only-password';
    store.saveAccount(username, passwordAccount(password, {
        subscriptionId: 'active-paypal-subscription',
        plan: 'annuel',
        lastPaymentAt: new Date().toISOString()
    }));
    store.setCreatorServiceAccess(username, 'games', true);
    store.setCreatorServiceAccess(username, 'tts', true);

    const request = loginRequest('127.0.0.2');

    assert.equal(access.hasActiveSubscription(store.getAccount(username)), true);
    assert.equal(access.login(username, password, request, request.response).success, false);
    assert.equal(access.canUseCreatorService(username, 'games'), false);
    assert.equal(access.canUseCreatorService(username, 'tts'), false);
});

test('a legacy manual account stays authorized after its former expiry date', () => {
    const username = 'permanent-member';
    const password = 'permanent-member-password';
    store.createManualAccount(username, passwordAccount(password, {
        accessMode: 'MANUAL',
        accessExpiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        durationDays: 30
    }));
    store.setCreatorServiceAccess(username, 'games', true);
    store.setCreatorServiceAccess(username, 'tts', true);

    const request = loginRequest('127.0.0.3');
    assert.equal(access.login(username, password, request, request.response).success, true);
    request.headers.cookie = request.headers['Set-Cookie'].split(';')[0];

    const session = access.getSessionContext(request);
    assert.equal(session.authenticated, true);
    assert.equal(session.accessExpiresAt, null);
    assert.equal(session.canAccessGames, true);
    assert.equal(session.canUseTts, true);
});

test('revoking a manual grant invalidates its current session and blocks another login', () => {
    const username = 'revoked-member';
    const password = 'revoked-member-password';
    store.createManualAccount(username, passwordAccount(password, { accessMode: 'MANUAL' }));
    store.setCreatorServiceAccess(username, 'games', true);
    store.setCreatorServiceAccess(username, 'tts', true);

    const request = loginRequest('127.0.0.4');
    assert.equal(access.login(username, password, request, request.response).success, true);
    request.headers.cookie = request.headers['Set-Cookie'].split(';')[0];
    assert.equal(access.isAuthenticated(request), true);

    store.setUserRevoked(username, true);
    assert.equal(access.isAuthenticated(request), false);
    assert.equal(access.canUseCarousel(username), false);
    assert.equal(access.canUseCreatorService(username, 'tts'), false);
    assert.equal(access.hasManualGrant(username), true);
    assert.equal(access.hasManualAccess(username), false);
    assert.equal(access.getSessionContext(request).authenticated, false);
    const retry = loginRequest('127.0.0.5');
    assert.equal(access.login(username, password, retry, retry.response).success, false);
});
