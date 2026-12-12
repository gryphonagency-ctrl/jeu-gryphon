const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const arcadeEffects = fs.readFileSync(
    path.join(__dirname, '..', 'arcade-effects.js'),
    'utf8'
);

class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.className = '';
        this.isConnected = false;
        this.classList = { toggle() {} };
    }

    appendChild(child) {
        child.parentNode = this;
        child.isConnected = this.isConnected;
        this.children.push(child);
        return child;
    }

    append(...children) {
        children.forEach(child => this.appendChild(child));
    }

    replaceChildren(...children) {
        this.children = [];
        this.append(...children);
    }

    querySelector(selector) {
        const matches = element => selector.startsWith('.')
            ? String(element.className).split(/\s+/).includes(selector.slice(1))
            : false;
        const visit = element => {
            for (const child of element.children) {
                if (matches(child)) return child;
                const nested = visit(child);
                if (nested) return nested;
            }
            return null;
        };
        return visit(this);
    }

    querySelectorAll() { return []; }
    setAttribute() {}
    addEventListener() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    getAnimations() { return []; }
    animate() { return { cancel() {} }; }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.isConnected = false;
    }
}

function createArcadeEffectsContext() {
    const storage = new Map();
    const sockets = [];
    const windowEvents = [];
    class FakeWebSocket {
        constructor(url) {
            this.url = url;
            this.listeners = {};
            sockets.push(this);
        }
        addEventListener(type, callback) {
            this.listeners[type] = callback;
        }
        emit(type, event) {
            this.listeners[type]?.(event);
        }
    }
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    const documentElement = new FakeElement('html');
    head.isConnected = body.isConnected = documentElement.isConnected = true;
    const document = {
        hidden: true,
        readyState: 'complete',
        head,
        body,
        documentElement,
        addEventListener() {},
        querySelectorAll: () => [],
        createElement: tagName => new FakeElement(tagName),
        createElementNS: (namespace, tagName) => new FakeElement(tagName),
        getElementById(id) {
            const visit = element => {
                if (element.id === id) return element;
                for (const child of element.children) {
                    const found = visit(child);
                    if (found) return found;
                }
                return null;
            };
            return visit(documentElement) || visit(head) || visit(body);
        }
    };
    const context = {
        window: {
            WebSocket: FakeWebSocket,
            addEventListener() {},
            dispatchEvent: event => windowEvents.push(event),
            setInterval() {},
            innerWidth: 1280,
            innerHeight: 720
        },
        CustomEvent: class FakeCustomEvent {
            constructor(type, options = {}) {
                this.type = type;
                this.detail = options.detail;
            }
        },
        document,
        location: {
            pathname: '/arcade-treasure-overlay.html',
            search: '?style=crystal-chest',
            href: 'https://arcade.example/arcade-treasure-overlay.html?style=crystal-chest'
        },
        localStorage: {
            getItem: key => storage.get(key) || null,
            setItem: (key, value) => storage.set(key, value),
            removeItem: key => storage.delete(key)
        },
        URL,
        URLSearchParams,
        console,
        setTimeout: () => 1,
        clearTimeout() {}
    };
    vm.createContext(context);
    vm.runInContext(arcadeEffects, context);
    return { context, sockets, storage, windowEvents };
}

test('le coffre relaie les vrais cadeaux TikTok volumineux et ignore les simulations', () => {
    const { context, sockets, storage, windowEvents } = createArcadeEffectsContext();
    context.window.ArcadeEffects.setTreasureChestEnabled(true, 'createur', 'tiktok');
    const socket = new context.window.WebSocket('wss://arcade.example/live');
    const realGift = {
        type: 'gift',
        sourceTikTokUsername: 'tiktok',
        gift: {
            messageId: 'live-gift-1',
            giftName: 'Cadeau TikTok',
            repeatCount: 1,
            avatarDataUri: `data:image/png;base64,${'A'.repeat(320_000)}`
        }
    };
    const raw = JSON.stringify(realGift);
    assert.ok(raw.length > 300_000);
    socket.emit('message', { data: raw });

    const key = 'ga-arcade-treasure-gifts:createur';
    const afterRealGift = JSON.parse(storage.get(key));
    assert.equal(afterRealGift.total, 1);
    assert.equal(afterRealGift.gifts[0].name, 'Cadeau TikTok');
    const realGiftEvent = windowEvents.find(event => event.type === 'arcade:gingerbread-gift');
    assert.ok(realGiftEvent);
    assert.equal(realGiftEvent.detail.label, 'Cadeau TikTok');

    context.window.ArcadeEffects.simulateBigGift('Faux cadeau', 100);
    const afterSimulation = JSON.parse(storage.get(key));
    assert.equal(afterSimulation.total, 1);
    assert.equal(afterSimulation.gifts[0].name, 'Cadeau TikTok');
    assert.equal(windowEvents.filter(event => event.type === 'arcade:gingerbread-gift').length, 1);
    assert.equal(sockets.length, 1);
});
