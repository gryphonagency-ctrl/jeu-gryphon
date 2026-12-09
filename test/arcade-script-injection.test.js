const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const fixedImageIds = source => {
    const match = source.match(/const fixedGameImageIds = new Set\(\[([\s\S]*?)\]\);/);
    assert.ok(match);
    return new Set([...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]));
};

test('serveur injecte les scripts hors du HTML du coffre embarqué', () => {
    const server = read('../serveur.js');
    const start = server.indexOf('function injectArcadeScripts(');
    const end = server.indexOf('\nfunction normalizeAdminDashboardLayout', start);
    assert.ok(start >= 0 && end > start);
    const inject = vm.runInNewContext(`(${server.slice(start, end).trim()})`, {
        tiktokFreeGames: { requiresTikTokAccess: () => false }
    });
    const game = read('../machine_cadeaux_atelier_d_horlogerie_royale.html');
    const served = inject(game, '/machine_cadeaux_atelier_d_horlogerie_royale.html', false, true);
    const inlineScripts = [...served.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
        .map(match => match[1])
        .filter(script => script.trim());

    assert.match(served, /f\.srcdoc=COFFRE_HTML;/);
    assert.match(served, /window\.__ARCADE_GAME_PAGE__=true/);
    assert.match(served, /<script src="\/arcade-presence\.js" defer><\/script><script src="\/arcade-mobile-controls\.js" defer><\/script><\/body>/);
    assert.ok(inlineScripts.length > 0);
    for (const script of inlineScripts) assert.doesNotThrow(() => new vm.Script(script));
});

test('Atelier permet de remplacer son image sans ajouter une seconde vignette', () => {
    const gameId = '/machine_cadeaux_atelier_d_horlogerie_royale.html';
    const homepage = read('../accueil.html');
    const server = read('../serveur.js');
    const cardMatch = homepage.match(/<a class="game-card" data-game-id="\/machine_cadeaux_atelier_d_horlogerie_royale\.html"[\s\S]*?<\/a>/);

    assert.ok(!fixedImageIds(homepage).has(gameId));
    assert.ok(!fixedImageIds(server).has(gameId));
    assert.ok(cardMatch);
    assert.equal([...cardMatch[0].matchAll(/<img\b/g)].length, 1);
    assert.match(cardMatch[0], /class="game-visual custom-game-image game-art"/);
    assert.match(cardMatch[0], /src="\/images-vitrine\/machine-cadeaux\.png"/);
    assert.match(homepage, /let image = card\.querySelector\('img\.custom-game-image'\)/);
    assert.match(server, /if \(fixedGameImageIds\.has\(gameId\)\)/);
});

test('récompenses du Coffre : minimum 5 000 étoiles et migration des anciennes valeurs sauvegardées', () => {
    const coffre = read('../coffre-incandescent.html');
    const start = coffre.indexOf('function loadRewards()');
    const end = coffre.indexOf('\n        let rewards = loadRewards();', start);
    assert.ok(start >= 0 && end > start);
    let savedRewards;
    const context = {
        MIN_CHEST_REWARD_STARS: 5000,
        defaultRewards: [],
        rewardStorageKey: 'coffre-incandescent-rewards-v1',
        localStorage: {
            getItem: () => JSON.stringify({ rewards: [
                { id: 1, stars: 1000, coinThreshold: 10000 },
                { id: 2, stars: 10000, coinThreshold: 12000 }
            ] }),
            setItem: (key, value) => { savedRewards = JSON.parse(value).rewards; }
        },
        console
    };

    assert.match(coffre, /const MIN_CHEST_REWARD_STARS = 5000;/);
    assert.match(coffre, /id="newRewardStars"[^>]*min="5000"/);
    assert.match(coffre, /stars < MIN_CHEST_REWARD_STARS/);
    assert.match(coffre, /min="\$\{MIN_CHEST_REWARD_STARS\}"[^>]*data-reward-field="stars"/);

    vm.runInNewContext(`${coffre.slice(start, end)}\nglobalThis.testRewards = loadRewards();`, context);

    assert.equal(context.testRewards[0].stars, 5000);
    assert.equal(context.testRewards[1].stars, 10000);
    assert.equal(savedRewards[0].stars, 5000);
});

test('un cadeau live de 44 000 pièces conserve ses 44 000 tours dans la file et le coffre', () => {
    const game = read('../machine_cadeaux_atelier_d_horlogerie_royale.html');
    const start = game.indexOf('function receiveGift(');
    const end = game.indexOf('\nfunction testGift(', start);
    assert.ok(start >= 0 && end > start);
    const calls = [];
    const diamond = { classList: { remove() {}, add() {} }, getBoundingClientRect() {} };
    const context = {
        ensureViewer: () => {},
        recordLiveStake: (pseudo, coins) => calls.push(['stake', pseudo, coins]),
        trackDiamondCoins: (pseudo, coins) => calls.push(['diamond', pseudo, coins]),
        coffreFeed: coins => calls.push(['coffre', coins]),
        $: () => diamond,
        setTimeout() {},
        enqueueResults() { assert.fail('un cadeau ordinaire ne doit pas être réduit à un résultat unique'); },
        enqueueRuns: (spins, pseudo, label, live) => calls.push(['queue', spins, pseudo, label, live]),
        refreshPanel() {}
    };

    vm.runInNewContext(`${game.slice(start, end)}\nreceiveGift('joueur', 1, false, true);\nreceiveGift('joueur', 44000, false, true);`, context);

    assert.deepEqual(calls.map(call => call.slice(0, 3)), [
        ['stake', 'joueur', 1],
        ['diamond', 'joueur', 1],
        ['coffre', 1],
        ['queue', 1, 'joueur'],
        ['stake', 'joueur', 44000],
        ['diamond', 'joueur', 44000],
        ['coffre', 44000],
        ['queue', 44000, 'joueur']
    ]);
    assert.match(calls[7][3], /44 000|44000/);
    assert.equal(calls[7][4], true);

    const runStart = game.indexOf('function enqueueRuns(');
    const runEnd = game.indexOf('\n// Étincelles dorées', runStart);
    assert.ok(runStart >= 0 && runEnd > runStart);
    const jobs = [];
    const runContext = {
        viewerId: value => value.toLowerCase(),
        adminControls: { addToQueue() {} },
        livePayoutSessionId: 'test-session',
        jobs,
        drain() {},
        refreshPanel() {}
    };
    assert.match(game, /enqueueRuns\(spent, name,/);
    vm.runInNewContext(`${game.slice(runStart, runEnd)}\nenqueueRuns(44000, 'joueur', 'RUN', true);`, runContext);
    assert.equal(jobs[0].repeats, 44000);
    assert.equal(jobs[0].live, true);
});
