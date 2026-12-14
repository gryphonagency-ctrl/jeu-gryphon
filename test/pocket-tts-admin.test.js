const assert = require('node:assert/strict');
const test = require('node:test');
const access = require('../access-control');

test('Pocket TTS local is restricted to the primary administrator', () => {
    assert.equal(access.isPrimaryAdminUser('gryphon.agency'), true);
    assert.equal(access.isPrimaryAdminUser('GRYPHON.AGENCY'), true);
    assert.equal(access.isPrimaryAdminUser('mrbobo'), false);
    assert.equal(access.isPrimaryAdminUser('creator'), false);
    assert.equal(access.isPrimaryAdminUser(null), false);
});
