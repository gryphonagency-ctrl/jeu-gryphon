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

test('les cadeaux normalisés du relais ajoutent toutes leurs pièces et la photo du joueur', () => {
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
                coinValue: 4,
                repeatCount: 3,
                coinCount: 12,
                avatarDataUri: 'data:image/png;base64,aGVsbG8='
            }
        })
    });

    assert.equal(socket.url, 'wss://arcade.example');
    assert.equal(socket.sent[0].action, 'CONNECT_TIKTOK');
    assert.equal(socket.sent[0].gameId, '/top-3-coin-pusher.html');
    assert.equal(vm.runInContext('pusherState.dropQueue.length', context), 12);
    assert.equal(vm.runInContext('pusherState.queue[0].turns', context), 12);
    assert.equal(vm.runInContext("pusherState.playerAvatars['@liveuser']", context), 'data:image/png;base64,aGVsbG8=');
    vm.runInContext('stepPusherPhysics()', context);
    assert.ok(vm.runInContext("pusherState.items.some(item => item.owner === '@liveuser' && item.isReal)", context));
});

test('les scripts embarqués sont syntaxiquement valides', () => {
    assert.ok(inlineScripts.length > 0);
    for (const [index, script] of inlineScripts.entries()) {
        assert.doesNotThrow(() => new vm.Script(script, { filename: `inline-${index + 1}.js` }));
    }
});

test('les pièces montrent la photo du joueur et les cartes son pseudo', () => {
    const { context } = createGameContext();
    const avatarUrl = 'https://example.test/alice.png';
    vm.runInContext(`
        pusherState.playerAvatars['@alice'] = '${avatarUrl}';
        pusherState.avatarCache['${avatarUrl}'] = {
            img: { naturalWidth: 80, naturalHeight: 40 },
            ok: true
        };
    `, context);

    let avatarDrawArgs;
    const avatarRadii = [];
    const avatarContext = {
        save() {},
        restore() {},
        beginPath() {},
        arc(_x, _y, radius) { avatarRadii.push(radius); },
        clip() {},
        stroke() {},
        drawImage(...args) { avatarDrawArgs = args; }
    };
    vm.runInContext('drawCoinOwnerAvatar', context)(avatarContext, '@alice');
    assert.deepEqual(avatarRadii, [25, 25]);
    assert.equal(avatarDrawArgs.length, 9);
    assert.deepEqual(avatarDrawArgs.slice(5), [-25, -25, 50, 50]);

    const displayedNameParts = [];
    const cardContext = {
        save() {},
        restore() {},
        beginPath() {},
        roundRect() {},
        fill() {},
        fillText(text) { displayedNameParts.push(text); }
    };
    vm.runInContext('drawCardOwnerLabel', context)(
        cardContext,
        '@verylongusername',
        { w: 72, h: 92 }
    );
    assert.deepEqual(displayedNameParts, ['@verylonguser', 'name']);
});

test('la case Son dé-mute la vidéo et relance sa lecture', () => {
    const { context } = createGameContext();
    vm.runInContext(`
        pusherState.video = {
            el: {
                muted: true,
                playCalls: 0,
                play() { this.playCalls += 1; return Promise.resolve(); }
            }
        };
    `, context);

    vm.runInContext('setPusherVideoSound(true)', context);
    assert.equal(vm.runInContext('pusherState.video.el.muted', context), false);
    assert.equal(vm.runInContext('pusherState.video.el.playCalls', context), 1);

    vm.runInContext('setPusherVideoSound(false)', context);
    assert.equal(vm.runInContext('pusherState.video.el.muted', context), true);
    assert.match(game, /onchange="setPusherVideoSound\(this\.checked\)"/);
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
    vm.runInContext('stepPusherPhysics()', context);
    assert.ok(vm.runInContext("pusherState.items.some(item => item.owner === '@joueur' && item.isReal)", context));
});

test('signale les lancers en attente jusqu’au vidage de la table si la réserve est vide', () => {
    const elements = { hudStreamStatus: { textContent: '' } };
    const { context } = createGameContext({ elements });

    vm.runInContext(`
        pusherState.remainingJetons = 0;
        pusherState.items = [{ kind: 'coin' }];
        pusherState.dropQueue = [{ x: 120, sender: '@joueur', isReal: true }];
        updatePusherHUD();
    `, context);

    assert.match(elements.hudStreamStatus.textContent, /en attente.*vidage du plateau/);
});

test('la file reprend au cycle suivant sans créer de jeton hors réserve', () => {
    const { context, timers } = createGameContext();

    vm.runInContext(`
        pusherState.remainingJetons = 0;
        pusherState.dropQueue = [{ x: 120, sender: '@joueur', isReal: true }];
        checkReserveEndAndRestart();
    `, context);

    assert.equal(vm.runInContext('pusherState.items.length', context), 0);
    assert.equal(vm.runInContext('pusherState.dropQueue.length', context), 1);
    assert.equal(timers.length, 1);
    timers[0]();

    assert.equal(vm.runInContext('pusherState.remainingJetons', context), 9860);
    assert.equal(vm.runInContext('pusherState.dropQueue.length', context), 1);
    assert.equal(vm.runInContext('pusherState.giftCardsUnlocked', context), true);
    vm.runInContext('stepPusherPhysics()', context);
    assert.equal(vm.runInContext('pusherState.remainingJetons', context), 9859);
    assert.equal(vm.runInContext("pusherState.items.some(item => item.owner === '@joueur' && item.isReal)", context), true);
});

test('les cartes sont réparties sans répétition sur la progression des jetons', () => {
    const { context } = createGameContext();

    const result = JSON.parse(vm.runInContext(`
        (() => {
            initPusherTable();
            pusherState.items = [];
            scheduleProgressiveCoins('@alice', 1, 'cadeau', true);
            pusherState.dropQueue = [];
            const budget = pusherState.cardDropBudget;
            const total = pusherState.cardDropTotal;
            for (let i = 0; i < 25; i++) {
                pusherState.remainingJetons -= 1;
                spawnScheduledCardForCoin('@alice', true);
            }
            const cardsAfter25 = pusherState.items.filter(item => item.kind === 'card').length;
            pusherState.remainingJetons -= 1;
            spawnScheduledCardForCoin('@alice', true);
            const cardsAtFirstThreshold = pusherState.items.filter(item => item.kind === 'card').length;
            for (let i = 26; i < budget - 1; i++) {
                pusherState.remainingJetons -= 1;
                spawnScheduledCardForCoin('@alice', true);
            }
            const cardsBeforeLastToken = pusherState.items.filter(item => item.kind === 'card').length;
            pusherState.remainingJetons -= 1;
            spawnScheduledCardForCoin('@alice', true);
            const cards = pusherState.items.filter(item => item.kind === 'card');
            const positions = cards.map(item => item.x);
            const firstSweepPositions = positions.slice(0, Math.min(8, positions.length));
            const lastCard = cards[cards.length - 1];
            pusherState.items = [lastCard];
            lastCard.isReal = false;
            let frames = 0;
            while (lastCard.skyDropping && frames < 20) {
                stepPusherPhysics();
                frames += 1;
            }
            spawnScheduledCardForCoin('@alice', true);
            return JSON.stringify({
                budget,
                total,
                cardsAfter25,
                cardsAtFirstThreshold,
                cardsBeforeLastToken,
                cardsAfterLastToken: cards.length,
                remaining: pusherState.remainingJetons,
                deckRemaining: pusherState.cardDeck.length,
                uniquePositions: new Set(positions).size,
                firstX: positions[0],
                firstSweepLastX: firstSweepPositions[firstSweepPositions.length - 1],
                firstSweepIncreasing: firstSweepPositions.every((x, index) => index === 0 || firstSweepPositions[index - 1] < x),
                lastX: positions[positions.length - 1],
                minX: BED_LEFT + 24,
                maxX: BED_RIGHT - 24,
                lastCardLanded: !lastCard.skyDropping,
                issuedAfterExhaustion: pusherState.cardDropIssued
            });
        })()
    `, context));

    assert.equal(result.cardsAfter25, 0);
    assert.equal(result.cardsAtFirstThreshold, 1);
    assert.equal(result.cardsBeforeLastToken, result.total - 1);
    assert.equal(result.cardsAfterLastToken, result.total);
    assert.equal(result.remaining, 0);
    assert.equal(result.deckRemaining, 0);
    assert.equal(result.uniquePositions, result.total);
    assert.equal(result.firstX, result.minX);
    assert.equal(result.firstSweepLastX, result.maxX);
    assert.equal(result.firstSweepIncreasing, true);
    assert.ok(result.lastX > result.minX && result.lastX < result.maxX);
    assert.equal(result.lastCardLanded, true);
    assert.equal(result.issuedAfterExhaustion, result.total);
});

test('les jetons de joueurs différents tombent en même temps à des positions distinctes', () => {
    const { context } = createGameContext();

    vm.runInContext(`
        pusherState.remainingJetons = 100;
        pusherState.dropQueue = [
            { x: 100, sender: '@alice', isReal: true },
            { x: 200, sender: '@alice', isReal: true },
            { x: 300, sender: '@bob', isReal: true },
            { x: 400, sender: '@charlie', isReal: true }
        ];
        stepPusherPhysics();
    `, context);

    assert.equal(vm.runInContext('pusherState.items.length', context), 2);
    assert.equal(vm.runInContext('pusherState.items[0].owner', context), '@alice');
    assert.equal(vm.runInContext('pusherState.items[1].owner', context), '@bob');
    assert.ok(vm.runInContext('pusherState.items[0].x < pusherState.items[1].x', context));
    assert.equal(vm.runInContext('pusherState.dropQueue.length', context), 2);
});

test('huit cadeaux unitaires successifs balaient toute la largeur du plateau', () => {
    const { context } = createGameContext();

    const positions = vm.runInContext(`
        pusherState.remainingJetons = 100;
        for (let i = 0; i < 8; i++) {
            scheduleProgressiveCoins('@joueur' + i, 1, 'cadeau', false);
        }
        pusherState.dropQueue.slice(0, 8).map(drop => drop.x);
    `, context);

    assert.equal(new Set(positions).size, 8);
    assert.equal(positions[0], vm.runInContext('BED_LEFT + 34', context));
    assert.equal(positions[7], vm.runInContext('BED_RIGHT - 34', context));
    assert.ok(positions.every((x, index) => index === 0 || positions[index - 1] < x));
});

test('un gros arriéré augmente le nombre de chutes par image et accélère la file', () => {
    const { context } = createGameContext();

    vm.runInContext(`
        pusherState.remainingJetons = 1000;
        pusherState.dropQueue = Array.from({ length: 500 }, (_, index) => ({
            x: BED_LEFT + 34 + index * (BED_RIGHT - BED_LEFT - 68) / 499,
            sender: '@alice',
            isReal: false
        }));
        stepPusherPhysics();
    `, context);

    assert.equal(vm.runInContext('pusherState.items.length', context), 8);
    assert.equal(vm.runInContext('pusherState.dropQueue.length', context), 492);
    assert.equal(vm.runInContext('pusherState.dropCooldown', context), 2);
    assert.ok(vm.runInContext('Math.max(...pusherState.items.map(item => item.x)) - Math.min(...pusherState.items.map(item => item.x)) > 500', context));
});

test('la nouvelle trajectoire physique lance les jetons sur le plateau', () => {
    const { context } = createGameContext();

    vm.runInContext(`
        pusherState.remainingJetons = 1;
        dropCoinAt(420, '@alice', true);
    `, context);

    assert.equal(vm.runInContext('pusherState.remainingJetons', context), 0);
    assert.equal(vm.runInContext('pusherState.items.length', context), 1);
    assert.equal(vm.runInContext('pusherState.items[0].kind', context), 'coin');
    assert.equal(vm.runInContext('pusherState.items[0].y', context), 166);
    assert.equal(vm.runInContext('pusherState.items[0].vy', context), 6);
    assert.equal(vm.runInContext('pusherState.items[0].skyDropping', context), true);
    assert.equal(vm.runInContext('pusherState.items[0].owner', context), '@alice');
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
