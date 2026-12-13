const assert = require('node:assert/strict');
const test = require('node:test');

process.env.GAME_USERS_JSON = JSON.stringify({
    'gryphon.agency': 'test-primary-admin-password',
    mrbobo: 'test-secondary-admin-password'
});

const access = require('../access-control');

function createRequest(username, password) {
    const req = { headers: {}, socket: { encrypted: false } };
    const responseHeaders = new Map();
    const result = access.login(username, password, req, {
        setHeader(name, value) {
            responseHeaders.set(name, value);
        }
    });
    assert.equal(result.success, true);
    req.headers.cookie = responseHeaders.get('Set-Cookie');
    return req;
}

test('DeepFaceLive access is limited to the primary administrator account', () => {
    const primaryAdmin = createRequest('gryphon.agency', 'test-primary-admin-password');
    const secondaryAdmin = createRequest('mrbobo', 'test-secondary-admin-password');

    assert.equal(access.isAdmin(primaryAdmin), true);
    assert.equal(access.isPrimaryAdmin(primaryAdmin), true);
    assert.equal(access.isPrimaryAdminUser('gryphon.agency'), true);
    assert.equal(access.isAdmin(secondaryAdmin), true);
    assert.equal(access.isPrimaryAdmin(secondaryAdmin), false);
    assert.equal(access.isPrimaryAdmin({ headers: {} }), false);
});
