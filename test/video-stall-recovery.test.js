const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

const mediaOverlay = fs.readFileSync(path.join(root, 'media-overlay.html'), 'utf8');

function createPlayer() {
    const start = mediaOverlay.indexOf('function playAlert(alert) {');
    const end = mediaOverlay.indexOf('\nasync function drain()', start);
    assert.ok(start >= 0 && end > start, 'playAlert function is present');

    let timerId = 0;
    const timers = new Map();
    const video = {
        style: {},
        listeners: new Map(),
        src: '',
        currentTime: 0,
        duration: 40,
        readyState: 0,
        paused: true,
        playCalls: 0,
        play() {
            this.playCalls++;
            this.paused = false;
            this.onplaying?.();
            return Promise.resolve();
        },
        pause() { this.paused = true; },
        load() {
            this.currentTime = 0;
            this.readyState = this.src ? 1 : 0;
        },
        removeAttribute(name) {
            if (name === 'src') this.src = '';
        },
        addEventListener(name, callback, options) {
            this.listeners.set(name, { callback, once: options?.once });
        },
        removeEventListener(name) { this.listeners.delete(name); },
        dispatch(name) {
            this[`on${name}`]?.();
            const listener = this.listeners.get(name);
            if (!listener) return;
            if (listener.once) this.listeners.delete(name);
            listener.callback();
        }
    };
    const context = {
        video,
        image: { style: {}, removeAttribute() {} },
        alertVideoForUnlock: null,
        alertVideoUnlockEl: { hidden: true },
        window: { CSS: { supports: () => false } },
        setStatus() {},
        console: { warn() {} },
        setTimeout(callback, delay) {
            const id = ++timerId;
            timers.set(id, { callback, delay });
            return id;
        },
        clearTimeout(id) { timers.delete(id); }
    };
    const source = `${mediaOverlay.slice(start, end)}; playAlert`;
    const playAlert = vm.runInNewContext(source, context);

    return {
        video,
        playAlert,
        runTimer(delay) {
            const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay);
            assert.ok(entry, `timer with delay ${delay} exists`);
            timers.delete(entry[0]);
            entry[1].callback();
        }
    };
}

test('reprend une vidéo bloquée à sa position courante', () => {
    const player = createPlayer();
    const videoUrl = '/media-files/creator/video.mp4';
    player.playAlert({ videoUrl });
    player.video.currentTime = 12;
    player.video.readyState = 2;

    player.video.dispatch('stalled');
    player.runTimer(6000);
    assert.equal(player.video.src, videoUrl);

    player.video.readyState = 2;
    player.video.dispatch('loadedmetadata');
    assert.equal(player.video.currentTime, 12);
    assert.equal(player.video.playCalls, 2);
});

test('borne les reprises même si la lecture repart brièvement entre deux gels', async () => {
    const player = createPlayer();
    let resolved = false;
    const playback = player.playAlert({ videoUrl: '/media-files/creator/video.mp4' })
        .then(() => { resolved = true; });

    for (const position of [4, 9]) {
        player.video.currentTime = position;
        player.video.readyState = 2;
        player.video.dispatch('waiting');
        player.runTimer(6000);
        player.video.readyState = 2;
        player.video.dispatch('loadedmetadata');
        assert.equal(player.video.currentTime, position);
    }

    player.video.currentTime = 15;
    player.video.readyState = 2;
    player.video.dispatch('stalled');
    player.runTimer(6000);
    await playback;

    assert.equal(resolved, true);
    assert.equal(player.video.playCalls, 3);
    assert.equal(player.video.style.display, 'none');
    assert.equal(player.video.src, '');
});

test('conserve le routage TikTok Studio et la déduplication des alertes', () => {
    const arcadeEffects = fs.readFileSync(path.join(root, 'arcade-effects.js'), 'utf8');
    const game = fs.readFileSync(path.join(root, 'coin-pusher-tiktok.html'), 'utf8');
    const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');

    assert.match(mediaOverlay, /video\.onwaiting = video\.onstalled = recoverStalledVideo/);
    assert.match(mediaOverlay, /firstLiveEvent\('gift-alert', data\.gift \|\| \{\}\)/);
    assert.match(arcadeEffects, /if \(!alert \|\| alert\.videoUrl \|\| \(!alert\.audioUrl && !alert\.imageUrl\)\) return;/);
    assert.match(server, /gameMessage\.suppressInGameHeartOfDayVideo = true/);
    assert.match(game, /!data\.suppressInGameHeartOfDayVideo && !alreadyHandled/);
    assert.match(game, /handledHeartOfDayGiftIds\.has\(messageId\)/);
});
