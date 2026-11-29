const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const game = fs.readFileSync(path.join(root, 'top-3-coin-pusher.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
const inlineScripts = Array.from(game.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
    .filter(script => script.trim());

function createGameContext({ elements = {}, windowProperties = {}, awards = [] } = {}) {
    const listeners = {};
    const timers = [];
    const context = {
        window: {
            addEventListener: (name, listener) => { listeners[name] = listener; },
            ...windowProperties
        },
        document: {
            readyState: 'loading',
            getElementById: id => elements[id] || null,
            addEventListener: (name, listener) => { listeners[`document:${name}`] = listener; }
        },
        location: {
            protocol: 'https:',
            host: 'arcade.example',
            href: 'https://arcade.example/top-3-coin-pusher.html'
        },
        WebSocket: { OPEN: 1, CONNECTING: 0, CLOSED: 3 },
        URL,
        console,
        setTimeout: callback => {
            timers.push(callback);
            return timers.length;
        },
        clearTimeout() {},
        setInterval: () => 1,
        clearInterval() {},
        requestAnimationFrame() {},
        Image: class {}
    };
    context.window = {
        addEventListener: (name, listener) => { listeners[name] = listener; },
        ...windowProperties
    };
    context.document = {
        readyState: 'loading',
        getElementById: id => elements[id] || null,
        addEventListener: (name, listener) => { listeners[`document:${name}`] = listener; }
    };
    vm.createContext(context);
    for (const [index, script] of inlineScripts.entries()) {
        vm.runInContext(script, context, { filename: `top-3-coin-pusher-${index + 1}.js` });
    }
    return { context, listeners, timers, awards };
}

function createBannerElements() {
    const banner = {
        hidden: true,
        classList: {
            add() { banner.hidden = true; },
            remove() { banner.hidden = false; }
        }
    };
    const avatar = {
        hidden: true,
        src: '',
        removeAttribute(name) { if (name === 'src') this.src = ''; }
    };
    return {
        dropBanner: banner,
        dropAvatar: { ...avatar },
        dropAvatarFallback: { hidden: true, textContent: '' },
        dropPlayer: { textContent: '' },
        dropHeadline: { textContent: '' },
        dropDetail: { textContent: '' },
        walletBanner: { hidden: true },
        walletAvatar: { ...avatar },
        walletAvatarFallback: { hidden: true, textContent: '' },
        walletUsername: { textContent: '' },
        walletBalance: { textContent: '' },
        walletNote: { textContent: '' },
        drawerQueueItems: { innerHTML: '' },
        pinnedQueueItems: { innerHTML: '' },
        giftSenderInput: { value: '' }
    };
}

test('enregistre le jeu protégé, son image et sa carte avec abonnement', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/top-3-coin-pusher\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/top-3-coin-pusher\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/top-3-coin-pusher\.html['"],\s*['"]\/top-3-coin-pusher\.html['"]/);
    assert.match(server, /['"]\/top-3-coin-pusher\.html['"],\s*\[top3CoinPusherFile,/);
    assert.match(server, /['"]\/images-vitrine\/top-3-coin-pusher\.png['"]/);
    assert.match(homepage, /data-game-id="\/top-3-coin-pusher\.html"[\s\S]*?NOUVEAU \/ ABONNEMENT/);
    const top3Card = homepage.match(/<a class="game-card" data-game-id="\/top-3-coin-pusher\.html"[\s\S]*?<\/a>/)?.[0];
    assert.ok(top3Card);
    assert.match(top3Card, /class="game-visual custom-game-image"/);
    assert.equal((top3Card.match(/<img\b/g) || []).length, 1);
    assert.ok(fs.existsSync(path.join(root, 'images-vitrine', 'top-3-coin-pusher.png')));
});

test('le fichier renommé masque l’adresse WebSocket et relie le relais interne au bon jeu', () => {
    assert.doesNotMatch(game, /wsEndpointInput|localhost:21213|connectWebSocketBridge/);
    assert.match(game, /new WebSocket\(relayUrl\)/);
    assert.match(game, /gameId:\s*'\/top-3-coin-pusher\.html'/);
    assert.match(game, /data-save-key="top-3-coin-pusher-save"/);
    assert.match(game, /simulateBigGift\('@CasinoTest',\s*100\)/);
    assert.match(game, /simulateShare\(\)/);
});

test('les cadeaux TikTok sont reçus par le relais et ajoutent toutes leurs pièces au nom du joueur', () => {
    const elements = createBannerElements();
    const { context } = createGameContext({ elements });
    const sockets = [];
    class FakeWebSocket {
        static OPEN = 1;
        static CONNECTING = 0;
        static CLOSED = 3;
        constructor(url) {
            this.url = url;
            this.readyState = FakeWebSocket.CONNECTING;
            this.sent = [];
            sockets.push(this);
        }
        send(message) { this.sent.push(JSON.parse(message)); }
        close() { this.readyState = FakeWebSocket.CLOSED; }
    }
    context.WebSocket = FakeWebSocket;

    vm.runInContext("pusherState.tiktokUser = '@createur'; connectToTikTokRelay();", context);
    const socket = sockets[0];
    socket.readyState = FakeWebSocket.OPEN;
    socket.onopen();
    socket.onmessage({
        data: JSON.stringify({
            type: 'gift',
            gift: {
                uniqueId: 'liveuser',
                diamondCount: 4,
                repeatCount: 3,
                profilePictureUrl: 'https://example.test/liveuser.png'
            }
        })
    });

    assert.equal(socket.url, 'wss://arcade.example');
    assert.equal(socket.sent[0].action, 'CONNECT_TIKTOK');
    assert.equal(socket.sent[0].gameId, '/top-3-coin-pusher.html');
    assert.equal(vm.runInContext('pusherState.dropQueue.length', context), 12);
    assert.equal(vm.runInContext('pusherState.queue[0].turns', context), 12);
    assert.equal(vm.runInContext("pusherState.playerAvatars['@liveuser']", context), 'https://example.test/liveuser.png');
});

test('les scripts embarqués sont syntaxiquement valides', () => {
    assert.ok(inlineScripts.length > 0);
    for (const [index, script] of inlineScripts.entries()) {
        assert.doesNotThrow(() => new vm.Script(script, { filename: `inline-${index + 1}.js` }));
    }
});

test('« étoiles » affiche le pseudo, le solde et la photo au centre', () => {
    const elements = createBannerElements();
    const { listeners } = createGameContext({ elements });

    listeners['arcade:wallet']({
        detail: {
            message: 'Solde global consulté dans le chat.',
            player: { username: 'joueur', stars: 245, avatarUrl: 'https://example.test/avatar.png' }
        }
    });

    assert.equal(elements.walletBanner.hidden, false);
    assert.equal(elements.walletUsername.textContent, '@joueur');
    assert.equal(elements.walletBalance.textContent, '245 étoiles');
    assert.equal(elements.walletAvatar.src, 'https://example.test/avatar.png');
});

test('RUN débite le nombre reçu et ajoute les mêmes jetons au jeu', () => {
    const elements = createBannerElements();
    const { context, listeners } = createGameContext({ elements });

    listeners['arcade:wallet-run']({
        detail: {
            spent: 4,
            player: { username: 'joueur', stars: 16, avatarUrl: 'https://example.test/avatar.png' }
        }
    });

    assert.equal(vm.runInContext('pusherState.dropQueue.length', context), 4);
    assert.equal(vm.runInContext('pusherState.queue[0].turns', context), 4);
    assert.equal(vm.runInContext('pusherState.queue[0].isReal', context), true);
    assert.equal(elements.walletUsername.textContent, '@joueur');
});

test('les lancers déjà en file continuent même si la réserve initiale est épuisée', () => {
    const { context } = createGameContext();

    vm.runInContext(`
        pusherState.remainingJetons = 0;
        dropCoinAt(120, '@joueur', true);
    `, context);

    assert.equal(vm.runInContext('pusherState.items.length', context), 1);
    assert.equal(vm.runInContext('pusherState.remainingJetons', context), 9999);
    assert.equal(vm.runInContext('pusherState.items[0].owner', context), '@joueur');
    assert.equal(vm.runInContext('pusherState.items[0].isReal', context), true);
});

test('seules les cartes réellement gagnées créditent le portefeuille et la bannière identifie le gagnant', async () => {
    const elements = createBannerElements();
    const awards = [];
    const { context } = createGameContext({
        elements,
        windowProperties: {
            ArcadeStars: { award: async reward => { awards.push(reward); } }
        },
        awards
    });

    vm.runInContext(`
        pusherState.remainingJetons = 0;
        pusherState.queue = [{ name: '@alice', turns: 1, isReal: true }];
        pusherState.playerAvatars['@alice'] = 'https://example.test/alice.png';
        onItemCollected({ kind: 'card', starsValue: 9, owner: '@alice', isReal: true, x: 100 });
    `, context);
    assert.equal(elements.dropPlayer.textContent, '@alice');
    assert.equal(elements.dropAvatar.src, 'https://example.test/alice.png');
    assert.equal(elements.dropHeadline.textContent, '+9 ÉTOILES');
    vm.runInContext(`
        onItemCollected({ kind: 'card', starsValue: 5, owner: '@sim', isReal: false, x: 100 });
    `, context);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(awards.length, 1);
    assert.equal(awards[0].username, 'alice');
    assert.equal(awards[0].amount, 9);
    assert.equal(vm.runInContext("pusherState.starBoard['@alice'].stars", context), 9);
    assert.equal(elements.dropPlayer.textContent, '@sim');
    assert.equal(elements.dropHeadline.textContent, '+5 ÉTOILES');
});
