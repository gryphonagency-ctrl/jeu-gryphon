const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const homepage = fs.readFileSync(path.join(__dirname, '..', 'accueil.html'), 'utf8');
const overlayPage = homepage.match(/<section id="creator-overlays"[\s\S]*?<\/section>\s*<section id="jeux"/)?.[0] || '';
const expectedStyles = [
    'canape', 'diamond', 'future', 'gingerbread', 'gryphon',
    'haunted', 'jungle', 'sleigh', 'spaceship'
];

test('overlay gallery shows every available appearance as an animated preview card', () => {
    const cards = [...overlayPage.matchAll(/<article class="creator-treasure-choice(?: is-selected)?">([\s\S]*?)<\/article>/g)];
    const styles = cards.map(([, card]) => card.match(/data-treasure-style="([^"]+)"/)?.[1]);

    assert.equal(cards.length, 9);
    assert.deepEqual(styles.sort(), expectedStyles);
    for (const [, card] of cards) {
        assert.match(card, /class="creator-treasure-preview"><iframe[^>]+treasurePreview=1/);
        assert.match(card, /class="button button-secondary creator-treasure-choice-select"[^>]+aria-pressed=/);
        assert.match(card, /class="creator-treasure-choice-description"/);
        assert.doesNotMatch(card, /type="url"/);
    }
});

test('overlay links stay out of the gallery until the settings are opened and generated', () => {
    const settings = overlayPage.match(/<details id="creator-treasure-settings" class="creator-treasure-settings">([\s\S]*?)<\/details>/)?.[0] || '';
    const linkPanels = [...settings.matchAll(/<div class="creator-url-panel" data-treasure-link-style="([^"]+)" hidden>/g)];

    assert.ok(settings);
    assert.doesNotMatch(settings, /<details[^>]+open/);
    assert.equal(linkPanels.length, 9);
    assert.deepEqual(linkPanels.map(([, style]) => style).sort(), expectedStyles);
});
