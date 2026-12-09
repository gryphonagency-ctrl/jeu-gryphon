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
    const wheelListeners = new Map();
    const stageClasses = new Set();
    let capturedPointerId = null;
    let context;
    for (const id of [
        'wheelPositionXInput',
        'wheelPositionYInput',
        'wheelSizeInput',
        'wheelPositionXLabel',
        'wheelPositionYLabel',
        'wheelSizeLabel',
        'wheelEditorXInput',
        'wheelEditorYInput',
        'wheelEditorSizeInput',
        'wheelEditorXLabel',
        'wheelEditorYLabel',
        'wheelEditorSizeLabel'
    ]) {
        elements.set(id, { value: '', textContent: '' });
    }

    const wheel = {
        addEventListener(name, callback) {
            wheelListeners.set(name, callback);
        },
        setPointerCapture(pointerId) {
            capturedPointerId = pointerId;
        }
    };
    const stage = {
        parentElement: null,
        querySelector: () => wheel,
        getBoundingClientRect() {
            const size = Math.min(context.wheelLayout.size, window.innerWidth * 0.9, window.innerHeight * 0.75);
            return {
                left: Number.parseFloat(stageStyles['--wheel-left']) - size / 2,
                top: Number.parseFloat(stageStyles['--wheel-top']) - size / 2,
                width: size,
                height: size
            };
        },
        classList: {
            add(name) {
                stageClasses.add(name);
            },
            remove(name) {
                stageClasses.delete(name);
            },
            toggle(name, enabled) {
                if (enabled) stageClasses.add(name);
                else stageClasses.delete(name);
            }
        },
        style: {
            setProperty(name, value) {
                stageStyles[name] = value;
            }
        }
    };
    elements.set('wheelStage', stage);
    elements.set('wheelStagePlaceholder', {
        getBoundingClientRect: () => ({ left: 340, top: 140, width: 320, height: 320 })
    });
    elements.set('wheelLayoutEditor', { hidden: true });
    const gameRoot = {
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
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
    context = {
        document: { getElementById: id => elements.get(id) || null },
        window,
        wheelLayout: { x: 50, y: 50, size: 320 },
        wheelLayoutDefaults: { x: 50, y: 50, size: 320 },
        wheelLayoutHasSavedSettings: false,
        wheelLayoutEditorOpen: false,
        wheelDragState: null,
        gameState: { isSpinning: false },
        saveGameState() {
            saves++;
        }
    };
    vm.runInNewContext(inlineScript.slice(layoutStart, layoutEnd), context);
    return {
        context,
        elements,
        gameRoot,
        stage,
        stageStyles,
        stageClasses,
        wheelListeners,
        getCapturedPointerId: () => capturedPointerId,
        getSaves: () => saves
    };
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

test('wheel setup preserves its original layout space and derives the default position from it', () => {
    const harness = createLayoutHarness();

    harness.context.initWheelLayout();

    assert.equal(harness.stage.parentElement, harness.gameRoot);
    assert.deepEqual({ ...harness.context.wheelLayout }, { x: 50, y: 50, size: 320 });
    assert.equal(harness.stageStyles['--wheel-left'], '500px');
    assert.equal(harness.stageStyles['--wheel-top'], '300px');
});

test('wheel can be dragged in placement mode and saves its new position', () => {
    const harness = createLayoutHarness();
    const preventDefault = () => {};
    harness.context.initWheelLayout();
    harness.context.toggleWheelLayoutEditor();

    harness.wheelListeners.get('pointerdown')({
        button: 0,
        pointerId: 7,
        clientX: 500,
        clientY: 300,
        preventDefault
    });
    harness.wheelListeners.get('pointermove')({
        pointerId: 7,
        clientX: 600,
        clientY: 330,
        preventDefault
    });

    assert.equal(harness.getCapturedPointerId(), 7);
    assert.equal(harness.context.wheelLayout.x, 65);
    assert.equal(harness.context.wheelLayout.y, 61);
    assert.equal(harness.elements.get('wheelEditorXLabel').textContent, '65 %');
    assert.ok(harness.stageClasses.has('is-dragging'));

    harness.wheelListeners.get('pointerup')({ pointerId: 7 });

    assert.equal(harness.getSaves(), 1);
    assert.equal(harness.context.wheelDragState, null);
    assert.equal(harness.stageClasses.has('is-dragging'), false);
});
