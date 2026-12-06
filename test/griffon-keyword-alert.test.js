const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const arcadeEffects = fs.readFileSync(path.join(root, 'arcade-effects.js'), 'utf8');
const mediaOverlay = fs.readFileSync(path.join(root, 'media-overlay.html'), 'utf8');
const mediaSettings = fs.readFileSync(path.join(root, 'medias.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');

function createArcadeEffectsContext(alerts = {}) {
    const videos = [];
    const audios = [];
    class FakeWebSocket {
        constructor(url) {
            this.url = url;
            this.listeners = {};
        }
        addEventListener(type, callback) {
            this.listeners[type] = callback;
        }
        emit(type, event) {
            this.listeners[type]?.(event);
        }
    }
    const context = {
        window: {
            CSS: { supports: () => true },
            WebSocket: FakeWebSocket,
            addEventListener() {},
            setInterval() {}
        },
        document: {
            hidden: true,
            readyState: 'complete',
            addEventListener() {},
            querySelectorAll: () => [],
            createElement: tag => {
                assert.equal(tag, 'video');
                const video = {
                    style: {},
                    addEventListener() {},
                    setAttribute() {},
                    pause() {},
                    play: () => Promise.resolve(),
                    removeAttribute() {},
                    load() {}
                };
                videos.push(video);
                return video;
            },
            documentElement: {
                appendChild(element) {
                    element.isConnected = true;
                }
            }
        },
        location: { pathname: '/gryphon-box.html' },
        fetch: async () => ({
            ok: true,
            json: async () => ({ alerts })
        }),
        Audio: class Audio {
            constructor(src) {
                this.src = src;
                audios.push(this);
            }
            play() { return Promise.resolve(); }
            pause() {}
        },
        setTimeout: () => 1,
        clearTimeout() {},
        console
    };
    vm.createContext(context);
    vm.runInContext(arcadeEffects, context);
    return { context, videos, audios };
}

function createMediaOverlayPicker(configuredAlerts) {
    const commentStart = mediaOverlay.indexOf('function commentAlertKey(comment) {');
    const pickerStart = mediaOverlay.indexOf('function pickAlert(event, allowMultipliers) {', commentStart);
    const pickerEnd = mediaOverlay.indexOf("\nalertVideoUnlockEl.addEventListener('click'", pickerStart);
    assert.ok(commentStart >= 0 && pickerStart > commentStart && pickerEnd > pickerStart);
    const context = vm.createContext({
        alerts: configuredAlerts,
        slug: text => String(text || '').trim().toLowerCase().replace(/[^a-z0-9_ -]/g, '').replace(/ +/g, '_')
    });
    vm.runInContext([
        mediaOverlay.slice(commentStart, pickerStart),
        mediaOverlay.slice(pickerStart, pickerEnd),
        'this.pickAlert = pickAlert;'
    ].join('\n'), context);
    return context.pickAlert;
}

test('réinitialiser le mot griffon ne réactive aucun média par défaut', async () => {
    assert.match(arcadeEffects, /return alerts\?\.\[event\] \|\| null;/);
    assert.doesNotMatch(arcadeEffects, /DEFAULT_GRIFFON_(?:VIDEO|AUDIO)_URL/);
    assert.doesNotMatch(mediaOverlay, /DEFAULT_GRIFFON_(?:VIDEO|AUDIO)_URL/);
    assert.match(mediaSettings, /Après réinitialisation, aucun média ne se relance par défaut/);
    assert.match(server, /arcade-effects\.js\?v=griffon-custom-media/);
    assert.equal(createMediaOverlayPicker({})({
        type: 'comment',
        commentData: { comment: 'griffon' }
    }, false), null);

    const { context, videos, audios } = createArcadeEffectsContext();
    const socket = new context.window.WebSocket('wss://arcade.example/live');
    socket.emit('message', { data: JSON.stringify({
        type: 'comment',
        sourceTikTokUsername: 'cityhunter698',
        commentData: { messageId: 'griffon-reset-1', comment: 'Vive le griffon !' }
    }) });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(videos.length, 0);
    assert.equal(audios.length, 0);
});

test('le mot griffon lance uniquement le média choisi par l’utilisateur', async () => {
    const chosenVideo = '/media-files/cityhunter698/video.mp4';
    const chosenAudio = '/media-files/cityhunter698/audio.mp3';
    const alerts = {
        comment_griffon: {
            videoUrl: chosenVideo,
            audioUrl: chosenAudio,
            videoFit: 'cover',
            videoWidth: 80
        }
    };
    assert.match(arcadeEffects, /comment_griffon/);
    assert.match(arcadeEffects, /showCommentKeyword\(data\)/);
    assert.match(mediaOverlay, /commentAlertKey[\s\S]*?griffon[\s\S]*?comment_griffon/);
    assert.match(mediaSettings, /comment_griffon[\s\S]*?Mot « griffon »/);
    assert.equal(createMediaOverlayPicker(alerts)({
        type: 'comment',
        commentData: { comment: 'griffon' }
    }, false).videoUrl, chosenVideo);

    const { context, videos, audios } = createArcadeEffectsContext(alerts);
    const socket = new context.window.WebSocket('wss://arcade.example/live');
    socket.emit('message', { data: JSON.stringify({
        type: 'comment',
        sourceTikTokUsername: 'cityhunter698',
        commentData: { messageId: 'griffon-test-1', comment: 'Vive le GRIFFON !' }
    }) });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(videos.length, 1);
    assert.equal(audios.length, 1);
    assert.equal(videos[0].src, chosenVideo);
    assert.equal(audios[0].src, chosenAudio);
    assert.equal(audios[0].volume, 1);
    assert.equal(videos[0].muted, false);
    assert.equal(videos[0].muted, false);
    assert.equal(videos[0].style.objectFit, 'cover');
});

test('un commentaire où griffon fait partie d’un autre mot ne déclenche pas la vidéo', async () => {
    const { context, videos, audios } = createArcadeEffectsContext();
    const socket = new context.window.WebSocket('wss://arcade.example/live');
    socket.emit('message', { data: JSON.stringify({
        type: 'comment',
        sourceTikTokUsername: 'cityhunter698',
        commentData: { messageId: 'griffon-test-2', comment: 'griffons' }
    }) });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(videos.length, 0);
    assert.equal(audios.length, 0);
});
