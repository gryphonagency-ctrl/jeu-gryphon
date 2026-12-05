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

test('la voix attend un vrai cadeau et annonce le pseudo avec le choix demandé', () => {
    const toSpokenFunction = gameScript.match(/        function toSpoken\(text\) \{[\s\S]*?\n        \}/)?.[0];
    const sayFunction = gameScript.match(/        function say\(text\) \{[\s\S]*?\n        \}/)?.[0];
    const incomingGiftFunction = gameScript.match(/        function handleIncomingGift\([\s\S]*?\n        \}/)?.[0];
    assert.ok(toSpokenFunction && sayFunction && incomingGiftFunction, 'les fonctions de voix et de cadeau sont présentes');

    const spoken = [];
    const context = vm.createContext({
        state: { hasReceivedRealGift: false },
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
    context.state.hasReceivedRealGift = true;
    context.say('Yousef, tapez un, deux ou trois dans le chat.');
    assert.deepEqual(spoken, ['Yousef, tapez un, deux ou trois dans le chat.']);
    assert.match(incomingGiftFunction, /if \(!isSimulation\)\s*\{\s*state\.hasReceivedRealGift = true;/);
    assert.match(incomingGiftFunction, /tapez un, deux ou trois dans le chat/);
});

test('le script du jeu est syntaxiquement valide', () => {
    assert.ok(gameScript);
    assert.doesNotThrow(() => new vm.Script(gameScript, { filename: 'bonneteau-urbain.js' }));
});
