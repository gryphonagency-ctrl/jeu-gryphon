const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const gameHtml = fs.readFileSync(path.join(__dirname, '..', 'gryphon-box.html'), 'utf8');
const inlineScriptStart = gameHtml.indexOf('<script>', gameHtml.indexOf('</head>'));
const inlineScriptEnd = gameHtml.indexOf('</script>', inlineScriptStart);
const inlineScript = gameHtml.slice(inlineScriptStart + '<script>'.length, inlineScriptEnd);
const layoutStart = inlineScript.indexOf('function syncWheelLayoutControls()');
const layoutEnd = inlineScript.indexOf('function renderGiftQueue()', layoutStart);
assert.ok(inlineScriptStart >= 0 && inlineScriptEnd > inlineScriptStart);
assert.ok(layoutStart >= 0 && layoutEnd > layoutStart);

function createLayoutHarness() {
    const elements = new Map();
    const stageStyles = {};
    for (const id of [
        'wheelPositionXInput',
        'wheelPositionYInput',
        'wheelSizeInput',
        'wheelPositionXLabel',
        'wheelPositionYLabel',
        'wheelSizeLabel'
    ]) {
        elements.set(id, { value: '', textContent: '' });
    }

    const stage = {
        parentElement: null,
        style: {
            setProperty(name, value) {
                stageStyles[name] = value;
            }
        }
    };
    elements.set('wheelStage', stage);
    const gameRoot = {
        append(element) {
            element.parentElement = this;
        }
    };
    elements.set('gameRoot', gameRoot);

    let saves = 0;
    const window = {
        innerWidth: 1000,
        innerHeight: 600,
        addEventListener() {}
    };
    const context = {
        document: { getElementById: id => elements.get(id) || null },
        window,
        wheelLayout: { x: 50, y: 50, size: 320 },
        saveGameState() {
            saves++;
        }
    };
    vm.runInNewContext(inlineScript.slice(layoutStart, layoutEnd), context);
    return { context, elements, gameRoot, stage, stageStyles, getSaves: () => saves };
}

test('wheel position and size controls keep the wheel inside the viewport', () => {
    const harness = createLayoutHarness();

    harness.context.updateWheelLayout('x', '100');
    harness.context.updateWheelLayout('y', '0');
    harness.context.updateWheelLayout('size', '800');

    assert.equal(harness.stageStyles['--wheel-size'], '800px');
    assert.equal(harness.stageStyles['--wheel-left'], '775px');
    assert.equal(harness.stageStyles['--wheel-top'], '225px');
    assert.equal(harness.elements.get('wheelPositionXLabel').textContent, '100 %');
    assert.equal(harness.elements.get('wheelSizeLabel').textContent, '800 px');
    assert.equal(harness.getSaves(), 3);
});

test('wheel layout rejects invalid sizes and can be reset to the default', () => {
    const harness = createLayoutHarness();

    harness.context.updateWheelLayout('size', '801');
    assert.equal(harness.context.wheelLayout.size, 320);
    assert.equal(harness.getSaves(), 0);

    harness.context.updateWheelLayout('x', '150');
    assert.equal(harness.context.wheelLayout.x, 100);
    harness.context.resetWheelLayout();

    assert.deepEqual({ ...harness.context.wheelLayout }, { x: 50, y: 50, size: 320 });
    assert.equal(harness.stageStyles['--wheel-left'], '500px');
    assert.equal(harness.stageStyles['--wheel-top'], '300px');
});
