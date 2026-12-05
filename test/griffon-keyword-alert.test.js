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

function createArcadeEffectsContext() {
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
            json: async () => ({ alerts: {} })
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

test('le mot griffon lance la vidéo fournie dans les jeux et sur l’overlay', () => {
    assert.match(arcadeEffects, /comment_griffon/);
    assert.match(arcadeEffects, /audioUrl:\s*alert\?\.audioUrl \|\| \(alert\?\.videoUrl \? null : DEFAULT_GRIFFON_AUDIO_URL\)/);
    assert.match(arcadeEffects, /videoUrl:\s*alert\?\.videoUrl \|\| DEFAULT_GRIFFON_VIDEO_URL/);
    assert.match(arcadeEffects, /showCommentKeyword\(data\)/);
    assert.match(mediaOverlay, /commentAlertKey[\s\S]*?griffon[\s\S]*?comment_griffon/);
    assert.match(mediaOverlay, /audioUrl:\s*alert\?\.audioUrl \|\| \(alert\?\.videoUrl \? null : DEFAULT_GRIFFON_AUDIO_URL\)/);
    assert.match(mediaOverlay, /videoUrl:\s*alert\?\.videoUrl \|\| DEFAULT_GRIFFON_VIDEO_URL/);
    assert.match(mediaSettings, /comment_griffon[\s\S]*?Mot « griffon »/);
    assert.match(server, /['"]\/videos\/griffons-demoniaques\.mp4['"],\s*\[path\.join\(__dirname,\s*['"]videos['"],\s*['"]griffons-demoniaques\.mp4['"]\),\s*['"]video\/mp4['"]\]/);
    assert.match(server, /['"]\/videos\/griffons-demoniaques\.mp3['"],\s*\[path\.join\(__dirname,\s*['"]videos['"],\s*['"]griffons-demoniaques\.mp3['"]\),\s*['"]audio\/mpeg['"]\]/);
    assert.ok(fs.existsSync(path.join(root, 'videos', 'griffons-demoniaques.mp4')));
    assert.ok(fs.existsSync(path.join(root, 'videos', 'griffons-demoniaques.mp3')));
});

test('un commentaire contenant le mot autonome griffon lance la vidéo plein écran', async () => {
    const { context, videos, audios } = createArcadeEffectsContext();
    const socket = new context.window.WebSocket('wss://arcade.example/live');
    socket.emit('message', { data: JSON.stringify({
        type: 'comment',
        sourceTikTokUsername: 'cityhunter698',
        commentData: { messageId: 'griffon-test-1', comment: 'Vive le GRIFFON !' }
    }) });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(videos.length, 1);
    assert.equal(audios.length, 1);
    assert.equal(videos[0].src, '/videos/griffons-demoniaques.mp4');
    assert.equal(audios[0].src, '/videos/griffons-demoniaques.mp3');
    assert.equal(audios[0].volume, 1);
    assert.equal(videos[0].muted, false);
    assert.equal(videos[0].muted, false);
    assert.equal(videos[0].style.objectFit, 'contain');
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
