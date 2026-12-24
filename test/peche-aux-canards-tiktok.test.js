const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const game = fs.readFileSync(path.join(root, 'peche-aux-canards-tiktok.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');
const script = Array.from(game.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1])
    .find(value => value.trim());

function extractFunction(name) {
    const match = script.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n}`));
    assert.ok(match, `la fonction ${name} existe`);
    return match[0];
}

test('enregistre la nouvelle page de pêche dans les accès, le catalogue et l’accueil', () => {
    assert.match(server, /protectedRoutes[\s\S]*?['"]\/peche-aux-canards-tiktok\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/peche-aux-canards-tiktok\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/peche-aux-canards-tiktok\.html['"],\s*['"]\/peche-aux-canards-tiktok\.html['"]/);
    assert.match(server, /['"]\/peche-aux-canards-tiktok\.html['"],\s*\[path\.join\(__dirname,\s*['"]peche-aux-canards-tiktok\.html['"]/);
    assert.match(homepage, /data-game-id="\/peche-aux-canards-tiktok\.html"/);
    assert.match(homepage, /Pêche aux Canards TikTok/);
    assert.ok(fs.existsSync(path.join(root, 'images-vitrine', 'peche-aux-canards-tiktok.png')));
});

test('connecte le pseudo TikTok au relais caché et compte les pièces des cadeaux répétés sans plafond', () => {
    assert.match(script, /const DEFAULT_ARCADE_WS_URL=`\$\{location\.protocol==="https:"\?"wss:"\:"ws:"\}\/\/\$\{location\.host\}`/);
    assert.match(script, /action:"CONNECT_TIKTOK",username/);
    assert.match(script, /a-zA-Z0-9\._\]\{1,32\}/);
    assert.doesNotMatch(game, /localhost:21213|id="url"|TikFinity/);

    const giftActionCount = extractFunction('giftActionCount');
    const context = vm.createContext({});
    vm.runInContext(`${giftActionCount}\nthis.count = giftActionCount;`, context);
    assert.equal(context.count({ coinValue: 1, repeatCount: 1 }), 1);
    assert.equal(context.count({ coinValue: 100, repeatCount: 1 }), 100);
    assert.equal(context.count({ coinValue: 1, repeatCount: 100 }), 100);
    assert.equal(context.count({ coinValue: 1, repeatCount: 44000 }), 44000);
    assert.equal(context.count({ coinValue: 100, repeatCount: 44000 }), 4400000);
    assert.equal(context.count({ coinValue: 2, repeatCount: Number.MAX_SAFE_INTEGER }), 0);
});

test('branche les RUN du portefeuille sur la même file illimitée', () => {
    assert.match(script, /addEventListener\(["']arcade:wallet-run["']/);
    assert.match(script, /const username=player\.nickname\|\|player\.username\|\|player\.uniqueId/);
    assert.match(script, /count=Number\(detail\.spent\)/);
    assert.match(script, /fish\(username,count,player\.avatarUrl\|\|player\.profilePictureUrl\|\|player\.avatarDataUri\|\|""\,false,walletUsername\)/);
    assert.match(script, /if\(detail\.simulated\|\|detail\.isSimulation\)return/);
});

test('affiche pseudo, avatar et gain dans une bannière qui dure une seconde', () => {
    assert.match(game, /#catch-banner\{[^}]*bottom:clamp\(72px,10vh,120px\)/);
    assert.match(game, /#catch-banner\{[^}]*box-sizing:border-box/);
    assert.match(game, /#catch-avatar\{[^}]*width:58px;height:58px/);
    const showBanner = extractFunction('showBanner');
    const elements = new Map([
        ['catch-banner', { hidden: true }],
        ['catch-avatar', { hidden: true, removeAttribute() {} }],
        ['catch-name', { textContent: '' }],
        ['catch-gain', { textContent: '' }],
        ['catch-note', { textContent: '' }]
    ]);
    const context = vm.createContext({
        document: { getElementById: id => elements.get(id) },
        normalizeAvatar: value => value,
        clearTimeout() {},
        setTimeout(callback, duration) {
            assert.equal(duration, 1000);
            return 1;
        },
        captureSequence: 0,
        bannerTimer: 0
    });
    vm.runInContext(`${showBanner}\nthis.showBanner = showBanner;`, context);
    context.showBanner('Joueur', 'https://example.test/avatar.png', 3, 'Crédit en cours');

    assert.equal(elements.get('catch-banner').hidden, false);
    assert.equal(elements.get('catch-avatar').src, 'https://example.test/avatar.png');
    assert.equal(elements.get('catch-avatar').hidden, false);
    assert.equal(elements.get('catch-name').textContent, '@Joueur');
    assert.equal(elements.get('catch-gain').textContent, '3 étoiles remportées');
});

test('met en file toutes les pêches demandées sans plafond et regroupe les actions consécutives', () => {
    const fish = extractFunction('fish');
    const queue = [];
    const status = { textContent: '' };
    const context = vm.createContext({
        queue,
        pendingActions: 0,
        normalizeUsername: value => String(value || '').trim().replace(/^@+/, ''),
        normalizeAvatar: value => value,
        document: { getElementById: () => status },
        console
    });
    vm.runInContext(`${fish}\nthis.fish = fish;`, context);
    assert.equal(context.fish('@Joueur', 100, '', true, 'Joueur'), true);
    assert.equal(context.fish('Joueur', 43900, '', true, 'Joueur'), true);
    assert.equal(context.pendingActions, 44000);
    assert.equal(queue.length, 1);
    assert.equal(queue[0].remaining, 44000);
});

test('démarre immédiatement le cadeau simulé et limite le rendu à 30 images par seconde', () => {
    const simulateTestGift = extractFunction('simulateTestGift');
    let started = 0;
    const giftContext = vm.createContext({
        fish: () => true,
        next: () => started++
    });
    vm.runInContext(`${simulateTestGift}\nthis.simulateTestGift = simulateTestGift;`, giftContext);
    giftContext.simulateTestGift(1);
    assert.equal(started, 1);

    const loop = extractFunction('loop');
    let steps = 0;
    let frames = 0;
    const loopContext = vm.createContext({
        last: 0,
        acc: 0,
        renderAcc: 0,
        renderInterval: 1000 / 30,
        step: () => steps++,
        draw: () => frames++,
        requestAnimationFrame() {}
    });
    vm.runInContext(`${loop}\nthis.loop = loop;`, loopContext);
    for (let frame = 1; frame <= 60; frame++) {
        loopContext.loop(frame * 1000 / 60);
    }

    assert.ok(steps >= 60 && steps <= 64, `simulation steps: ${steps}`);
    assert.ok(frames >= 29 && frames <= 30, `rendered frames: ${frames}`);
});

test('ne crédite le portefeuille que pour une pêche réelle avec un gain positif', () => {
    const step = extractFunction('step');
    function runCatch({ prize, simulation }) {
        const credited = [];
        const hook = {
            x: 360,
            y: 400,
            s: 2,
            d: { lot: prize, out: 0 },
            who: 'Joueur',
            walletUsername: 'joueur',
            avatarUrl: 'https://example.test/avatar.png',
            simulation
        };
        const context = vm.createContext({
            t: 0, msgT: 0, ducks: [], hook, score: {}, queue: [], pops: [],
            pendingActions: 0, speedMultiplier: 1, CX: 360, CY: 730,
            move: () => true, showBanner: () => 1,
            creditCatch: (...args) => credited.push(args),
            next() {}, draw() {}, bip() {}, say() {},
            Math, setTimeout() {}
        });
        vm.runInContext(`${step}\nthis.step = step;`, context);
        context.step();
        return credited;
    }

    assert.equal(runCatch({ prize: 4, simulation: false }).length, 1);
    assert.equal(runCatch({ prize: 4, simulation: true }).length, 0);
    assert.equal(runCatch({ prize: 0, simulation: false }).length, 0);
});
