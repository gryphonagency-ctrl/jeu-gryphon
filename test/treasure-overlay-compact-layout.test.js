const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(
    path.join(__dirname, '..', 'maison-en-pain-epices-overlay.txt'),
    'utf8'
);
const overlayPage = fs.readFileSync(
    path.join(__dirname, '..', 'arcade-treasure-overlay.html'),
    'utf8'
);
const scaleExpression = source.match(
    /const fit=\(\)=>S\.style\.transform=`translateX\(-50%\) scale\(\$\{(.*?)\}\)`;/
)?.[1];
assert.ok(scaleExpression, 'responsive house stage scale is present');

const getScale = new Function('innerWidth', 'innerHeight', `return ${scaleExpression};`);

test('the copied link stays compact while game pages can show the full house', () => {
    for (const [width, height] of [[1920, 1080], [1080, 1920], [360, 640]]) {
        const scale = getScale(width, height);
        assert.equal(scale, Math.min(width / 480, height / 660));
        assert.ok(scale * 480 <= width);
        assert.ok(scale * 660 <= height);
    }
    assert.match(source, /#stage\{position:absolute;left:50%;top:0;/);
    assert.match(overlayPage, /transform: scale\(\.16\); transform-origin: top center/);
    assert.match(overlayPage, /houseFrame\.style\.transform = 'none'/);
});
