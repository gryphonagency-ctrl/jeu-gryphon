const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const gamePath = path.join(root, 'stand_piscine_de_ballons_en_pagaille.html');
const game = fs.readFileSync(gamePath, 'utf8');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
const inlineScripts = Array.from(game.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
    .filter(script => script.trim());

function createGameContext(overrides = {}) {
    const listeners = {};
    const elements = overrides.elements || {};
    const timers = [];
    const windowOverrides = overrides.window || {};
    const documentOverrides = overrides.document || {};
    const context = {
        window: {
            addEventListener: (name, listener) => { listeners[name] = listener; },
            ...windowOverrides
        },
        document: {
            getElementById: id => elements[id] || null,
            ...documentOverrides
        },
        location: { protocol: 'https:', host: 'arcade.example' },
        performance: { now: () => 1000 },
        console,
        setTimeout: callback => {
            timers.push(callback);
            return timers.length;
        },
        clearTimeout() {},
        setInterval: () => 1,
        clearInterval() {},
        ...overrides
    };
    context.window = { addEventListener: (name, listener) => { listeners[name] = listener; }, ...windowOverrides };
    context.document = { getElementById: id => elements[id] || null, ...documentOverrides };
    vm.createContext(context);
    for (const [index, script] of inlineScripts.entries()) {
        vm.runInContext(script, context, { filename: `stand-piscine-${index + 1}.js` });
    }
    return { context, listeners, timers };
}

test('enregistre et protège la route du stand tout en masquant le champ WebSocket', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/stand_piscine_de_ballons_en_pagaille\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/stand_piscine_de_ballons_en_pagaille\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/stand_piscine_de_ballons_en_pagaille\.html['"],\s*['"]\/stand_piscine_de_ballons_en_pagaille\.html['"]/);
    assert.match(server, /['"]\/stand_piscine_de_ballons_en_pagaille\.html['"],\s*\[path\.join\(__dirname,\s*['"]stand_piscine_de_ballons_en_pagaille\.html['"]/);
    assert.match(server, /['"]\/images-vitrine\/stand-piscine-de-ballons-en-pagaille\.png['"],\s*\[path\.join\(__dirname,\s*['"]images-vitrine['"],\s*['"]stand-piscine-de-ballons-en-pagaille\.png['"]/);
    assert.ok(fs.existsSync(path.join(root, 'images-vitrine', 'stand-piscine-de-ballons-en-pagaille.png')));
    const cardStart = homepage.indexOf('data-game-id="/stand_piscine_de_ballons_en_pagaille.html"');
    const gridStart = homepage.indexOf('<div class="games-grid">');
    const gridEnd = homepage.indexOf('</div>', gridStart);
    assert.ok(cardStart > gridStart && cardStart < gridEnd, 'expected the game card inside the catalog grid');
    assert.match(homepage.slice(cardStart), /NOUVEAU \/ ABONNEMENT/);
    assert.doesNotMatch(game, /wsEndpointInput|localhost:21213|connectWebSocketBridge/);
    assert.match(game, /new WebSocket\(relayUrl\)/);
});

test('les scripts du jeu sont syntaxiquement valides', () => {
    assert.ok(inlineScripts.length > 0);
    for (const [index, script] of inlineScripts.entries()) {
        assert.doesNotThrow(() => new vm.Script(script, { filename: `inline-${index + 1}.js` }));
    }
});

test('un cadeau envoie exactement ses pièces en fléchettes, sans plafond artificiel', () => {
    const { context } = createGameContext();
    assert.equal(context.getGiftDartCount({ diamondCount: 1 }), 1);
    assert.equal(context.getGiftDartCount({ diamondCount: 44000 }), 44000);
    assert.equal(context.getGiftDartCount({ diamondCount: 100, repeatCount: 4 }), 400);
    assert.equal(context.getGiftDartCount({ coins: 25 }), 25);
    assert.equal(context.getGiftDartCount({ coinCount: 1, coinValue: 1, repeatCount: 1 }), 1);
    assert.equal(context.getGiftDartCount({ coinCount: 10, coinValue: 10, repeatCount: 1 }), 10);
    assert.equal(context.getGiftDartCount({ coinCount: 44000, coinValue: 100, repeatCount: 1 }), 44000);
    assert.equal(context.getGiftDartCount({ diamondCount: 0, coins: 0 }), 0);

    const pending = vm.runInContext(
        "triggerGiftDart('Cadeau', 12000, { senderName: 'Joueur', isReal: true }); worldState.pendingShots;",
        context
    );
    assert.equal(pending, 12000);
    assert.equal(vm.runInContext('worldState.shotQueue[0].left', context), 12000);
    assert.equal(vm.runInContext('worldState.queue[0].turns', context), 12000);
});

test('seuls les gains issus d’un cadeau réel ou d’un RUN réel créditent le portefeuille', () => {
    const awards = [];
    const { context } = createGameContext({
        window: {
            ArcadeStars: {
                award: async reward => { awards.push(reward); }
            }
        }
    });

    vm.runInContext(
        "worldState.balloons = [{ id: 1, x: 50, y: 50, r: 40, stars: 6, color: { main: '#f00', light: '#faa' }, popped: false }]; onBalloonHit(worldState.balloons[0], { senderName: '@joueur', isReal: false });",
        context
    );
    vm.runInContext(
        "worldState.balloons = [{ id: 2, x: 50, y: 50, r: 40, stars: 6, color: { main: '#f00', light: '#faa' }, popped: false }]; onBalloonHit(worldState.balloons[0], { senderName: '@joueur', isReal: true });",
        context
    );

    assert.equal(awards.length, 1);
    assert.equal(awards[0].username, 'joueur');
    assert.equal(awards[0].amount, 6);
});

test('la commande « étoiles » affiche avatar, pseudo et solde du portefeuille', () => {
    const elements = {
        walletBanner: { hidden: true },
        walletBannerAvatar: {
            hidden: true,
            src: '',
            removeAttribute(name) { if (name === 'src') this.src = ''; }
        },
        walletBannerFallback: { hidden: true, textContent: '' },
        walletBannerUsername: { textContent: '' },
        walletBannerBalance: { textContent: '' },
        walletBannerNote: { textContent: '' }
    };
    const { listeners } = createGameContext({ elements });

    listeners['arcade:wallet']({
        detail: {
            message: 'Solde global consulté dans le chat.',
            player: {
                username: 'joueur',
                stars: 245,
                avatarUrl: 'https://example.test/avatar.png'
            }
        }
    });

    assert.equal(elements.walletBanner.hidden, false);
    assert.equal(elements.walletBannerUsername.textContent, '@joueur');
    assert.equal(elements.walletBannerBalance.textContent, '245 étoiles');
    assert.equal(elements.walletBannerAvatar.src, 'https://example.test/avatar.png');
});

test('la piscine se remplit à nouveau quand tous les ballons ont été percés', () => {
    const { context, timers } = createGameContext();
    vm.runInContext(
        'worldState.balloons = [{ popped: true }, { popped: true }]; scheduleBalloonRefill();',
        context
    );

    assert.equal(timers.length, 1);
    timers[0]();
    assert.equal(vm.runInContext('worldState.balloons.length', context), 680);
    assert.equal(vm.runInContext('worldState.balloons.every(balloon => !balloon.popped)', context), true);
});
