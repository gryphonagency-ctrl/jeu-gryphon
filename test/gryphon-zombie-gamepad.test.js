const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const gameHtml = fs.readFileSync(path.join(__dirname, '..', 'gryphon-zombie.html'), 'utf8');
const inputStart = gameHtml.indexOf('var SP=[');
const inputEnd = gameHtml.indexOf('var AP=1.8', inputStart);
assert(inputStart >= 0 && inputEnd > inputStart, 'the input manager is present');

function createHarness() {
    const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
    const gamepad = {
        connected: true,
        mapping: 'standard',
        axes: [0, 0, 0, 0],
        buttons
    };
    const engine = {
        params: {},
        game: { state: 'playing', focus: null },
        device: { touch: false },
        weapon: {
            def: {},
            reloading: false,
            throwable: 'frag',
            throwables: { decoy: 1 }
        }
    };
    const context = {
        MP() {
            return {
                active: false,
                onTarget: false,
                machine: { toggled: () => false, clearToggle() {} },
                frame: () => ({
                    pressed: new Set(),
                    held: new Set(),
                    moveX: 0,
                    moveY: 0,
                    lookDx: 0,
                    lookDy: 0
                }),
                cancelAll() {},
                attach() {}
            };
        },
        A1: () => 'auto',
        yP: (mode, held, pressed) => held || pressed,
        document: {
            pointerLockElement: null,
            body: {},
            addEventListener() {},
            getElementById() { return null; },
            querySelector() { return null; }
        },
        window: { addEventListener() {} },
        navigator: { getGamepads: () => [gamepad] }
    };

    vm.runInNewContext(gameHtml.slice(inputStart, inputEnd), context);
    return {
        engine,
        gamepad,
        input: context.kP(engine),
        buttons
    };
}

test('standard gamepad sticks and BO2-style buttons drive gameplay inputs', () => {
    const { gamepad, input, buttons } = createHarness();
    gamepad.axes = [0, -1, 0.5, -0.5];
    buttons[0].pressed = true;
    buttons[1].pressed = true;
    buttons[6].value = 0.8;
    buttons[7].pressed = true;
    buttons[10].pressed = true;
    buttons[11].pressed = true;
    buttons[13].pressed = true;

    input.update(1 / 60);

    assert.equal(input.move.y, 1);
    assert.ok(input.look.dx > 0);
    assert.ok(input.look.dy < 0);
    assert.equal(input.pressed('jump'), true);
    assert.equal(input.crouch, true);
    assert.equal(input.ads, true);
    assert.equal(input.fire, true);
    assert.equal(input.sprint, true);
    assert.equal(input.melee, true);
    assert.equal(input.pressed('cycle'), true);

    input.update(1 / 60);
    assert.equal(input.pressed('jump'), false, 'button presses are edge-triggered');
});

test('Square selects interaction when focused and reload otherwise', () => {
    const { engine, input, buttons } = createHarness();
    buttons[2].pressed = true;
    input.update(1 / 60);

    assert.equal(input.pressed('reload'), true);
    assert.equal(input.pressed('interact'), false);

    engine.game.focus = { id: 'door' };
    input.update(1 / 60);

    assert.equal(input.pressed('interact'), true);
    assert.equal(input.pressed('reload'), false);
});

test('L1 throws a decoy when available and restores the selected grenade on release', () => {
    const { engine, input, buttons } = createHarness();
    buttons[4].pressed = true;
    input.update(1 / 60);

    assert.equal(input.pressed('throw'), true);
    assert.equal(engine.weapon.throwable, 'decoy');

    buttons[4].pressed = false;
    input.update(1 / 60);

    assert.equal(engine.weapon.throwable, 'frag');
});

test('L1 does not throw another grenade when no decoy is available', () => {
    const { engine, input, buttons } = createHarness();
    engine.weapon.throwables.decoy = 0;
    buttons[4].pressed = true;

    input.update(1 / 60);

    assert.equal(input.pressed('throw'), false);
    assert.equal(engine.weapon.throwable, 'frag');
});
