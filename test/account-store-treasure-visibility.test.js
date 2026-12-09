const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'account-store.js'), 'utf8');
const start = source.indexOf('function setCreatorArcadeTreasureChestEnabled(username, enabled)');
const end = source.indexOf('\nfunction setCreatorTreasureLayoutEditing', start);
assert(start >= 0 && end > start, 'treasure visibility store methods are present');

function createTreasureSettingsStore() {
    const store = { creatorSettings: {} };
    const context = {
        updateStore: mutator => mutator(store)
    };
    vm.runInNewContext(
        `${source.slice(start, end)}; globalThis.treasureSettingsStore = {
            setCreatorArcadeTreasureChestEnabled,
            setCreatorArcadeTreasureOverlayVisible,
            setCreatorArcadeTreasureOverlayScale
        };`,
        context
    );
    return { store, ...context.treasureSettingsStore };
}

test('legacy treasure toggle migrates to display visibility without losing settings', () => {
    const { store, setCreatorArcadeTreasureChestEnabled } = createTreasureSettingsStore();

    setCreatorArcadeTreasureChestEnabled('ALICE', false);

    assert.equal(store.creatorSettings.alice.arcadeTreasureChestEnabled, false);
    assert.equal(store.creatorSettings.alice.arcadeTreasureOverlayVisible, false);
});

test('treasure visibility can be changed independently and rejects non-booleans', () => {
    const { store, setCreatorArcadeTreasureOverlayVisible } = createTreasureSettingsStore();

    setCreatorArcadeTreasureOverlayVisible('alice', false);

    assert.equal(store.creatorSettings.alice.arcadeTreasureOverlayVisible, false);
    assert.throws(() => setCreatorArcadeTreasureOverlayVisible('alice', 'false'), /must be a boolean/i);
});

test('game overlay scale accepts 1 percent and rejects values outside the slider range', () => {
    const { store, setCreatorArcadeTreasureOverlayScale } = createTreasureSettingsStore();

    setCreatorArcadeTreasureOverlayScale('alice', 1);

    assert.equal(store.creatorSettings.alice.arcadeTreasureOverlayScale, 1);
    assert.throws(() => setCreatorArcadeTreasureOverlayScale('alice', 0), /integer from 1 to 100/i);
    assert.throws(() => setCreatorArcadeTreasureOverlayScale('alice', 101), /integer from 1 to 100/i);
});
