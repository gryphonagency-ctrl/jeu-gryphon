const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const game = fs.readFileSync(path.join(root, 'bonneteau-urbain.html'), 'utf8');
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

test('enregistre le jeu protégé, son visuel et sa carte d’abonnement', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/bonneteau-urbain\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/bonneteau-urbain\.html['"]\)/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/bonneteau-urbain\.html['"],\s*['"]\/bonneteau-urbain\.html['"]/);
    assert.match(server, /['"]\/bonneteau-urbain\.html['"],\s*\[path\.join\(__dirname,\s*['"]bonneteau-urbain\.html['"]/);
    assert.match(server, /['"]\/images-vitrine\/bonneteau-urbain\.svg['"]/);
    assert.ok(fs.existsSync(path.join(root, 'images-vitrine', 'bonneteau-urbain.svg')));
    assert.match(homepage, /data-game-id="\/bonneteau-urbain\.html"/);
    assert.match(homepage, /Bonneteau Urbain/);
});

test('utilise le relais Griffon Arcade sans exposer de champ WebSocket', () => {
    assert.match(game, /new WebSocket\(DEFAULT_ARCADE_WS_URL\)/);
    assert.match(game, /action:\s*['"]CONNECT_TIKTOK['"]/);
    assert.doesNotMatch(game, /ws-url-input|btn-connect-ws|localhost:21213/i);
});

test('réserve le double de la mise aux seuls gagnants ayant envoyé un vrai cadeau', () => {
    const payoutFunction = gameScript.match(/        function getPayoutForBet\(stakeCoins\) \{[\s\S]*?\n        \}/)?.[0];
    const eligibilityFunction = gameScript.match(/        function isEligibleWinner\(bet, winningSlot\) \{[\s\S]*?\n        \}/)?.[0];
    assert.ok(payoutFunction && eligibilityFunction, 'les règles de gain sont présentes dans le script du jeu');

    const context = vm.createContext({
        MIN_BET_COINS: 10,
        MAX_BET_COINS: Math.floor(Number.MAX_SAFE_INTEGER / 2)
    });
    vm.runInContext(
        `${payoutFunction}\n${eligibilityFunction}\nthis.payout = getPayoutForBet;\nthis.eligible = isEligibleWinner;`,
        context
    );

    assert.equal(context.payout(10), 20);
    assert.equal(context.payout(25), 50);
    assert.equal(context.payout(9), 0);
    assert.equal(context.eligible({ isReal: true, stakeCoins: 10, choice: 2 }, 2), true);
    assert.equal(context.eligible({ isReal: true, stakeCoins: 10, choice: 1 }, 2), false);
    assert.equal(context.eligible({ isReal: false, stakeCoins: 10, choice: 2 }, 2), false);
});

test('permet de masquer et déplacer la file et affiche le pseudo avec l’invite de vote', () => {
    assert.match(game, /id="btn-hide-queue"/);
    assert.match(game, /id="btn-show-queue"[^>]*hidden/);
    assert.match(game, /id="control-panel"[\s\S]*?id="btn-show-queue"/);
    assert.match(gameScript, /queuePositionStorageKey/);
    assert.match(gameScript, /queueHiddenStorageKey/);
    assert.match(gameScript, /pointerdown/);
    assert.match(gameScript, /Tape 1, 2 ou 3 dans le chat/);
    assert.match(game, /<p id="bet-queue-status" aria-live="polite"[^>]*><\/p>/);
    assert.doesNotMatch(game, /Cadeau TikTok ≥ 10 pièces, puis votez/);
});

test('un cadeau admissible démarre automatiquement une manche, et un RUN de 10 étoiles rejoue', () => {
    const functions = extractFunction('function handleIncomingBet(', 'function renderBetPanels(');
    const registeredListeners = new Map();
    const autoStarts = [];
    const status = { textContent: '' };
    const state = {
        phase: 'IDLE',
        pendingBets: new Map(),
        roundBets: new Map(),
        settlingBets: false,
        hasLiveContribution: false
    };
    const context = vm.createContext({
        MIN_BET_COINS: 10,
        MAX_BET_COINS: 1000,
        state,
        bannerTitle: { textContent: '' },
        document: { getElementById: () => status },
        window: { addEventListener: (name, callback) => registeredListeners.set(name, callback) },
        console: { warn() {} },
        sanitizeTikTokUsername: value => String(value || '').trim().replace(/^@+/, ''),
        normalizeUsernameKey: value => value.toLowerCase(),
        normalizeAvatarUrl: value => value,
        renderBetPanels() {},
        startRound(singlePlayerOnly) { autoStarts.push(singlePlayerOnly); }
    });
    vm.runInContext(`${functions}\nthis.handleIncomingGift = handleIncomingGift;\nthis.handleWalletRun = handleWalletRun;`, context);

    context.handleIncomingGift('donateur', 9);
    assert.equal(autoStarts.length, 0, 'les cadeaux sous 10 ne lancent pas de manche');

    context.handleIncomingGift('@donateur', 10, 'https://example.test/avatar.png');
    assert.deepEqual(autoStarts, [true], 'un cadeau de 10 déclenche le mélange automatique');
    assert.equal(state.hasLiveContribution, true);
    const giftBet = Array.from(state.pendingBets.values()).find(bet => bet.username === 'donateur');
    assert.equal(giftBet.stakeCoins, 10);
    assert.equal(giftBet.isReal, true);

    const runHandler = registeredListeners.get('arcade:wallet-run');
    assert.equal(typeof runHandler, 'function', 'le jeu écoute les RUN du portefeuille');
    runHandler({
        detail: { player: { username: 'joueur_run' }, spent: 10 }
    });
    assert.deepEqual(autoStarts, [true, true], 'un RUN de 10 rejoue via un nouveau mélange');
    const runBet = Array.from(state.pendingBets.values()).find(bet => bet.username === 'joueur_run');
    assert.equal(runBet.isRun, true);
    assert.equal(runBet.isReal, false, 'un RUN ne devient pas un cadeau ouvrant droit au gain');

    context.handleIncomingGift('meme_joueur', 10);
    runHandler({
        detail: { player: { username: 'meme_joueur' }, spent: 10 }
    });
    context.handleIncomingGift('meme_joueur', 10);
    const samePlayerBets = Array.from(state.pendingBets.values()).filter(bet => bet.username === 'meme_joueur');
    assert.equal(samePlayerBets.length, 3, 'chaque cadeau et chaque RUN donne une manche, même pour le même joueur');
    assert.deepEqual(samePlayerBets.map(bet => bet.isRun), [false, true, false]);
});

test('les contributions en attente sont jouées une par une', () => {
    const takePendingFunction = extractFunction('function takePendingBets(', 'async function peekBall(');
    const state = {
        pendingBets: new Map([
            ['premier', { username: 'premier' }],
            ['suivant', { username: 'suivant' }]
        ])
    };
    const context = vm.createContext({ state });
    vm.runInContext(`${takePendingFunction}\nthis.takePendingBets = takePendingBets;`, context);

    const first = context.takePendingBets(true);
    assert.deepEqual(Array.from(first.keys()), ['premier']);
    assert.deepEqual(Array.from(state.pendingBets.keys()), ['suivant']);

    const next = context.takePendingBets(true);
    assert.deepEqual(Array.from(next.keys()), ['suivant']);
    assert.equal(state.pendingBets.size, 0);
});

test('le vote 1, 2 ou 3 révèle le gobelet choisi par le donateur seulement', () => {
    const votingFunctions = extractFunction('function parseVoteFromText(', '// Simulation d\'activité naturelle des votes');
    const revealedCups = [];
    const status = { textContent: '' };
    const state = {
        phase: 'VOTING',
        roundBets: new Map([['donateur', { username: 'donateur', choice: null }]]),
        voteUsers: new Map(),
        votes: { 1: 0, 2: 0, 3: 0 },
        cupSlots: [2, 0, 1]
    };
    const context = vm.createContext({
        state,
        document: { getElementById: () => status },
        parseVoteFromText: undefined,
        normalizeUsernameKey: value => value.toLowerCase(),
        normalizeAvatarUrl: value => value,
        updateSlotBadges() {},
        renderBetPanels() {},
        revealCup: cupIndex => revealedCups.push(cupIndex)
    });
    vm.runInContext(`${votingFunctions}\nthis.injectChatComment = injectChatComment;\nthis.parseVoteFromText = parseVoteFromText;`, context);

    assert.deepEqual(['un', 'deux', 'trois'].map(word => context.parseVoteFromText(word)), [1, 2, 3]);
    context.injectChatComment('autre_spectateur', '3', true);
    assert.deepEqual(revealedCups, [], 'un autre spectateur ne peut pas choisir à la place du donateur');

    context.injectChatComment('donateur', 'trois', true);
    assert.deepEqual(revealedCups, [0], 'le numéro correspond au gobelet portant le numéro après le mélange');
    assert.equal(state.roundBets.get('donateur').choice, 3);
    assert.match(status.textContent, /@donateur a choisi le gobelet 3/);
});

test('la révélation soulève le gobelet choisi, montre la bille et annonce victoire ou défaite', async () => {
    const revealFunction = extractFunction('async function revealCup(', '/**\n         * GESTION DES CLICS SUR LES GOBELETS');

    async function reveal(chosenCupIndex) {
        const lifted = [];
        const state = {
            phase: 'VOTING',
            ballCupIndex: 1,
            cupSlots: [0, 1, 2],
            wins: 0,
            losses: 0,
            settlingBets: false,
            roundBets: new Map(),
            voteUsers: new Map(),
            pendingBets: new Map()
        };
        const bannerTitle = { textContent: '' };
        const context = vm.createContext({
            state,
            btnShuffle: { disabled: false },
            bannerTitle,
            syncBallPosition() {},
            liftCup: (index, isLifted) => lifted.push([index, isLifted]),
            liftAllCups: isLifted => lifted.push(['all', isLifted]),
            audio: { playTap() {}, playWin() {}, playLose() {} },
            sleep: async () => {},
            launchConfetti() {},
            triggerDealerWink() {},
            pickWin: slot => `Gagné sous ${slot}`,
            pickTaunt: slot => `Perdu, la bille était sous ${slot}`,
            awardWinningBets: async () => {},
            scheduleNudge() {},
            renderBetPanels() {},
            saveGameState() {},
            window: { setTimeout() {} }
        });
        vm.runInContext(`${revealFunction}\nthis.revealCup = revealCup;`, context);
        await context.revealCup(chosenCupIndex);
        return { state, bannerTitle, lifted };
    }

    const win = await reveal(1);
    assert.equal(win.state.wins, 1);
    assert.equal(win.bannerTitle.textContent, 'Gagné sous 2');
    assert.ok(win.lifted.some(([index, lifted]) => index === 1 && lifted));
    assert.deepEqual(win.lifted.at(-1), ['all', true]);

    const loss = await reveal(0);
    assert.equal(loss.state.losses, 1);
    assert.equal(loss.bannerTitle.textContent, 'Perdu, la bille était sous 2');
    assert.ok(loss.lifted.some(([index, lifted]) => index === 0 && lifted));
    assert.deepEqual(loss.lifted.at(-1), ['all', true]);
});

test('la voix attend une contribution du live et annonce le pseudo avec le choix demandé', () => {
    const toSpokenFunction = gameScript.match(/        function toSpoken\(text\) \{[\s\S]*?\n        \}/)?.[0];
    const sayFunction = gameScript.match(/        function say\(text\) \{[\s\S]*?\n        \}/)?.[0];
    const incomingBetFunction = gameScript.match(/        function handleIncomingBet\([\s\S]*?\n        \}/)?.[0];
    assert.ok(toSpokenFunction && sayFunction && incomingBetFunction, 'les fonctions de voix et de mise sont présentes');

    const spoken = [];
    const context = vm.createContext({
        state: { hasLiveContribution: false },
        synth: { speak: utterance => spoken.push(utterance.text), cancel() {} },
        audio: { muted: false },
        mouthEl: { classList: { add() {}, remove() {} } },
        pickVoice: () => null,
        SpeechSynthesisUtterance: function (text) { this.text = text; },
        setTimeout: () => 1,
        clearTimeout() {},
        speaking: false,
        pendingText: null,
        voiceWatchdog: null
    });
    vm.runInContext(`${toSpokenFunction}\n${sayFunction}\nthis.say = say;`, context);

    context.say('Texte avant cadeau.');
    assert.equal(spoken.length, 0);
    context.state.hasLiveContribution = true;
    context.say('Yousef, tapez un, deux ou trois dans le chat après le mélange.');
    assert.deepEqual(spoken, ['Yousef, tapez un, deux ou trois dans le chat après le mélange.']);
    assert.match(incomingBetFunction, /if \(!isSimulation\)\s*\{\s*state\.hasLiveContribution = true;/);
    assert.match(incomingBetFunction, /tapez un, deux ou trois dans le chat après le mélange/);
});

test('le script du jeu est syntaxiquement valide', () => {
    assert.ok(gameScript);
    assert.doesNotThrow(() => new vm.Script(gameScript, { filename: 'bonneteau-urbain.js' }));
});
