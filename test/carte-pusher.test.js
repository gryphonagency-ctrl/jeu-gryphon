const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const game = fs.readFileSync(path.join(root, 'carte-pusher.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
const gameScript = Array.from(game.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
    .find(script => script.trim());

function extractFunction(startMarker, endMarker) {
    const start = gameScript.indexOf(startMarker);
    const end = gameScript.indexOf(endMarker, start);
    assert(start >= 0 && end > start, `les fonctions entre ${startMarker} et ${endMarker} sont présentes`);
    return gameScript.slice(start, end);
}

test('enregistre Carte Pusher, son accès, sa carte et son visuel', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/carte-pusher\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/carte-pusher\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/carte-pusher\.html['"],\s*['"]\/carte-pusher\.html['"]/);
    assert.match(server, /['"]\/carte-pusher\.html['"],\s*\[path\.join\(__dirname,\s*['"]carte-pusher\.html['"]/);
    assert.match(server, /['"]\/images-vitrine\/carte-pusher\.svg['"]/);
    assert.ok(fs.existsSync(path.join(root, 'images-vitrine', 'carte-pusher.svg')));
    assert.match(homepage, /data-game-id="\/carte-pusher\.html"/);
    assert.match(homepage, /src="\/images-vitrine\/carte-pusher\.svg"/);
    assert.match(game, /data-save-key="carte-pusher-save"/);
});

test('permet de saisir manuellement des cartes jusqu’au plafond du cycle', () => {
    assert.match(game, /<input id="quick-value" type="number" min="1" max="3500" step="1"/);
    assert.doesNotMatch(game, /<select id="quick-value"/);
    assert.match(gameScript, /function drawCardValueOverlay\(/);
    assert.match(gameScript, /if\(cardValue>10\)drawCardValueOverlay/);

    const elements = new Map([
        ['#quick-player', { value: 'viewer', focus() {} }],
        ['#quick-value', { value: '', focus() {} }]
    ]);
    const dropped = [];
    const notices = [];
    const context = vm.createContext({
        STAR_POOL: 3500,
        TOKEN_POOL: 10000,
        CARD_VALUE_AVERAGE: 5.5,
        inventory: { cycle: 1, tokens: 10, stars: 3500 },
        nextTokenId: 0,
        $: selector => elements.get(selector),
        normalizedUsername: value => String(value || '').trim().replace(/^@/, ''),
        avatarFor: () => null,
        dropCoin: (item, duration) => dropped.push({ item, duration }),
        updateStock() {},
        tick: (...message) => notices.push(message)
    });
    vm.runInContext([
        extractFunction('function startNewCycle(', '\nfunction reserveToken('),
        extractFunction('function reserveToken(', '\nfunction updateStock('),
        extractFunction('function quickDropUsername(', '\nfunction releaseQuickCoins('),
        extractFunction('function releaseQuickCard(', '\nfunction addFever('),
        'this.releaseQuickCard = releaseQuickCard;'
    ].join('\n'), context);

    for (const value of [150, 3, 1000]) {
        elements.get('#quick-value').value = String(value);
        context.releaseQuickCard();
    }

    assert.deepEqual(dropped.map(({ item }) => item.cardValue), [150, 3, 1000]);
    assert.equal(dropped[0].item.k, 'b10');
    assert.equal(dropped[2].item.k, 'b10');
    assert.equal(context.inventory.tokens, 7);
    assert.equal(context.inventory.stars, 2347);

    elements.get('#quick-value').value = '2348';
    context.releaseQuickCard();
    assert.equal(dropped.length, 3, 'refuse de dépasser le solde d’étoiles restant');
    assert.match(notices.at(-1)[1], /plafond insuffisant/);
});

test('le bouton lâche dix pièces sans consommer le budget des cartes', () => {
    const actions = game.match(/<div id="quick-actions">([\s\S]*?)<\/div>/)?.[1];
    assert.ok(actions);
    assert.ok(actions.indexOf('Lâcher 10 pièces') < actions.indexOf('Lâcher la carte'));

    const elements = new Map([
        ['#quick-player', { value: 'viewer', focus() {} }]
    ]);
    const pendingTokens = [];
    const notices = [];
    const context = vm.createContext({
        STAR_POOL: 3500,
        TOKEN_POOL: 10000,
        CARD_VALUE_AVERAGE: 5.5,
        inventory: { cycle: 1, tokens: 12, stars: 3500 },
        nextTokenId: 0,
        pendingTokens,
        $: selector => elements.get(selector),
        normalizedUsername: value => String(value || '').trim().replace(/^@/, ''),
        avatarFor: () => null,
        updateStock() {},
        tick: (...message) => notices.push(message)
    });
    vm.runInContext([
        extractFunction('function startNewCycle(', '\nfunction reserveToken('),
        extractFunction('function reserveToken(', '\nfunction updateStock('),
        extractFunction('function quickDropUsername(', '\nfunction releaseQuickCoins('),
        extractFunction('function releaseQuickCoins(', '\nfunction releaseQuickCard('),
        'this.releaseQuickCoins = releaseQuickCoins;'
    ].join('\n'), context);

    context.releaseQuickCoins();

    assert.equal(pendingTokens.length, 10);
    assert.ok(pendingTokens.every(item => item.o === '@viewer' && item.cardValue === 0));
    assert.ok(pendingTokens.every(item => item.k === 'gold' || item.k === 'silver'));
    assert.equal(context.inventory.tokens, 2);
    assert.equal(context.inventory.stars, 3500);
    assert.match(notices.at(-1)[1], /10 pièces lâchées/);
});

test('un cadeau normalisé par le relais ajoute tous ses jetons à la file', () => {
    const queued = [];
    const context = vm.createContext({
        S: { tk: { reconnectAttempts: 0 } },
        seenGiftIds: new Set(),
        MAX_GIFT_COINS: 44000,
        normalizedUsername: value => String(value || '').trim().replace(/^@/, ''),
        queueGiftCoins: (...args) => queued.push(args),
        badge() {},
        tick: (...message) => assert.fail(`cadeau rejeté : ${message.join(' ')}\n`)
    });
    vm.runInContext(
        `${extractFunction('function handleLiveMessage(p){', '\nfunction scheduleTikTokReconnect(')}\nthis.handleLiveMessage = handleLiveMessage;`,
        context
    );

    context.handleLiveMessage({
        type: 'gift',
        gift: { messageId: 'gift-1', uniqueId: 'viewer', coinCount: 7, coinValue: 1, repeatCount: 7 }
    });

    assert.equal(queued.length, 1);
    assert.equal(queued[0][0], 7);
    assert.equal(queued[0][1], 'viewer');
});

test('reconnecte le relais après la fermeture inattendue du WebSocket', () => {
    const sockets = [];
    const timers = [];
    class FakeWebSocket {
        static CLOSING = 2;

        constructor(url) {
            this.url = url;
            this.listeners = new Map();
            this.readyState = 1;
            sockets.push(this);
        }

        addEventListener(name, callback) {
            this.listeners.set(name, callback);
        }

        send() {}
    }

    const context = vm.createContext({
        S: { tk: { on: false, ws: null, username: 'livehost', reconnectTimer: null, reconnectAttempts: 0 } },
        WebSocket: FakeWebSocket,
        LIVE_WS_URL: 'wss://example.test',
        $: () => ({ textContent: '' }),
        badge() {},
        tick() {},
        handleLiveMessage() {},
        setTimeout(callback, delay) {
            const timer = { callback, delay };
            timers.push(timer);
            return timer;
        },
        clearTimeout() {},
        console
    });
    vm.runInContext([
        extractFunction('function scheduleTikTokReconnect(', '\nfunction openTikTokSocket('),
        extractFunction('function openTikTokSocket(', '\nfunction conn('),
        'this.openTikTokSocket = openTikTokSocket;'
    ].join('\n'), context);

    context.openTikTokSocket('livehost');
    sockets[0].listeners.get('close')();

    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 1000);
    timers[0].callback();
    assert.equal(sockets.length, 2);
});

test('annonce chaque carte gagnée avec le pseudo, la photo et la valeur', () => {
    assert.match(game, /id="winner-banner" role="status" aria-live="polite"/);
    assert.match(gameScript, /function awardCard\(q\)\{announceCardWinner\(q\)/);

    const banner = { hidden: true };
    const image = {
        hidden: true,
        src: '',
        onerror: null,
        removeAttribute(name) {
            if (name === 'src') this.src = '';
        }
    };
    const initial = { hidden: true, textContent: '' };
    const username = { textContent: '' };
    const card = { textContent: '' };
    const elements = new Map([
        ['#winner-banner', banner],
        ['#winner-avatar-image', image],
        ['#winner-avatar-initial', initial],
        ['#winner-name', username],
        ['#winner-card', card]
    ]);
    const timers = [];
    const context = vm.createContext({
        $: selector => elements.get(selector),
        normalizedUsername: value => String(value || '').trim().replace(/^@/, ''),
        window: { setTimeout: callback => timers.push(callback) }
    });
    const winnerFunctions = extractFunction('function announceCardWinner(', '\nfunction awardCard(');
    vm.runInContext(
        `let cardWinnerQueue = [];\nlet cardWinnerActive = false;\n${winnerFunctions}\nthis.announceCardWinner = announceCardWinner;`,
        context
    );

    context.announceCardWinner({
        o: '@alice',
        avatar: { src: 'https://example.test/alice.jpg' },
        cardValue: 150
    });
    context.announceCardWinner({ o: '@bob', avatar: null, cardValue: 3 });

    assert.equal(banner.hidden, false);
    assert.equal(username.textContent, '@alice');
    assert.equal(card.textContent, '150 ⭐');
    assert.equal(image.src, 'https://example.test/alice.jpg');
    assert.equal(timers.length, 1, 'la deuxième annonce attend la fin de la première');

    timers.shift()();
    assert.equal(banner.hidden, false);
    assert.equal(username.textContent, '@bob');
    assert.equal(card.textContent, '3 ⭐');
    assert.equal(image.hidden, true);
    assert.equal(initial.hidden, false);
    assert.equal(initial.textContent, 'B');

    timers.shift()();
    assert.equal(banner.hidden, true);
});

test('réduit exactement de 20 % l’épaisseur visible des pièces', () => {
    const thicknessFunction = extractFunction('function coinThickness(', '\nfunction coin(');
    const context = vm.createContext({});
    vm.runInContext(`${thicknessFunction}\nthis.coinThickness = coinThickness;`, context);

    for (const [scale, radius] of [[0.1, 33], [0.7, 33], [1, 44], [1.8, 44]]) {
        const previousThickness = Math.max(4, 6.5 * scale * (radius / 22));
        assert.ok(Math.abs(context.coinThickness(scale, radius) - previousThickness * 0.8) < 1e-12);
    }
});

test('le script de Carte Pusher est syntaxiquement valide', () => {
    assert.ok(gameScript);
    assert.doesNotThrow(() => new vm.Script(gameScript, { filename: 'carte-pusher.js' }));
});
