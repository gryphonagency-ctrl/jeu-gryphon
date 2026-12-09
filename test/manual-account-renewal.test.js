const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'griffon-manual-account-'));
process.env.GAME_DATA_FILE = path.join(dataDirectory, 'accounts.json');
process.env.GAME_USERS_JSON = '{}';
const store = require('../account-store');
const access = require('../access-control');

after(() => {
    fs.rmSync(dataDirectory, { recursive: true, force: true });
});

test('renewing an expired manual account preserves its password and overlay data', () => {
    const username = 'city';
    const password = 'existing-password';
    const salt = 'existing-salt';
    const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
    const now = new Date();
    const oldExpiry = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    store.createManualAccount(username, {
        salt,
        passwordHash,
        status: 'ACTIVE',
        accessMode: 'MANUAL',
        accessExpiresAt: oldExpiry.toISOString(),
        durationDays: 30
    });
    store.setCreatorTiktokUsername(username, 'city_live');
    store.setCreatorGameAccess(username, ['/pendu.html']);
    store.setCreatorServiceAccess(username, 'games', false);
    store.setCreatorServiceAccess(username, 'tts', false);
    store.saveAccountLiveTts(username, {
        username: 'city_live',
        tokenHash: 'a'.repeat(64)
    });
    store.setAccountTtsLinkRevoked(username, true);

    const request = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    const response = { setHeader() {} };
    assert.equal(access.login(username, password, request, response).success, false);

    store.setUserRevoked(username, true);
    const renewed = store.grantManualAccess(username, 365, now);

    assert.deepEqual(renewed, {
        durationDays: 365,
        accessExpiresAt: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString()
    });
    assert.equal(store.getAccount(username).passwordHash, passwordHash);
    assert.equal(store.getAccount(username).salt, salt);
    assert.equal(store.getCreatorSettings(username).tiktokUsername, 'city_live');
    assert.deepEqual(store.getCreatorGameAccess(username), ['/pendu.html']);
    assert.deepEqual(store.getAccountLiveTts(username), {
        username: 'city_live',
        tokenHash: 'a'.repeat(64)
    });
    assert.equal(store.isUserRevoked(username), false);
    assert.equal(store.isAccountTtsLinkRevoked(username), false);
    assert.equal(access.login(username, password, request, response).success, true);
});

test('renewing an active manual account adds time after its existing expiry', () => {
    const username = 'active-member';
    const now = new Date();
    const existingExpiry = new Date(now.getTime() + 22 * 24 * 60 * 60 * 1000);

    store.createManualAccount(username, {
        salt: 'salt',
        passwordHash: 'hash',
        accessMode: 'MANUAL',
        accessExpiresAt: existingExpiry.toISOString(),
        durationDays: 30
    });

    const renewed = store.grantManualAccess(username, 30, now);

    assert.equal(
        renewed.accessExpiresAt,
        new Date(existingExpiry.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()
    );
});

test('authenticated session exposes the access expiry for the in-game warning', () => {
    const username = 'warning-member';
    const password = 'warning-member-password';
    const salt = 'warning-member-salt';
    const accessExpiresAt = new Date(Date.now() + 20 * 60 * 60 * 1000);
    const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
    store.createManualAccount(username, {
        salt,
        passwordHash,
        accessMode: 'MANUAL',
        accessExpiresAt: accessExpiresAt.toISOString()
    });

    const headers = {};
    const request = { headers: {}, socket: { remoteAddress: '127.0.0.4' } };
    const response = { setHeader(name, value) { headers[name] = value; } };

    assert.equal(access.login(username, password, request, response).success, true);
    request.headers.cookie = headers['Set-Cookie'].split(';')[0];
    assert.equal(access.getSessionContext(request).accessExpiresAt, accessExpiresAt.toISOString());
});

test('authenticated subscription session exposes the paid period end', () => {
    const username = 'subscription-warning-member';
    const password = 'subscription-warning-password';
    const salt = 'subscription-warning-salt';
    const lastPaymentAt = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000);
    const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
    store.saveAccount(username, {
        salt,
        passwordHash,
        status: 'ACTIVE',
        subscriptionId: 'warning-subscription',
        plan: 'mensuel',
        lastPaymentAt: lastPaymentAt.toISOString()
    });

    const headers = {};
    const request = { headers: {}, socket: { remoteAddress: '127.0.0.5' } };
    const response = { setHeader(name, value) { headers[name] = value; } };

    assert.equal(access.login(username, password, request, response).success, true);
    request.headers.cookie = headers['Set-Cookie'].split(';')[0];
    const session = access.getSessionContext(request);
    assert.equal(session.hasSubscription, true);
    assert.equal(
        session.accessExpiresAt,
        new Date(lastPaymentAt.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()
    );
});

test('an expired subscription can be restored manually without changing its credentials or overlays', () => {
    const username = 'paid-member';
    const password = 'subscriber-password';
    const salt = 'subscriber-salt';
    const expiredPaymentDate = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    const account = {
        salt,
        passwordHash: crypto.scryptSync(password, salt, 64).toString('hex'),
        status: 'ACTIVE',
        subscriptionId: 'subscription-id',
        plan: 'mensuel',
        lastPaymentAt: expiredPaymentDate,
        createdAt: expiredPaymentDate
    };
    const request = { headers: {}, socket: { remoteAddress: '127.0.0.2' } };
    const response = { setHeader() {} };

    store.saveAccount(username, account);
    assert.equal(access.login(username, password, request, response).success, false);

    store.saveAccountLiveTts(username, { username: 'paid_live', tokenHash: 'b'.repeat(64) });
    const renewed = store.grantManualAccess(username, 30);
    store.setCreatorServiceAccess(username, 'games', true);
    store.setCreatorServiceAccess(username, 'tts', true);

    assert.ok(renewed.accessExpiresAt);
    assert.equal(store.getAccount(username).passwordHash, account.passwordHash);
    assert.equal(store.getAccountLiveTts(username).tokenHash, 'b'.repeat(64));
    assert.equal(access.login(username, password, request, response).success, true);
    assert.equal(access.canUseCreatorService(username, 'games'), true);
    assert.equal(access.canUseCreatorService(username, 'tts'), true);
});

test('an active subscription keeps a manually restored account enabled after its manual expiry', () => {
    const username = 'renewed-paid-member';
    const password = 'renewed-subscriber-password';
    const salt = 'renewed-subscriber-salt';
    const now = new Date();
    const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
    store.saveAccount(username, {
        salt,
        passwordHash,
        status: 'ACTIVE',
        subscriptionId: 'renewed-subscription-id',
        plan: 'mensuel',
        lastPaymentAt: now.toISOString(),
        accessMode: 'MANUAL',
        accessExpiresAt: new Date(now.getTime() - 1000).toISOString()
    });
    store.setCreatorServiceAccess(username, 'games', true);
    store.setCreatorServiceAccess(username, 'tts', true);

    const request = { headers: {}, socket: { remoteAddress: '127.0.0.3' } };
    const response = { setHeader() {} };

    assert.equal(access.login(username, password, request, response).success, true);
    assert.equal(access.canUseCreatorService(username, 'games'), true);
    assert.equal(access.canUseCreatorService(username, 'tts'), true);
});
