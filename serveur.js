const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');
const webPush = require('web-push');
const { createTikTokSession } = require('./tiktok-session');
const tiktokFreeGames = require('./tiktok-free-games');
const access = require('./access-control');
const {
    PUBLIC_PACHINKO_GAME_ID,
    PUBLIC_PACHINKO_RELAY_PATH,
    PublicPachinkoRelayGate
} = require('./public-pachinko-relay');
const paypal = require('./paypal');
const store = require('./account-store');
const dbSync = require('./db-sync');
const ttsVoices = require('./tts-voices');
const { createMediaAdmin } = require('./media-admin');
const faceAvatarRig = require('./avatar-face-tracker/face-avatar-rig');
const faceAvatarRelay = require('./face-avatar-relay');
const DeepFaceLiveRelay = require('./deepface-live-relay');

// Filet de sécurité : evite le plantage au demarrage si account-store.js / db-sync.js sont en retard sur ce fichier.
// Ces valeurs ne servent que lorsque la vraie fonction est absente.
for (const name of ['deleteFile', 'pushFile', 'startBackups']) {
    if (typeof dbSync[name] !== 'function') { console.warn(`[compat] db-sync.${name} absent : ignore`); dbSync[name] = () => {}; }
}
if (typeof store.lockCreatorGamesOnce !== 'function') {
    console.warn('[compat] account-store.lockCreatorGamesOnce absent : ignore');
    store.lockCreatorGamesOnce = () => false;
}
if (typeof store.getWalletBalance !== 'function') {
    console.warn('[compat] account-store.getWalletBalance absent : solde 0');
    store.getWalletBalance = () => 0;
}

const port = Number(process.env.PORT) || 3000;
const GAME_HTML_MAX_BYTES = 2 * 1024 * 1024;
const GAME_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_TREASURE_LAYOUT = Object.freeze({ x: 50, y: 82, width: 38, giftSize: 72 });
const DEFAULT_PROGRESS_OVERLAY_SETTINGS = Object.freeze({
    enabledLike: true,
    enabledSub: true,
    likeAvatarsEnabled: true,
    likeAvatarSize: 64,
    likeGoal: 50000,
    subGoal: 10,
    layout: Object.freeze({
        like: Object.freeze({ x: 5, y: 20, width: 42, height: 9 }),
        sub: Object.freeze({ x: 5, y: 32, width: 42, height: 9 })
    })
});
const DEFAULT_MACHINA_BACKGROUND_URL = 'https://media.giphy.com/media/v1.Y2lkPWVjZjA1ZTQ3Y3VyZzNwdHdrMDVkM2RnemJxNWFkYWl0cXFpaWUxeWtuZDZ0N3JjcCZlcD12MV9naWZzX3NlYXJjaCZjdD1n/xFHhDYm05cAOknxco6/giphy.gif';
const machinaBackgroundFile = path.join(store.getDataDirectory(), 'machina-background.json');
const adminDashboardWidgetIds = [
    'creators',
    'partner-access',
    'host-room',
    'homepage-notice',
    'paypal-link',
    'live-tts',
    'live-sessions',
    'game-image',
    'game-manage',
    'game-import',
    'game-favorites'
];
const configuredMaxTikTokSessions = Number(process.env.MAX_TIKTOK_SESSIONS);
const maxTikTokSessions = Number.isSafeInteger(configuredMaxTikTokSessions) &&
    configuredMaxTikTokSessions > 0 ? configuredMaxTikTokSessions : 25;
const expiredManualAccountsHandled = new Set();
const expiredSubscriptionAccountsHandled = new Set();
const ttsRequestWindows = new Map();
const TTS_REQUEST_WINDOW_MS = 60_000;
const TTS_REQUEST_LIMIT = 60;
const creatorTikTokDefaults = Object.freeze({ griffon: 'cityhunter698' });

function resolveCreatorTikTokUsername(owner, fallback = '') {
    const key = String(owner || '').trim().toLocaleLowerCase();
    const settingsUsername = store.getCreatorSettings(key).tiktokUsername;
    const candidates = [settingsUsername, fallback, creatorTikTokDefaults[key]];
    return candidates
        .map(username => String(username || '').trim().replace(/^@/, ''))
        .find(username => /^[a-zA-Z0-9._]{1,32}$/.test(username)) || '';
}

function resolveCreatorOverlayTikTokUsername(owner, fallback = '') {
    const key = String(owner || '').trim().toLocaleLowerCase();
    const settingsUsername = store.getCreatorSettings(key).tiktokUsername;
    const candidates = [settingsUsername, fallback, creatorTikTokDefaults[key]];
    return candidates
        .map(username => String(username || '').trim().replace(/^@/, ''))
        .find(username => /^[a-zA-Z0-9._]{1,32}$/.test(username)) || '';
}

function getTreasureOverlayTikTokUsername(owner) {
    const settings = store.getCreatorSettings(owner);
    return resolveCreatorOverlayTikTokUsername(
        owner,
        store.getAccountLiveTts(owner)?.username || settings.arcadeTreasureTikTokUsername
    );
}

const liveAlertTikTokUsername = resolveCreatorTikTokUsername(
    'griffon',
    process.env.LIVE_ALERT_TIKTOK_USERNAME || process.env.TIKTOK_USERNAME || 'cityhunter698'
);
const liveTikTokDiagnostics = process.env.LIVE_TIKTOK_DIAGNOSTICS === 'true';
const liveAlertVapidKeys = loadLiveAlertVapidKeys();
webPush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'https://jeu6boite.onrender.com',
    liveAlertVapidKeys.publicKey,
    liveAlertVapidKeys.privateKey
);

function loadLiveAlertVapidKeys() {
    const publicKey = process.env.VAPID_PUBLIC_KEY || '';
    const privateKey = process.env.VAPID_PRIVATE_KEY || '';
    if (Boolean(publicKey) !== Boolean(privateKey)) {
        throw new Error('VAPID_PUBLIC_KEY et VAPID_PRIVATE_KEY doivent être configurées ensemble.');
    }
    if (publicKey && privateKey) return { publicKey, privateKey };

    const keyFile = path.join(store.getDataDirectory(), 'live-alert-vapid.json');
    if (fs.existsSync(keyFile)) {
        const keys = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
        if (typeof keys.publicKey !== 'string' || typeof keys.privateKey !== 'string') {
            throw new Error(`Clés Web Push invalides dans ${keyFile}.`);
        }
        return keys;
    }
    const keys = webPush.generateVAPIDKeys();
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    const temporaryFile = `${keyFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify(keys), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporaryFile, keyFile);
    console.info('Clés Web Push générées et conservées dans le stockage des données.');
    return keys;
}
const gameFile = path.join(__dirname, 'pousoire.html');
const hangmanFile = path.join(__dirname, 'pendu.html');
const footballFile = path.join(__dirname, 'jeu-foot-tiktok.html');
const starsGameFile = path.join(__dirname, 'qui-veut-gagner-des-etoiles.html');
const footballImage = path.join(__dirname, 'ballon-foot-reel.jpg');
const coinPusherFile = path.join(__dirname, 'coin-pusher-tiktok.html');
const top3CoinPusherFile = path.join(__dirname, 'top-3-coin-pusher.html');
const astraPush3dFile = path.join(__dirname, 'coin-pusher-3d-preview.html');
const gryphonCoinPusher3dFile = path.join(__dirname, 'Gryphon_Agency_Coin_Pusher_3D(10).html');
const boboPusherFile = path.join(__dirname, 'bobo-pusher.html');
const coinPusherDuckFile = path.join(__dirname, 'coin-pusher-canard.html');
const coinPusher2dOldFile = path.join(__dirname, 'coin-pusher-tiktok-2d-ancien.html');
const footballV2File = path.join(__dirname, 'jeu-foot-tiktok (1).html');
const aquariumLiveFile = path.join(__dirname, 'aquarium-tiktok-live.html');
const petitTrotFile = path.join(__dirname, 'petits-chevaux-tiktok.html');
const petitsChevauxFile = path.join(__dirname, 'petits-chevaux.html');
const lunarInterstellarFile = path.join(__dirname, 'lunar-interstellar.html');
const wishLabFile = path.join(__dirname, 'wish-lab.html');
const balloonGameFile = path.join(__dirname, 'monde-du-ballon.html');
const montgolfieresTourFile = path.join(__dirname, 'montgolfieres-tour.html');
const plushGameFile = path.join(__dirname, 'peluches-mutantes.html');
const bottleGameFile = path.join(__dirname, 'bouteilles-colorees.html');
const dealGameFile = path.join(__dirname, 'a-prendre-ou-a-laisser.html');
const trueFalseGameFile = path.join(__dirname, 'vrai-ou-faux.html');
const marbleRaceGameFile = path.join(__dirname, 'course-de-billes.html');
const duckFishingGameFile = path.join(__dirname, 'peche-aux-canards.html');
const duckShootingGameFile = path.join(__dirname, 'tir-aux-canards-fou.html');
const circusWheelGameFile = path.join(__dirname, 'roue-du-cirque.html');
const marbleRaceControlFile = path.join(__dirname, 'course-de-billes-controle.html');
const mayaIslandDirectory = path.join(__dirname, 'maya-island');
const mayaIslandFile = path.join(mayaIslandDirectory, 'index.html');
const squidStormDirectory = path.join(__dirname, 'squid-storm');
const coinPusher2000Directory = path.join(__dirname, 'coin-pusher-2000');
const towerUpFile = path.join(__dirname, 'tower-up.html');
const mayaIslandScriptFile = path.join(mayaIslandDirectory, 'assets', 'index-D2suOsh3.js');
const mayaIslandStylesheetFile = path.join(mayaIslandDirectory, 'assets', 'index-B0kkXLGt.css');
const mayaIslandMapFile = path.join(mayaIslandDirectory, 'images', 'maya-island-clean.jpg');
const aquariumFishBossImage = path.join(__dirname, 'aquarium-fish-boss.png');
const sixBoxesScript = path.join(__dirname, 'gemini-code-1792321382503.js');
const gryphonPlinkoFile = path.join(__dirname, 'index.html');
const coffersGameFile = path.join(__dirname, 'index.html');
const plinkoFile = path.join(__dirname, 'plinko.html');
const gryphonImage = path.join(__dirname, 'griffon-gauche.jpg');
const gryphonSwordImage = path.join(__dirname, 'epee-fanfan-detouree.png');
const matterFile = path.join(__dirname, 'node_modules', 'matter-js', 'build', 'matter.min.js');
const homepageFile = path.join(__dirname, 'accueil.html');
const liveTtsFile = path.join(__dirname, 'live-tts.html');
const presenceScriptFile = path.join(__dirname, 'arcade-presence.js');
const arcadeStarsFile = path.join(__dirname, 'arcade-stars.js');
const freeGameSessionScriptFile = path.join(__dirname, 'free-game-session.js');
const freeGamesAdminScriptFile = path.join(__dirname, 'free-games-admin.js');
const retroFightFile = path.join(__dirname, 'combat-retro.html');
const ringRunFile = path.join(__dirname, 'course-anneaux.html');
const arenaGameFile = path.join(__dirname, 'tir-corde-goku.html');
const arenaAssets = {
    'three.min.js': 'text/javascript; charset=utf-8',
    'luffy-new.png': 'image/png', 'luffy-walk.png': 'image/png',
    'goku-3d.png': 'image/png', 'goku-idle.png': 'image/png', 'goku-walk2.png': 'image/png',
    'freezer-cut.png': 'image/png', 'freezer-walk.png': 'image/png',
    'beerus-cut.png': 'image/png', 'beerus-walk.png': 'image/png',
    'naruto-cut.png': 'image/png', 'naruto-walk.png': 'image/png',
    'sasuke-cut.png': 'image/png', 'sasuke-walk.png': 'image/png',
    'duel-luffy.png': 'image/png', 'duel-goku.png': 'image/png',
    'duel-goku-ssj.png': 'image/png', 'duel-goku-ssj-atk.png': 'image/png',
    'goku_hd.png': 'image/png', 'goku_ssj_hd.png': 'image/png', 'luffy_hd.png': 'image/png', 'luffy_rest_hd.png': 'image/png'
};
const protectedRoutes = new Set([
    '/combat-goku-luffy.html',
    '/combat-goku-luffy-assets/luffy.vrm',
    '/combat-goku-luffy-assets/goku.vrm',
    '/showdown-tiktok.html',
    '/super-mario-live.html',
    '/bingo-gryphon.html',
    '/puissance-4-tiktok.html',
    '/123-soleil-live.html',
    '/course-anneaux.html',
    '/combat-retro.html',
    '/arene-combattants.html',
    '/pousoire.html',
    '/pendu',
    '/pendu.html',
    '/coffres',
    '/coffres.html',
    '/coffre-incandescent.html',
    '/train-gemini.html',
    '/jeu-foot-tiktok.html',
    '/ambiance-stade-maximale.html',
    '/qui-veut-gagner-des-etoiles.html',
    '/escape-bunker.html',
    '/defi-des-questions.html',
    '/inedexd.html',
    '/gemini-code-1792321382503.js',
    '/coin-pusher-tiktok.html',
    '/carte-pusher.html',
    '/top-3-coin-pusher.html',
    '/coin-pusher-3d-preview.html',
    '/gryphon-agency-coin-pusher-3d.html',
    '/coin-pusher-2000.html',
    '/pousse-pieces-arcade-nouveau.html',
    '/bobo-pusher.html',
    '/coin-pusher-canard.html',
    '/coin-pusher-tiktok-2d-ancien.html',
    '/jeu-foot-tiktok-v2.html',
    '/live-foot-interactif-stadium.html',
    '/aquarium-tiktok-live.html',
    '/quartier-des-veilleurs.html',
    '/peche-en-mer.html',
    '/ile-au-tresor.html',
    '/course-karts.html',
    '/petits-chevaux-tiktok.html',
    '/petits-chevaux.html',
    '/lunar-interstellar.html',
    '/monopoly-royal-tiktok-live.html',
    '/wish-lab.html',
    '/bataille-des-planetes.html',
    '/maya-island.html',
    '/monde-du-ballon.html',
    '/montgolfieres-tour.html',
    '/peluches-mutantes.html',
    '/noyau-des-abysses.html',
    '/machine-cadeaux.html',
    '/machine_cadeaux_atelier_d_horlogerie_royale.html',
    '/machina-cadeau-circulaire.html',
    '/machine-a-pinces.html',
    '/memoire-du-cirque.html',
    '/lancer-de-cerceaux.html',
    '/lion-temple-maya.html',
    '/mots-associes.html',
    '/mot-du-live.html',
    '/dessiner-cest-gagne.html',
    '/squid-storm.html',
    '/tower-up.html',
    '/tir-a-la-corde.html',
    '/tir_a_la_corde_tiktok_realiste.html',
    '/stand_piscine_de_ballons_en_pagaille.html',
    '/gryphon-agency-live-tiktok-3d.html',
    '/pont-de-verre.html',
    '/morpion_live.html',
    '/flipper-neon.html',
    '/gryphon-blackjack.html',
    '/telepusher.html',
    '/machine-pusher.html',
    '/clowns-tomates.html',
    '/bouteilles-colorees.html',
    '/a-prendre-ou-a-laisser.html',
    '/vrai-ou-faux.html',
    '/course-de-billes.html',
    '/billes-tour.html',
    '/peche-aux-canards.html',
    '/tir-aux-canards-fou.html',
    '/roue-du-cirque.html',
    '/roue-de-la-fortune-tiktok.html',
    '/juste-prix.html',
    '/multirou.html',
    '/araignee.html',
    '/rallye-neon.html',
    '/apex-formula.html',
    '/city-hunter-tiktok.html',
    '/pokefight-live.html',
    '/grand-prix-pokemon.html',
    '/course-de-billes-controle.html',
    '/gryphon-plinko',
    '/index.html',
    '/plinko.html',
    '/pachinko-live.html',
    '/live-photo-printer-studio.html',
    '/live-photo-printer-studio-realiste.html',
    '/gryphon-zombie.html',
    '/gryphon-box.html',
    '/bonneteau-urbain.html',
    '/zombie-unter.html',
    '/aegis-city-meteorites.html',
    '/le-rat-mutant.html',
    '/griffon-gauche.jpg',
    '/donut.jpg',
    '/epee-fanfan-detouree.png',
    '/aquarium-fish-boss.png',
    '/ballon-foot-reel.jpg'
]);
// Jeux d'essai ouverts à tous, sans compte ni abonnement.
const freeTrialRoutes = new Set([
    '/course-anneaux.html',
    '/combat-retro.html',
    '/pendu',
    '/pendu.html',
    '/mots-associes.html',
    '/mot-du-live.html',
    '/dessiner-cest-gagne.html',
    '/qui-veut-gagner-des-etoiles.html',
    '/lion-temple-maya.html',
    '/petits-chevaux-tiktok.html',
    '/petits-chevaux.html',
    '/lunar-interstellar.html',
    '/monopoly-royal-tiktok-live.html',
    '/jeu-foot-tiktok.html',
    '/ambiance-stade-maximale.html',
    '/super-mario-live.html',
    '/course-de-billes.html',
    '/billes-tour.html',
    '/course-de-billes-controle.html',
    '/flipper-neon.html',
    '/gryphon-blackjack.html',
    '/telepusher.html',
    '/grand-prix-pokemon.html',
    '/pachinko-live.html',
    '/live-photo-printer-studio.html',
    '/aegis-city-meteorites.html',
    '/roue-de-la-fortune-tiktok.html',
    '/bouteilles-colorees.html',
    '/coin-pusher-tiktok.html',
    '/griffon-gauche.jpg'
]);
const fixedGameImageIds = new Set([
    '/qui-veut-gagner-des-etoiles.html',
    '/quartier-des-veilleurs.html',
    '/apex-formula.html',
    '/pokefight-live.html',
    '/grand-prix-pokemon.html',
    '/live-foot-interactif-stadium.html',
    '/petits-chevaux.html',
    '/gryphon-zombie.html',
    '/lunar-interstellar.html',
    '/aegis-city-meteorites.html',
    '/le-rat-mutant.html',
]);
store.lockCreatorGamesOnce('gryphon.games', ['/pendu.html', '/plinko.html'], '/lock-gryphon.games-2026-10-27');
store.grantGameAccessToExistingCreators('/monde-du-ballon.html');
store.grantGameAccessToExistingCreators('/montgolfieres-tour.html');
store.grantGameAccessToExistingCreators('/qui-veut-gagner-des-etoiles.html');
store.grantGameAccessToExistingCreators('/escape-bunker.html');
store.grantGameAccessToExistingCreators('/defi-des-questions.html');
store.grantGameAccessToExistingCreators('/coin-pusher-3d-preview.html');
store.grantGameAccessToExistingCreators('/gryphon-agency-coin-pusher-3d.html');
store.grantGameAccessToExistingCreators('/coin-pusher-tiktok.html');
store.grantGameAccessToExistingCreators('/carte-pusher.html');
store.grantGameAccessToExistingCreators('/top-3-coin-pusher.html');
store.grantGameAccessToExistingCreators('/bobo-pusher.html');
store.grantGameAccessToExistingCreators('/coin-pusher-2000.html');
store.grantGameAccessToExistingCreators('/coin-pusher-canard.html');
store.grantGameAccessToExistingCreators('/coin-pusher-tiktok-2d-ancien.html');
store.grantGameAccessToExistingCreators('/jeu-foot-tiktok-v2.html');
store.grantGameAccessToExistingCreators('/ambiance-stade-maximale.html');
store.grantGameAccessToExistingCreators('/live-foot-interactif-stadium.html');
store.grantGameAccessToExistingCreators('/peluches-mutantes.html');
store.grantGameAccessToExistingCreators('/noyau-des-abysses.html');
store.grantGameAccessToExistingCreators('/machine-cadeaux.html');
store.grantGameAccessToExistingCreators('/machine_cadeaux_atelier_d_horlogerie_royale.html');
store.grantGameAccessToExistingCreators('/machina-cadeau-circulaire.html');
store.grantGameAccessToExistingCreators('/machine-a-pinces.html');
store.grantGameAccessToExistingCreators('/memoire-du-cirque.html');
store.grantGameAccessToExistingCreators('/lancer-de-cerceaux.html');
store.grantGameAccessToExistingCreators('/lion-temple-maya.html');
store.grantGameAccessToExistingCreators('/mots-associes.html');
store.grantGameAccessToExistingCreators('/mot-du-live.html');
store.grantGameAccessToExistingCreators('/dessiner-cest-gagne.html');
store.grantGameAccessToExistingCreators('/flipper-neon.html');
store.grantGameAccessToExistingCreators('/gryphon-blackjack.html');
store.grantGameAccessToExistingCreators('/telepusher.html');
store.grantGameAccessToExistingCreators('/machine-pusher.html');
store.grantGameAccessToExistingCreators('/peche-en-mer.html');
store.grantGameAccessToExistingCreators('/ile-au-tresor.html');
store.grantGameAccessToExistingCreators('/course-karts.html');
store.grantGameAccessToExistingCreators('/maya-island.html');
store.grantGameAccessToExistingCreators('/bouteilles-colorees.html');
store.grantGameAccessToExistingCreators('/a-prendre-ou-a-laisser.html');
store.grantGameAccessToExistingCreators('/vrai-ou-faux.html');
store.grantGameAccessToExistingCreators('/course-de-billes.html');
store.grantGameAccessToExistingCreators('/billes-tour.html');
store.grantGameAccessToExistingCreators('/peche-aux-canards.html');
store.grantGameAccessToExistingCreators('/tir-aux-canards-fou.html');
store.grantGameAccessToExistingCreators('/roue-du-cirque.html');
store.grantGameAccessToExistingCreators('/roue-de-la-fortune-tiktok.html');
store.grantGameAccessToExistingCreators('/juste-prix.html');
store.grantGameAccessToExistingCreators('/multirou.html');
store.grantGameAccessToExistingCreators('/squid-storm.html');
store.grantGameAccessToExistingCreators('/tower-up.html');
store.grantGameAccessToExistingCreators('/tir-a-la-corde.html');
store.grantGameAccessToExistingCreators('/pont-de-verre.html');
store.grantGameAccessToExistingCreators('/arene-combattants.html');
store.grantGameAccessToExistingCreators('/combat-retro.html');
store.grantGameAccessToExistingCreators('/course-anneaux.html');
store.grantGameAccessToExistingCreators('/bingo-gryphon.html');
store.grantGameAccessToExistingCreators('/puissance-4-tiktok.html');
store.grantGameAccessToExistingCreators('/123-soleil-live.html');
store.grantGameAccessToExistingCreators('/combat-goku-luffy.html');
store.grantGameAccessToExistingCreators('/super-mario-live.html');
store.grantGameAccessToExistingCreators('/showdown-tiktok.html');
store.grantGameAccessToExistingCreators('/quartier-des-veilleurs.html');
store.grantGameAccessToExistingCreators('/araignee.html');
store.grantGameAccessToExistingCreators('/rallye-neon.html');
store.grantGameAccessToExistingCreators('/apex-formula.html');
store.grantGameAccessToExistingCreators('/city-hunter-tiktok.html');
store.grantGameAccessToExistingCreators('/pokefight-live.html');
store.grantGameAccessToExistingCreators('/grand-prix-pokemon.html');
store.grantGameAccessToExistingCreators('/coffre-incandescent.html');
store.grantGameAccessToExistingCreators('/train-gemini.html');
store.grantGameAccessToExistingCreators('/pachinko-live.html');
store.grantGameAccessToExistingCreators('/live-photo-printer-studio.html');
store.grantGameAccessToExistingCreators('/live-photo-printer-studio-realiste.html');
store.grantGameAccessToExistingCreators('/gryphon-zombie.html');
store.grantGameAccessToExistingCreators('/gryphon-box.html');
store.grantGameAccessToExistingCreators('/bonneteau-urbain.html');
store.grantGameAccessToExistingCreators('/zombie-unter.html');
store.grantGameAccessToExistingCreators('/aegis-city-meteorites.html');
store.grantGameAccessToExistingCreators('/le-rat-mutant.html');
store.grantGameAccessToExistingCreators('/petits-chevaux.html');
store.grantGameAccessToExistingCreators('/lunar-interstellar.html');
store.grantGameAccessToExistingCreators('/monopoly-royal-tiktok-live.html');
store.grantGameAccessToExistingCreators('/tir_a_la_corde_tiktok_realiste.html');
store.grantGameAccessToExistingCreators('/stand_piscine_de_ballons_en_pagaille.html');
store.grantGameAccessToExistingCreators('/gryphon-agency-live-tiktok-3d.html');
store.grantGameAccessToExistingCreators('/morpion_live.html');
const staticGameTitles = {
    '/combat-goku-luffy.html': 'Luffy contre Goku',
    '/showdown-tiktok.html': 'Showdown A vs B',
    '/super-mario-live.html': 'Mario',
    '/bingo-gryphon.html': 'Bingo Gryphon',
    '/puissance-4-tiktok.html': 'Puissance 4 · TikTok Live',
    '/123-soleil-live.html': '1, 2, 3 Soleil LIVE',
    '/course-anneaux.html': 'Nouvelle version de Sonic',
    '/combat-retro.html': 'Combat Rétro Arcade',
    '/arene-combattants.html': 'L’Arène des Combattants TikTok',
    '/pousoire.html': 'Table à pièces',
    '/pendu.html': 'Le Pendu',
    '/plinko.html': 'Gryphon Plinko',
    '/pachinko-live.html': 'Pachinko Live',
    '/live-photo-printer-studio.html': 'Live Photo Printer Studio',
    '/live-photo-printer-studio-realiste.html': 'Live Photo Printer Studio réaliste',
    '/gryphon-zombie.html': 'GRYPHON ZOMBIE',
    '/gryphon-box.html': 'Gryphon Box',
    '/bonneteau-urbain.html': 'Bonneteau Urbain · TikTok Live',
    '/zombie-unter.html': 'Zombie Unter',
    '/aegis-city-meteorites.html': 'Aegis City — Pluie de Météorites',
    '/roue-de-la-fortune-tiktok.html': 'La Roue de la Fortune',
    '/juste-prix.html': 'Le Juste Prix',
    '/le-rat-mutant.html': 'Le Rat Mutant',
    '/aquarium-tiktok-live.html': 'Aquarium Live',
    '/quartier-des-veilleurs.html': 'Le Quartier des Veilleurs',
    '/coin-pusher-tiktok.html': 'Pousse les monstres',
    '/carte-pusher.html': 'Carte Pusher',
    '/top-3-coin-pusher.html': 'Top 3 Coin Pusher',
    '/coin-pusher-2000.html': 'Coin Pusher 2000',
    '/coin-pusher-3d-preview.html': 'Astra-Push Réacteur',
    '/gryphon-agency-coin-pusher-3d.html': 'Gryphon Agency Coin Pusher 3D',
    '/pousse-pieces-arcade-nouveau.html': 'Bobo Pusher',
    '/bobo-pusher.html': 'Bobo Pusher',
    '/coin-pusher-canard.html': 'Queen Pusher Canard',
    '/jeu-foot-tiktok.html': 'Le Coup de Pied',
    '/ambiance-stade-maximale.html': 'Ambiance Stade Maximale',
    '/coin-pusher-tiktok-2d-ancien.html': 'Coin Pusher 2D (ancien)',
    '/jeu-foot-tiktok-v2.html': 'Le Coup de Pied (v2)',
    '/live-foot-interactif-stadium.html': 'Live Foot Interactif — Stadium Edition',
    '/qui-veut-gagner-des-etoiles.html': 'Qui veut gagner des étoiles ?',
    '/escape-bunker.html': 'Escape Bunker : Protocole Oméga',
    '/defi-des-questions.html': 'Le Défi des Questions',
    '/petits-chevaux-tiktok.html': 'Petit Trot',
    '/petits-chevaux.html': 'Petits chevaux',
    '/lunar-interstellar.html': 'Lunar Interstellar',
    '/monopoly-royal-tiktok-live.html': 'Monopoly Royal · TikTok Live',
    '/wish-lab.html': 'Wish Lab',
    '/bataille-des-planetes.html': 'Bataille des planètes',
    '/maya-island.html': 'Maya Island',
    '/monde-du-ballon.html': 'Le Monde du Ballon — Double partie',
    '/montgolfieres-tour.html': 'Montgolfières Tour',
    '/peluches-mutantes.html': 'Le Jeu des Peluches Mutantes',
    '/noyau-des-abysses.html': 'Le Noyau des Abysses',
    '/machine-cadeaux.html': 'Machine à Cadeaux',
    '/machine_cadeaux_atelier_d_horlogerie_royale.html': 'Atelier d’Horlogerie Royale',
    '/machina-cadeau-circulaire.html': 'Machina Cadeau circulaire',
    '/machine-a-pinces.html': 'Machine à Pinces',
    '/memoire-du-cirque.html': 'Mémoire du Cirque',
    '/lancer-de-cerceaux.html': 'Lancer de Cerceaux',
    '/lion-temple-maya.html': 'Lion dans la Savane',
    '/mots-associes.html': 'Mots Associés',
    '/mot-du-live.html': 'Le Mot du Live',
    '/dessiner-cest-gagne.html': 'Dessiner, c’est gagné ! — Live TikTok',
    '/flipper-neon.html': 'Flipper Néon',
    '/gryphon-blackjack.html': 'Gryphon Blackjack',
    '/telepusher.html': 'A, ma télépusher',
    '/machine-pusher.html': 'Machine Pusher',
    '/clowns-tomates.html': 'Les Clowns et les Tomates',
    '/peche-en-mer.html': 'Pêche en mer',
    '/ile-au-tresor.html': 'L\'Île au Trésor',
    '/course-karts.html': 'Course de karts Live',
    '/bouteilles-colorees.html': 'Le Jeu des Bouteilles Colorées',
    '/a-prendre-ou-a-laisser.html': 'À prendre ou à laisser',
    '/vrai-ou-faux.html': 'Vrai ou Faux',
    '/course-de-billes.html': 'Course de Billes',
    '/billes-tour.html': 'Billes Tour',
    '/peche-aux-canards.html': 'Pêche aux Canards',
    '/tir-aux-canards-fou.html': 'Tir aux Canards Fou',
    '/roue-du-cirque.html': 'La Roue du Cirque',
    '/multirou.html': 'Le Multirou',
    '/araignee.html': 'Araignée Cybernétique',
    '/rallye-neon.html': 'Rallye Néon',
    '/apex-formula.html': 'Apex Formula',
    '/city-hunter-tiktok.html': 'City Hunter — TikTok Live Battle',
    '/pokefight-live.html': 'PokéFight x TikTok Live',
    '/grand-prix-pokemon.html': 'Grand Prix Poké',
    '/coffre-incandescent.html': 'Le Coffre Incandescent',
    '/train-gemini.html': 'Train Gemini',
    '/squid-storm.html': 'SQUID STORM',
    '/tower-up.html': 'Tower Up — La tour du LIVE',
    '/tir-a-la-corde.html': 'Tir à la corde — Griffon Arcade',
    '/tir_a_la_corde_tiktok_realiste.html': 'Tir à la Corde — Stand de Fête Foraine',
    '/stand_piscine_de_ballons_en_pagaille.html': 'Stand Piscine de Ballons',
    '/gryphon-agency-live-tiktok-3d.html': 'Gryphon Agency — Ballon 3D LIVE',
    '/morpion_live.html': 'Morpion Live',
    '/pont-de-verre.html': 'Le Pont de Verre — Griffon Arcade',
    '/coffres': 'Les Coffres',
    '/inedexd.html': 'Six Boîtes'
};
const gameRouteIds = new Map([
    ['/combat-goku-luffy.html', '/combat-goku-luffy.html'],
    ['/combat-goku-luffy-assets/luffy.vrm', '/combat-goku-luffy.html'],
    ['/combat-goku-luffy-assets/goku.vrm', '/combat-goku-luffy.html'],
    ['/showdown-tiktok.html', '/showdown-tiktok.html'],
    ['/super-mario-live.html', '/super-mario-live.html'],
    ['/bingo-gryphon.html', '/bingo-gryphon.html'],
    ['/puissance-4-tiktok.html', '/puissance-4-tiktok.html'],
    ['/123-soleil-live.html', '/123-soleil-live.html'],
    ['/course-anneaux.html', '/course-anneaux.html'],
    ['/combat-retro.html', '/combat-retro.html'],
    ['/arene-combattants.html', '/arene-combattants.html'],
    ['/pousoire.html', '/pousoire.html'],
    ['/pendu', '/pendu.html'],
    ['/pendu.html', '/pendu.html'],
    ['/plinko.html', '/plinko.html'],
    ['/pachinko-live.html', '/pachinko-live.html'],
    ['/live-photo-printer-studio.html', '/live-photo-printer-studio.html'],
    ['/live-photo-printer-studio-realiste.html', '/live-photo-printer-studio-realiste.html'],
    ['/gryphon-zombie.html', '/gryphon-zombie.html'],
    ['/gryphon-box.html', '/gryphon-box.html'],
    ['/bonneteau-urbain.html', '/bonneteau-urbain.html'],
    ['/zombie-unter.html', '/zombie-unter.html'],
    ['/aegis-city-meteorites.html', '/aegis-city-meteorites.html'],
    ['/roue-de-la-fortune-tiktok.html', '/roue-de-la-fortune-tiktok.html'],
    ['/juste-prix.html', '/juste-prix.html'],
    ['/le-rat-mutant.html', '/le-rat-mutant.html'],
    ['/aquarium-tiktok-live.html', '/aquarium-tiktok-live.html'],
    ['/quartier-des-veilleurs.html', '/quartier-des-veilleurs.html'],
    ['/coin-pusher-tiktok.html', '/coin-pusher-tiktok.html'],
    ['/carte-pusher.html', '/carte-pusher.html'],
    ['/top-3-coin-pusher.html', '/top-3-coin-pusher.html'],
    ['/coin-pusher-2000.html', '/coin-pusher-2000.html'],
    ['/coin-pusher-3d-preview.html', '/coin-pusher-3d-preview.html'],
    ['/gryphon-agency-coin-pusher-3d.html', '/gryphon-agency-coin-pusher-3d.html'],
    ['/bobo-pusher.html', '/bobo-pusher.html'],
    ['/pousse-pieces-arcade-nouveau.html', '/bobo-pusher.html'],
    ['/coin-pusher-canard.html', '/coin-pusher-canard.html'],
    ['/jeu-foot-tiktok.html', '/jeu-foot-tiktok.html'],
    ['/ambiance-stade-maximale.html', '/ambiance-stade-maximale.html'],
    ['/coin-pusher-tiktok-2d-ancien.html', '/coin-pusher-tiktok-2d-ancien.html'],
    ['/jeu-foot-tiktok-v2.html', '/jeu-foot-tiktok-v2.html'],
    ['/live-foot-interactif-stadium.html', '/live-foot-interactif-stadium.html'],
    ['/qui-veut-gagner-des-etoiles.html', '/qui-veut-gagner-des-etoiles.html'],
    ['/escape-bunker.html', '/escape-bunker.html'],
    ['/defi-des-questions.html', '/defi-des-questions.html'],
    ['/petits-chevaux-tiktok.html', '/petits-chevaux-tiktok.html'],
    ['/petits-chevaux.html', '/petits-chevaux.html'],
    ['/lunar-interstellar.html', '/lunar-interstellar.html'],
    ['/monopoly-royal-tiktok-live.html', '/monopoly-royal-tiktok-live.html'],
    ['/bataille-des-planetes.html', '/bataille-des-planetes.html'],
    ['/maya-island.html', '/maya-island.html'],
    ['/monde-du-ballon.html', '/monde-du-ballon.html'],
    ['/montgolfieres-tour.html', '/montgolfieres-tour.html'],
    ['/peluches-mutantes.html', '/peluches-mutantes.html'],
    ['/noyau-des-abysses.html', '/noyau-des-abysses.html'],
    ['/machine-cadeaux.html', '/machine-cadeaux.html'],
    ['/machine_cadeaux_atelier_d_horlogerie_royale.html', '/machine_cadeaux_atelier_d_horlogerie_royale.html'],
    ['/machina-cadeau-circulaire.html', '/machina-cadeau-circulaire.html'],
    ['/machine-a-pinces.html', '/machine-a-pinces.html'],
    ['/memoire-du-cirque.html', '/memoire-du-cirque.html'],
    ['/lancer-de-cerceaux.html', '/lancer-de-cerceaux.html'],
    ['/lion-temple-maya.html', '/lion-temple-maya.html'],
    ['/mots-associes.html', '/mots-associes.html'],
    ['/mot-du-live.html', '/mot-du-live.html'],
    ['/dessiner-cest-gagne.html', '/dessiner-cest-gagne.html'],
    ['/flipper-neon.html', '/flipper-neon.html'],
    ['/gryphon-blackjack.html', '/gryphon-blackjack.html'],
    ['/telepusher.html', '/telepusher.html'],
    ['/machine-pusher.html', '/machine-pusher.html'],
    ['/clowns-tomates.html', '/clowns-tomates.html'],
    ['/peche-en-mer.html', '/peche-en-mer.html'],
    ['/ile-au-tresor.html', '/ile-au-tresor.html'],
    ['/course-karts.html', '/course-karts.html'],
    ['/bouteilles-colorees.html', '/bouteilles-colorees.html'],
    ['/a-prendre-ou-a-laisser.html', '/a-prendre-ou-a-laisser.html'],
    ['/vrai-ou-faux.html', '/vrai-ou-faux.html'],
    ['/course-de-billes.html', '/course-de-billes.html'],
    ['/billes-tour.html', '/billes-tour.html'],
    ['/peche-aux-canards.html', '/peche-aux-canards.html'],
    ['/tir-aux-canards-fou.html', '/tir-aux-canards-fou.html'],
    ['/squid-storm.html', '/squid-storm.html'],
    ['/tower-up.html', '/tower-up.html'],
    ['/tir-a-la-corde.html', '/tir-a-la-corde.html'],
    ['/tir_a_la_corde_tiktok_realiste.html', '/tir_a_la_corde_tiktok_realiste.html'],
    ['/stand_piscine_de_ballons_en_pagaille.html', '/stand_piscine_de_ballons_en_pagaille.html'],
    ['/gryphon-agency-live-tiktok-3d.html', '/gryphon-agency-live-tiktok-3d.html'],
    ['/morpion_live.html', '/morpion_live.html'],
    ['/pont-de-verre.html', '/pont-de-verre.html'],
    ['/roue-du-cirque.html', '/roue-du-cirque.html'],
    ['/multirou.html', '/multirou.html'],
    ['/araignee.html', '/araignee.html'],
    ['/rallye-neon.html', '/rallye-neon.html'],
    ['/apex-formula.html', '/apex-formula.html'],
    ['/city-hunter-tiktok.html', '/city-hunter-tiktok.html'],
    ['/pokefight-live.html', '/pokefight-live.html'],
    ['/grand-prix-pokemon.html', '/grand-prix-pokemon.html'],
    ['/coffre-incandescent.html', '/coffre-incandescent.html'],
    ['/train-gemini.html', '/train-gemini.html'],
    ['/wish-lab.html', '/wish-lab.html'],
    ['/coffres', '/coffres'],
    ['/coffres.html', '/coffres'],
    ['/gryphon-plinko', '/coffres'],
    ['/index.html', '/coffres'],
    ['/inedexd.html', '/inedexd.html']
]);
const staticGameIds = [...new Set(gameRouteIds.values())];
const apexFormulaAssetsDirectory = path.join(__dirname, 'apex-formula', 'assets');
const apexFormulaAssetRoutes = fs.readdirSync(apexFormulaAssetsDirectory, { withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => [
        `/apex-formula/assets/${entry.name}`,
        [
            path.join(apexFormulaAssetsDirectory, entry.name),
            entry.name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream'
        ]
    ]);
const defaultHomepageNotice = Object.freeze({
    label: 'Nouveautés de l’arcade',
    text: 'Bienvenue dans l’univers de Griffon Arcade 🐉🎮 Découvrez nos jeux déjà disponibles : de nouvelles aventures arrivent bientôt ! 🚀 Une idée de jeu à créer ensemble ? Écrivez-moi en privé sur Snapchat 💬 L’abonnement inclut aussi le TTS : faites lire gratuitement tous vos commentaires en direct et donnez vie à vos lives 🎙️✨',
    fontSize: 11,
    widthPercent: 100,
    placement: 'hero'
});
const applicationPresence = new Map();
const PRESENCE_EXPIRY_MS = 60 * 1000;

function invalidAdminInput(message) {
    const error = new Error(message);
    error.statusCode = 400;
    return error;
}

function normalizePaypalLink(value) {
    const input = typeof value === 'string' ? value.trim() : '';
    if (!input) return null;
    if (input.length > 2048) throw invalidAdminInput('Le lien PayPal est trop long.');
    let url;
    try {
        url = new URL(input);
    } catch {
        throw invalidAdminInput('Saisis une adresse PayPal valide en HTTPS.');
    }
    const allowedHosts = new Set(['paypal.com', 'www.paypal.com', 'paypal.me', 'www.paypal.me']);
    if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname.toLowerCase()) ||
        url.username || url.password || url.pathname === '/') {
        throw invalidAdminInput('Le lien doit être une adresse HTTPS PayPal personnelle ou de paiement.');
    }
    return url.href;
}

function canUseCreatorTts(username) {
    return access.canUseCreatorService(username, 'tts');
}

function consumeTtsRequestBudget(key) {
    const now = Date.now();
    let window = ttsRequestWindows.get(key);
    if (!window || now - window.startedAt >= TTS_REQUEST_WINDOW_MS) {
        window = { startedAt: now, count: 0 };
        ttsRequestWindows.set(key, window);
    }
    if (window.count >= TTS_REQUEST_LIMIT) return false;
    window.count += 1;
    if (ttsRequestWindows.size > 1000) {
        for (const [owner, activeWindow] of ttsRequestWindows) {
            if (now - activeWindow.startedAt >= TTS_REQUEST_WINDOW_MS) ttsRequestWindows.delete(owner);
        }
    }
    return true;
}

function canUseCreatorOverlay(username) {
    return Boolean(username && canUseCreatorTts(username) &&
        !store.isAccountTtsLinkRevoked(username));
}

function hasTreasureOverlayAccess(username) {
    return canUseCreatorOverlay(username);
}

function getProgressOverlaySettings(owner) {
    const saved = store.getCreatorSettings(owner).progressOverlay || {};
    const layout = saved.layout || {};
    return {
        enabledLike: saved.enabledLike !== false,
        enabledSub: saved.enabledSub !== false,
        likeAvatarsEnabled: saved.likeAvatarsEnabled !== false,
        likeAvatarSize: Number.isSafeInteger(saved.likeAvatarSize) &&
            saved.likeAvatarSize >= 24 && saved.likeAvatarSize <= 160
            ? saved.likeAvatarSize
            : DEFAULT_PROGRESS_OVERLAY_SETTINGS.likeAvatarSize,
        likeGoal: Number.isSafeInteger(saved.likeGoal) && saved.likeGoal > 0
            ? saved.likeGoal
            : DEFAULT_PROGRESS_OVERLAY_SETTINGS.likeGoal,
        subGoal: Number.isSafeInteger(saved.subGoal) && saved.subGoal > 0
            ? saved.subGoal
            : DEFAULT_PROGRESS_OVERLAY_SETTINGS.subGoal,
        layout: {
            like: { ...DEFAULT_PROGRESS_OVERLAY_SETTINGS.layout.like, ...(layout.like || {}) },
            sub: { ...DEFAULT_PROGRESS_OVERLAY_SETTINGS.layout.sub, ...(layout.sub || {}) }
        }
    };
}

function normalizeProgressOverlaySettings(settings, current) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw invalidAdminInput('Les réglages des objectifs sont invalides.');
    }
    const merged = {
        ...current,
        ...settings,
        layout: settings.layout === undefined ? current.layout : settings.layout
    };
    if (typeof merged.enabledLike !== 'boolean' || typeof merged.enabledSub !== 'boolean' ||
        typeof merged.likeAvatarsEnabled !== 'boolean' ||
        !Number.isSafeInteger(merged.likeAvatarSize) ||
        merged.likeAvatarSize < 24 || merged.likeAvatarSize > 160 ||
        !Number.isSafeInteger(merged.likeGoal) || merged.likeGoal < 1 || merged.likeGoal > 1000000000 ||
        !Number.isSafeInteger(merged.subGoal) || merged.subGoal < 1 || merged.subGoal > 1000000 ||
        !merged.layout || typeof merged.layout !== 'object' || Array.isArray(merged.layout)) {
        throw invalidAdminInput('Vérifie les objectifs et leur activation.');
    }
    const normalizedLayout = {};
    for (const key of ['like', 'sub']) {
        const item = merged.layout[key];
        if (!item || !Number.isFinite(item.x) || item.x < 0 || item.x > 100 ||
            !Number.isFinite(item.y) || item.y < 0 || item.y > 100 ||
            !Number.isFinite(item.width) || item.width < 12 || item.width > 90 ||
            !Number.isFinite(item.height) || item.height < 5 || item.height > 40) {
            throw invalidAdminInput('La position ou la taille des barres est invalide.');
        }
        normalizedLayout[key] = {
            x: Math.round(item.x * 10) / 10,
            y: Math.round(item.y * 10) / 10,
            width: Math.round(item.width * 10) / 10,
            height: Math.round(item.height * 10) / 10
        };
    }
    return { ...merged, layout: normalizedLayout };
}

function isManualAccountExpired(account, now = Date.now()) {
    if (account?.accessMode !== 'MANUAL' || account.accessExpiresAt === undefined) return false;
    if (access.hasActiveSubscription(account, now)) return false;
    const expiresAt = Date.parse(account.accessExpiresAt);
    return !Number.isFinite(expiresAt) || expiresAt <= now;
}

function canUseCreatorRoom(username) {
    if (access.isAdminUser(username)) return true;
    const account = store.getAccount(username);
    if (isManualAccountExpired(account)) return false;
    return account?.accessMode === 'MANUAL' ||
        access.hasConfiguredUser(username) ||
        access.hasActiveSubscription(account);
}

function canManageCreatorAccess(username) {
    const account = store.getAccount(username);
    if (isManualAccountExpired(account)) return false;
    return account?.accessMode === 'MANUAL' ||
        access.hasConfiguredUser(username) ||
        access.hasActiveSubscription(account);
}

function getCreatorRoomNumber(username) {
    const settings = store.getCreatorSettings(username);
    if (!settings.roomNumber || settings.roomRevoked || store.isCreatorRemoved(username) ||
        store.isUserRevoked(username)) return null;
    return canUseCreatorRoom(username) ? settings.roomNumber : null;
}

function getGameCatalog(data = store.getGameCatalogData(staticGameIds)) {
    const hiddenGames = new Set(data.hiddenGames);
    const storedGames = data.games;
    const builtInGames = staticGameIds.map(id => {
        const metadata = storedGames.find(game => game.id === id && !game.uploaded);
        return {
            id,
            title: metadata?.title || staticGameTitles[id],
            href: id,
            hidden: hiddenGames.has(id),
            uploaded: false
        };
    });
    const uploadedGames = storedGames.filter(game => game.uploaded).map(game => ({
        id: game.id,
        title: game.title,
        href: `/uploaded-games/${game.id}`,
        hidden: hiddenGames.has(game.id),
        uploaded: true
    }));
    return [...builtInGames, ...uploadedGames];
}

function getPublicTikTokProfile(player) {
    return {
        playerId: player.id,
        username: player.username,
        uniqueId: player.uniqueId,
        nickname: player.nickname,
        avatarUrl: player.avatarKey ? `/api/tiktok-avatars/${player.avatarKey}` : ''
    };
}

function getPublicTikTokPlayer(player, owner) {
    return {
        ...getPublicTikTokProfile(player),
        stars: store.getWalletBalance(player, owner)
    };
}

function injectArcadeScripts(html, pathname, hasArcadeGameAccess = false) {
    if (pathname === '/coin-pusher-2000/views/index.html' || pathname === '/confidentialite.html') return html;
    const insertBeforeDocumentEnd = (content, script) => {
        // Le premier </body> peut appartenir a un document embarque dans un script.
        const bodyClose = content.toLowerCase().lastIndexOf('</body>');
        if (bodyClose !== -1) return `${content.slice(0, bodyClose)}${script}${content.slice(bodyClose)}`;
        const htmlClose = content.toLowerCase().lastIndexOf('</html>');
        if (htmlClose !== -1) return `${content.slice(0, htmlClose)}${script}${content.slice(htmlClose)}`;
        return `${content}\n${script}`;
    };
    let content = html;
    if (!/<link\b[^>]*rel=["'][^"']*\bicon\b[^"']*["']/i.test(content) && /<head\b[^>]*>/i.test(content)) {
        content = content.replace(/<head\b[^>]*>/i,
            match => `${match}<link rel="icon" href="data:,">`);
    }
    if (!/<meta\b[^>]*name=["']viewport["']/i.test(content) && /<head\b[^>]*>/i.test(content)) {
        content = content.replace(/<head\b[^>]*>/i,
            match => `${match}<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`);
    }
    content = content.replace(
        /<script\b(?=[^>]*\bsrc=["']\/(?:arcade-stars|arcade-presence|arcade-mobile-controls)\.js["'])[^>]*>/gi,
        scriptTag => /\sdefer(?:\s|=|>)/i.test(scriptTag)
            ? scriptTag
            : scriptTag.replace(/^<script\b/i, '$& defer')
    );
    content = content.replace(
        /<script\b(?=[^>]*\bsrc=["']\/arcade-effects\.js["'])[^>]*>\s*<\/script>/gi,
        ''
    );
    const walletScript = '<script src="/arcade-stars.js" defer></script>';
    const presenceScript = '<script src="/arcade-presence.js" defer></script>';
    const effectsScript = pathname === '/coin-pusher-2000.html'
        ? '<script src="/arcade-effects.js?v=coin-pusher-screen-clean"></script>'
        : '<script src="/arcade-effects.js?v=griffon-custom-media"></script>';
    content = /<head\b[^>]*>/i.test(content)
        ? content.replace(/<head\b[^>]*>/i, match => `${match}${effectsScript}`)
        : /<script\b/i.test(content)
            ? content.replace(/<script\b/i, `${effectsScript}$&`)
            : insertBeforeDocumentEnd(content, effectsScript);
    if (!/<script\b[^>]*src=["']\/arcade-stars\.js["']/i.test(content)) {
        content = /<head\b[^>]*>/i.test(content)
            ? content.replace(/<head\b[^>]*>/i, match => `${match}${walletScript}`)
            : insertBeforeDocumentEnd(content, walletScript);
    }
    if (!/<script\b[^>]*src=["']\/arcade-presence\.js["']/i.test(content)) {
        content = insertBeforeDocumentEnd(content, presenceScript);
    }
    const mobileControlsScript = '<script src="/arcade-mobile-controls.js" defer></script>';
    if (!/<script\b[^>]*src=["']\/arcade-mobile-controls\.js["']/i.test(content)) {
        content = insertBeforeDocumentEnd(content, mobileControlsScript);
    }
    if (tiktokFreeGames.requiresTikTokAccess(pathname, hasArcadeGameAccess) &&
        !/<script\b[^>]*src=["']\/free-game-session\.js["']/i.test(content)) {
        content = insertBeforeDocumentEnd(content, '<script src="/free-game-session.js" defer></script>');
    }
    return content;
}

function normalizeAdminDashboardLayout(layout) {
    if (!layout || typeof layout !== 'object' || Array.isArray(layout) ||
        ['order', 'pinned', 'hidden'].some(key =>
            !Array.isArray(layout[key]) ||
            layout[key].some(widgetId =>
                typeof widgetId !== 'string' || !adminDashboardWidgetIds.includes(widgetId)))) {
        throw invalidAdminInput('La disposition du tableau de bord est invalide.');
    }
    const order = [...new Set([...layout.order, ...adminDashboardWidgetIds])];
    return {
        order,
        pinned: [...new Set(layout.pinned)],
        hidden: []
    };
}

function getLiveTtsSource(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
    const providedHash = crypto.createHash('sha256').update(token).digest();
    const globalSource = store.getLiveTtsSource();
    const sources = [
        globalSource?.accountUsername ? globalSource : null,
        ...store.listAccountLiveTtsSources().map(([accountUsername, source]) => ({
            ...source,
            accountUsername
        }))
    ].filter(Boolean);
    for (const source of sources) {
        const storedHash = Buffer.from(source.tokenHash, 'hex');
        if (storedHash.length === providedHash.length &&
            crypto.timingSafeEqual(storedHash, providedHash)) {
            if (!source.accountUsername || !canUseCreatorOverlay(source.accountUsername)) return null;
            return {
                ...source,
                username: resolveCreatorTikTokUsername(source.accountUsername, source.username)
            };
        }
    }
    return null;
}

function createAccountLiveTts(accountUsername, requestedUsername) {
    const username = typeof requestedUsername === 'string'
        ? requestedUsername.trim().replace(/^@/, '')
        : '';
    if (!/^[a-zA-Z0-9._]{1,32}$/.test(username)) {
        throw invalidAdminInput('Saisis un pseudo TikTok valide de 1 à 32 caractères.');
    }
    const normalizedUsername = username.toLocaleLowerCase();
    const duplicate = store.listAccountLiveTtsSources().some(([owner, source]) =>
        owner !== accountUsername.toLowerCase() &&
        source.username.toLocaleLowerCase() === normalizedUsername
    );
    const legacySource = store.getLiveTtsSource();
    if (duplicate || (legacySource?.accountUsername &&
        legacySource.accountUsername.toLowerCase() !== accountUsername.toLowerCase() &&
        canUseCreatorTts(legacySource.accountUsername) &&
        legacySource.username.toLocaleLowerCase() === normalizedUsername)) {
        throw invalidAdminInput('Ce pseudo TikTok possède déjà un lien TTS actif.');
    }
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    store.saveAccountLiveTts(accountUsername, {
        username,
        tokenHash,
        createdAt: new Date().toISOString()
    });
    return { username, url: `/live-tts/${token}` };
}

function getActivePresence() {
    const cutoff = Date.now() - PRESENCE_EXPIRY_MS;
    const active = [];
    for (const [clientId, session] of applicationPresence) {
        if (session.lastSeenAt <= cutoff) {
            applicationPresence.delete(clientId);
            continue;
        }
        active.push({
            clientId,
            username: session.username,
            game: session.game,
            roomNumber: session.roomNumberOverride !== undefined
                ? session.roomNumberOverride
                : getCreatorRoomNumber(session.username),
            roomAssignmentEnabled: canUseCreatorRoom(session.username) &&
                store.getCreatorSettings(session.username).locked !== true &&
                !store.getCreatorSettings(session.username).roomRevoked &&
                !store.isCreatorRemoved(session.username) &&
                !store.isUserRevoked(session.username),
            connectedAt: session.connectedAt,
            durationSeconds: Math.floor((Date.now() - session.connectedAt) / 1000),
            gameStartedAt: session.gameStartedAt || session.connectedAt,
            gameDurationSeconds: Math.floor((Date.now() - (session.gameStartedAt || session.connectedAt)) / 1000)
        });
    }
    return active.sort((first, second) => first.connectedAt - second.connectedAt);
}

function getApplicationDate() {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Paris',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
}

function listCreatorAccounts() {
    const creators = new Map(access.listConfiguredUsers()
        .filter(username => !store.isCreatorRemoved(username))
        .map(username => [username, null]));
    for (const [username, account] of store.listAccounts()) {
        if (!store.isCreatorRemoved(username)) creators.set(username, account);
    }
    return [...creators.entries()].map(([username, account]) => {
        const source = store.getAccountLiveTts(username);
        const settings = store.getCreatorSettings(username);
        const manualAccount = account?.accessMode === 'MANUAL';
        const managedPlayer = manualAccount || access.hasConfiguredUser(username);
        const subscriptionActive = access.hasActiveSubscription(account);
        const paidAt = Date.parse(account?.lastPaymentAt || account?.createdAt || '');
        const subscriptionExpiresAt = account?.subscriptionId && Number.isFinite(paidAt)
            ? new Date(paidAt + (account.plan === 'annuel' ? 365 : 30) * 24 * 60 * 60 * 1000).toISOString()
            : null;
        const accessExpiresAt = manualAccount && Number.isFinite(Date.parse(account.accessExpiresAt || ''))
            ? account.accessExpiresAt
            : null;
        return {
            username,
            subscriptionStatus: account?.status === 'ACTIVE' && !subscriptionActive
                ? 'EXPIRED'
                : account?.status || 'MANUEL',
            plan: account?.plan || null,
            hasSubscription: Boolean(account?.subscriptionId),
            subscriptionActive,
            subscriptionExpiresAt,
            accessExpiresAt,
            accessDurationDays: manualAccount && Number.isSafeInteger(account.durationDays)
                ? account.durationDays
                : null,
            protectedAdmin: access.isAdminUser(username),
            progressOverlay: getProgressOverlaySettings(username),
            accessEnabled: access.isAdminUser(username) ||
                (!store.isUserRevoked(username) &&
                    (access.canUseCreatorService(username, 'games') || canUseCreatorTts(username))),
            roomClosed: store.isUserRevoked(username),
            gamesAccessEnabled: access.canUseCreatorService(username, 'games'),
            manualAccount,
            managedPlayer,
            ttsAccessEnabled: canUseCreatorTts(username),
            ttsActive: Boolean(source),
            ttsUsername: source?.username || settings.tiktokUsername || null,
            gameAccess: store.getCreatorGameAccess(username),
            settingsLocked: settings.locked === true,
            roomNumber: getCreatorRoomNumber(username),
            assignedRoomNumber: settings.roomNumber || null,
            roomEligible: canUseCreatorRoom(username),
            roomRevoked: settings.roomRevoked === true,
            roomAccessEnabled: Boolean(getCreatorRoomNumber(username))
        };
    }).sort((first, second) => first.username.localeCompare(second.username));
}

function cloudinaryConfigurationError() {
    const error = new Error('Configure CLOUDINARY_URL, ou CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY et CLOUDINARY_API_SECRET, dans Render pour enregistrer les images.');
    error.statusCode = 503;
    return error;
}

function getCloudinaryCredentials() {
    if (process.env.CLOUDINARY_URL) {
        try {
            const url = new URL(process.env.CLOUDINARY_URL);
            const credentials = {
                cloudName: url.hostname,
                apiKey: decodeURIComponent(url.username),
                apiSecret: decodeURIComponent(url.password)
            };
            if (url.protocol !== 'cloudinary:' ||
                !/^[a-zA-Z0-9_-]+$/.test(credentials.cloudName) ||
                !/^\d+$/.test(credentials.apiKey) ||
                !credentials.apiSecret ||
                (url.pathname !== '' && url.pathname !== '/')) {
                throw cloudinaryConfigurationError();
            }
            return credentials;
        } catch (error) {
            if (error.statusCode === 503) throw error;
            throw cloudinaryConfigurationError();
        }
    }

    return {
        cloudName: process.env.CLOUDINARY_CLOUD_NAME,
        apiKey: process.env.CLOUDINARY_API_KEY,
        apiSecret: process.env.CLOUDINARY_API_SECRET
    };
}

function cloudinaryImageUrl(imageUrl) {
    if (typeof imageUrl !== 'string') return false;
    try {
        const url = new URL(imageUrl);
        const cloudName = getCloudinaryCredentials().cloudName;
        return url.protocol === 'https:' &&
            url.hostname === 'res.cloudinary.com' &&
            /^\/[a-zA-Z0-9_-]+\/image\/upload\//.test(url.pathname) &&
            (!cloudName || url.pathname.startsWith(`/${cloudName}/image/upload/`));
    } catch {
        return false;
    }
}

async function uploadGameImageToCloudinary(gameId, image) {
    const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
    if (!cloudName || !apiKey || !apiSecret ||
        !/^[a-zA-Z0-9_-]+$/.test(cloudName) ||
        !/^\d+$/.test(apiKey)) {
        throw cloudinaryConfigurationError();
    }

    const publicId = `gryphon-arcade-${crypto.createHash('sha256').update(gameId).digest('hex')}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const parameters = { overwrite: 'true', public_id: publicId, timestamp };
    const signedParameters = Object.keys(parameters).sort()
        .map(key => `${key}=${parameters[key]}`).join('&');
    const signature = crypto.createHash('sha1')
        .update(`${signedParameters}${apiSecret}`)
        .digest('hex');
    const form = new FormData();
    form.set('file', new Blob([image.buffer], { type: `image/${image.extension === 'jpg' ? 'jpeg' : image.extension}` }), `vitrine.${image.extension}`);
    form.set('api_key', apiKey);
    form.set('overwrite', 'true');
    form.set('public_id', publicId);
    form.set('timestamp', timestamp);
    form.set('signature', signature);

    let response;
    try {
        response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(30000)
        });
    } catch {
        const uploadError = new Error('Cloudinary est inaccessible. Vérifie la connexion et réessaie.');
        uploadError.statusCode = 502;
        throw uploadError;
    }

    let result;
    try {
        result = await response.json();
    } catch {
        const uploadError = new Error('Cloudinary a renvoyé une réponse illisible. Réessaie plus tard.');
        uploadError.statusCode = 502;
        throw uploadError;
    }
    if (!response.ok) {
        const uploadError = new Error('Cloudinary a refusé l’image. Vérifie les identifiants et le quota du compte.');
        uploadError.statusCode = 502;
        throw uploadError;
    }
    if (!result || typeof result !== 'object' ||
        !cloudinaryImageUrl(result.secure_url) || result.public_id !== publicId) {
        const uploadError = new Error('Cloudinary a renvoyé une adresse d’image invalide.');
        uploadError.statusCode = 502;
        throw uploadError;
    }
    return { url: result.secure_url, publicId: result.public_id };
}

function cloudinaryAvatarId(avatarKey) {
    return `tiktok-avatar-${avatarKey}`;
}

function cloudinaryAvatarCredentials() {
    try {
        const { cloudName, apiKey, apiSecret } = getCloudinaryCredentials();
        if (cloudName && apiKey && apiSecret &&
            /^[a-zA-Z0-9_-]+$/.test(cloudName) && /^\d+$/.test(apiKey)) {
            return { cloudName, apiKey, apiSecret };
        }
    } catch {
        // Cloudinary non configuré : les avatars restent sur le disque local.
    }
    return null;
}

async function uploadAvatarToCloudinary(avatarKey, image, contentType) {
    const credentials = cloudinaryAvatarCredentials();
    if (!credentials) return;
    const { cloudName, apiKey, apiSecret } = credentials;
    const publicId = cloudinaryAvatarId(avatarKey);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHash('sha1')
        .update(`overwrite=true&public_id=${publicId}&timestamp=${timestamp}${apiSecret}`)
        .digest('hex');
    const form = new FormData();
    form.set('file', new Blob([image], { type: contentType }), `${avatarKey}.img`);
    form.set('api_key', apiKey);
    form.set('overwrite', 'true');
    form.set('public_id', publicId);
    form.set('timestamp', timestamp);
    form.set('signature', signature);
    const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error(`Cloudinary a répondu ${response.status}.`);
}

async function downloadAvatarFromCloudinary(avatarKey) {
    const credentials = cloudinaryAvatarCredentials();
    if (!credentials) return null;
    const response = await fetch(
        `https://res.cloudinary.com/${credentials.cloudName}/image/upload/${cloudinaryAvatarId(avatarKey)}`,
        { signal: AbortSignal.timeout(15000) }
    );
    if (!response.ok) return null;
    const contentType = (response.headers.get('content-type') || '').split(';', 1)[0].toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) return null;
    const content = Buffer.from(await response.arrayBuffer());
    return content.length > 0 && content.length <= 2 * 1024 * 1024
        ? { content, contentType }
        : null;
}

function decodeGameImage(dataUrl) {
    if (typeof dataUrl !== 'string') throw invalidAdminInput('Choisis une image PNG, JPG ou WebP.');
    const match = /^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(dataUrl);
    if (!match) throw invalidAdminInput('Seules les images PNG, JPG et WebP sont acceptées.');
    const image = Buffer.from(match[2], 'base64');
    if (!image.length || image.length > GAME_IMAGE_MAX_BYTES) {
        throw invalidAdminInput('L’image doit faire 10 Mo maximum.');
    }
    const isPng = match[1] === 'png' && image.subarray(0, 8).equals(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    );
    const isJpeg = match[1] === 'jpeg' && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
    const isWebp = match[1] === 'webp' &&
        image.toString('ascii', 0, 4) === 'RIFF' &&
        image.toString('ascii', 8, 12) === 'WEBP';
    if (!isPng && !isJpeg && !isWebp) {
        throw invalidAdminInput('Le contenu du fichier ne correspond pas à son format d’image.');
    }
    return { buffer: image, extension: match[1] === 'jpeg' ? 'jpg' : match[1] };
}

async function saveAdminGame(body) {
    if (!body || typeof body !== 'object') throw invalidAdminInput('Données de jeu invalides.');
    if (body.action === 'homepage-notice') {
        const label = typeof body.label === 'string' ? body.label.trim() : '';
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        const fontSize = body.fontSize;
        const widthPercent = body.widthPercent;
        const placement = body.placement;
        if (!label || label.length > 50) throw invalidAdminInput('Le titre du message doit contenir de 1 à 50 caractères.');
        if (!text || text.length > 800) throw invalidAdminInput('Le texte doit contenir de 1 à 800 caractères.');
        if (!Number.isInteger(fontSize) || fontSize < 11 || fontSize > 26) {
            throw invalidAdminInput('La taille du texte doit être comprise entre 11 et 26 pixels.');
        }
        if (!Number.isInteger(widthPercent) || widthPercent < 40 || widthPercent > 120) {
            throw invalidAdminInput('La largeur du message doit être comprise entre 40 et 120 %.');
        }
        if (body.fontSizeDoubled !== undefined && typeof body.fontSizeDoubled !== 'boolean') {
            throw invalidAdminInput('Le réglage de taille doublée est invalide.');
        }
        if (!['hero', 'games-before', 'games-after'].includes(placement)) {
            throw invalidAdminInput('Choisis un emplacement valide pour le message.');
        }
        const settings = {
            label,
            text,
            fontSize,
            fontSizeDoubled: body.fontSizeDoubled === true,
            widthPercent,
            placement
        };
        store.saveHomepageNotice(settings);
        return { success: true, settings };
    }
    if (body.action === 'image') {
        const gameId = typeof body.gameId === 'string' ? body.gameId : '';
        if (fixedGameImageIds.has(gameId)) {
            throw invalidAdminInput('L’image de ce jeu est fixe et ne peut pas être personnalisée.');
        }
        if (gameId === '/petits-chevaux-tiktok.html') {
            throw invalidAdminInput('L’image de Petit Trot est fixe et ne peut pas être personnalisée.');
        }
        if (!staticGameIds.includes(gameId) &&
            !store.listGames().some(game => game.id === gameId && game.uploaded)) {
            throw invalidAdminInput('Jeu à personnaliser introuvable.');
        }
        const image = decodeGameImage(body.image);
        const uploadedImage = await uploadGameImageToCloudinary(gameId, image);
        store.saveCloudinaryGameImage(gameId, uploadedImage);
        return { success: true, gameId, image: uploadedImage.url };
    }
    if (body.action === 'metadata') {
        const gameId = typeof body.gameId === 'string' ? body.gameId : '';
        if (!staticGameIds.includes(gameId) &&
            !store.listGames().some(game => game.id === gameId && game.uploaded)) {
            throw invalidAdminInput('Jeu introuvable.');
        }
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const description = typeof body.description === 'string' ? body.description.trim() : '';
        if (!title || title.length > 80) throw invalidAdminInput('Le titre doit contenir de 1 à 80 caractères.');
        if (!description || description.length > 240) throw invalidAdminInput('La description doit contenir de 1 à 240 caractères.');
        store.saveGameMetadata(gameId, { title, description });
        return { success: true, gameId, title, description };
    }
    if (body.action === 'visibility' || body.action === 'delete') {
        const gameId = typeof body.gameId === 'string' ? body.gameId : '';
        if (staticGameIds.includes(gameId)) {
            if (body.action === 'delete') throw invalidAdminInput('Les jeux intégrés peuvent être masqués, pas supprimés du serveur.');
            store.setGameHidden(gameId, body.hidden === true);
            return { success: true, gameId, hidden: body.hidden === true };
        }
        const game = store.listGames().find(item => item.id === gameId && item.uploaded);
        if (!game || !/^[a-f0-9-]{36}$/.test(game.id)) throw invalidAdminInput('Jeu importé introuvable.');
        if (body.action === 'visibility') {
            store.setGameHidden(gameId, body.hidden === true);
            return { success: true, gameId, hidden: body.hidden === true };
        }
        const removedGame = store.deleteGame(gameId);
        if (!removedGame) throw invalidAdminInput('Impossible de supprimer ce jeu.');
        for (const filename of [removedGame.html, removedGame.image]) {
            if (!/^[a-f0-9-]{36}\.(?:html|png|jpe?g|webp)$/.test(filename)) {
                throw new Error('Stored game file has an invalid filename.');
            }
            try {
                fs.unlinkSync(path.join(store.getGameFilesDirectory(), filename));
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
            dbSync.deleteFile(filename);
        }
        return { success: true, gameId, deleted: true };
    }
    if (body.action !== 'import') throw invalidAdminInput('Action d’administration inconnue.');

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const html = typeof body.html === 'string' ? body.html : '';
    if (!title || title.length > 80) throw invalidAdminInput('Le titre doit contenir de 1 à 80 caractères.');
    if (!description || description.length > 240) throw invalidAdminInput('La description doit contenir de 1 à 240 caractères.');
    const htmlBytes = Buffer.byteLength(html, 'utf8');
    if (!htmlBytes || htmlBytes > GAME_HTML_MAX_BYTES) {
        throw invalidAdminInput('Le fichier HTML doit faire 2 Mo maximum.');
    }
    if (!/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(html)) {
        throw invalidAdminInput('Le fichier doit être une page HTML complète, avec <!doctype html> ou <html>.');
    }
    const image = decodeGameImage(body.image);
    const id = crypto.randomUUID();
    const directory = store.getGameFilesDirectory();
    fs.mkdirSync(directory, { recursive: true });
    const htmlFile = `${id}.html`;
    const imageFile = `${id}.${image.extension}`;
    fs.writeFileSync(path.join(directory, htmlFile), html, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(directory, imageFile), image.buffer, { flag: 'wx', mode: 0o600 });
    dbSync.pushFile(htmlFile, Buffer.from(html, 'utf8'));
    dbSync.pushFile(imageFile, image.buffer);
    const game = {
        id,
        title,
        description,
        html: htmlFile,
        image: imageFile,
        uploaded: true,
        createdAt: new Date().toISOString()
    };
    store.saveGame(game);
    return { success: true, game: { id, title, description, href: `/uploaded-games/${id}`, image: `/game-assets/${imageFile}` } };
}

function canManageMedia(req) {
    if (!access.isAuthenticated(req)) return false;
    const username = access.usernameForRequest(req);
    return Boolean(username) && access.canUseCreatorService(username, 'tts');
}

function validPushEndpoint(value) {
    if (typeof value !== 'string' || value.length > 2048) return false;
    try {
        const url = new URL(value);
        const host = url.hostname.toLowerCase();
        return url.protocol === 'https:' && !url.username && !url.password &&
            (!url.port || url.port === '443') &&
            (host === 'fcm.googleapis.com' ||
                host === 'web.push.apple.com' ||
                host === 'push.services.mozilla.com' ||
                host.endsWith('.push.services.mozilla.com') ||
                host.endsWith('.notify.windows.com') ||
                host.endsWith('.wns.windows.com'));
    } catch {
        return false;
    }
}

async function sendPushAlert({ title, body, tag, event = 'alert', url = '/live-alerts.html' }) {
    const subscriptions = store.listLiveAlertPushSubscriptions(liveAlertTikTokUsername);
    const payload = JSON.stringify({ type: event, title, body, tag, url });
    let sent = 0;
    await Promise.all(subscriptions.map(async item => {
        try {
            await webPush.sendNotification({
                endpoint: item.endpoint,
                keys: { p256dh: item.p256dh, auth: item.auth }
            }, payload, { TTL: 300, urgency: 'high' });
            sent += 1;
        } catch (error) {
            if (error.statusCode === 404 || error.statusCode === 410) {
                store.removeLiveAlertPushSubscription(liveAlertTikTokUsername, item.endpoint);
                return;
            }
            console.error('Échec d’envoi d’une notification TikTok :', error.message);
        }
    }));
    return sent;
}

async function sendLiveStartAlert({ username = liveAlertTikTokUsername, roomId = '', test = false } = {}) {
    if (!test && !store.markLiveAlertRoom(username, roomId)) return { sent: 0, duplicate: true };
    const sent = await sendPushAlert({
        event: 'LIVE_STARTED',
        title: test ? 'Test · Griffon Arcade' : 'TON LIVE EST EN DIRECT !',
        body: test
            ? `Les alertes de début de live fonctionnent pour @${liveAlertTikTokUsername}.`
            : `@${liveAlertTikTokUsername} est en direct sur TikTok.`,
        url: '/live-alerts.html?live=1',
        tag: test ? `tiktok-live-test-${Date.now()}` : `tiktok-live-${roomId}`
    });
    return { sent, duplicate: false };
}

async function sendTikTokEventAlert(messageData) {
    const messageId = messageData.gift?.messageId ||
        messageData.followData?.messageId ||
        messageData.subscribeData?.messageId ||
        messageData.eventData?.messageId ||
        messageData.shareData?.messageId ||
        messageData.commentData?.messageId || '';
    const username = messageData.gift?.username ||
        messageData.followData?.username ||
        messageData.subscribeData?.username ||
        messageData.eventData?.username ||
        messageData.shareData?.username ||
        messageData.commentData?.username || 'Spectateur';
    let title;
    let body;
    let event;
    switch (messageData.type) {
        case 'gift': {
            const gift = messageData.gift || {};
            title = 'Nouveau cadeau TikTok';
            body = `@${username} · ${gift.giftName || 'Cadeau'} · ${gift.coinCount || 1} pièce(s).`;
            event = 'GIFT';
            break;
        }
        case 'follow':
            title = 'Nouvel abonné TikTok';
            body = `@${username} vient de suivre le compte.`;
            event = 'FOLLOW';
            break;
        case 'subscribe':
            title = 'Nouvel abonnement TikTok';
            body = `@${username} vient de s’abonner au live.`;
            event = 'SUBSCRIBE';
            break;
        case 'share':
            title = 'Live TikTok partagé';
            body = `@${username} vient de partager le live.`;
            event = 'SHARE';
            break;
        default:
            return;
    }
    const tag = messageId
        ? `tiktok-${event.toLowerCase()}-${messageId}`
        : `tiktok-${event.toLowerCase()}-${Date.now()}`;
    await sendPushAlert({
        event,
        title,
        body,
        tag,
        url: `/live-alerts.html?event=${event.toLowerCase()}`
    });
}

const mediaDirectory = process.env.MEDIA_DIR || path.join(store.getDataDirectory(), 'media');
const faceAvatarOverlayDirectory = path.join(mediaDirectory, 'face-avatar-overlays');
const FACE_AVATAR_OVERLAY_MAX_BYTES = 25 * 1024 * 1024;
const mediaStoragePersistent = process.env.RENDER !== 'true' ||
    path.resolve(mediaDirectory).replace(/\\/g, '/').startsWith('/var/data/');
if (!mediaStoragePersistent) {
    console.warn(`Médias stockés hors du disque persistant (${mediaDirectory}) : ils seront perdus au prochain déploiement.`);
}

const handleMedia = createMediaAdmin({
    mediaDirectory,
    persistent: mediaStoragePersistent,
    getUser: req => access.usernameForRequest(req),
    canManage: canManageMedia,
    canManageCarousel: req => access.isAuthenticated(req),
    canManageUser: username => canUseCreatorOverlay(username),
    isAdminUser: username => access.isAdminUser(username),
    canUseGriffon: (req, owner) => access.isAdmin(req) && access.isAdminUser(owner),
    onOverlayRevoke: username => closeCreatorMediaOverlaySockets(username),
    onOverlayUsernameChange: (username, tiktokUsername) => {
        const previousUsername = store.getCreatorSettings(username).tiktokUsername || '';
        store.setCreatorTiktokUsername(username, tiktokUsername);
        if (previousUsername.toLocaleLowerCase() !== tiktokUsername.toLocaleLowerCase()) {
            closeCreatorTikTokOverlaySockets(username);
        }
    },
    getGlobalGiftCatalog: dbSync.getCachedTikTokGiftCatalog,
    getTikTokUsername: getOverlayTiktokUsername,
    readJsonBody: (...args) => readJsonBody(...args)
});

function getOverlayTiktokUsername(owner) {
    return resolveCreatorOverlayTikTokUsername(owner, store.getAccountLiveTts(owner)?.username);
}

function getFaceAvatarOverlayModelPath(owner, modelId, modelFormat) {
    return path.join(faceAvatarOverlayDirectory, owner, `avatar-${modelId}.${modelFormat}`);
}

function parseFaceAvatarOverlayGlb(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 20 ||
        buffer.toString('ascii', 0, 4) !== 'glTF' ||
        buffer.readUInt32LE(4) !== 2 ||
        buffer.readUInt32LE(8) !== buffer.length) {
        return null;
    }

    let offset = 12;
    let gltfJson = null;
    let jsonChunkSeen = false;
    while (offset + 8 <= buffer.length) {
        const isFirstChunk = offset === 12;
        const chunkLength = buffer.readUInt32LE(offset);
        const chunkType = buffer.readUInt32LE(offset + 4);
        offset += 8;
        if (chunkLength % 4 !== 0 || offset + chunkLength > buffer.length ||
            (isFirstChunk && chunkType !== 0x4e4f534a)) return null;
        if (chunkType === 0x4e4f534a) {
            if (jsonChunkSeen) return null;
            try {
                gltfJson = JSON.parse(buffer.toString('utf8', offset, offset + chunkLength));
                jsonChunkSeen = true;
            } catch {
                return null;
            }
        }
        offset += chunkLength;
    }
    return offset === buffer.length && jsonChunkSeen && gltfJson &&
        gltfJson.asset?.version === '2.0'
        ? gltfJson
        : null;
}

function hasFaceAvatarOverlayRig(buffer) {
    const gltfJson = parseFaceAvatarOverlayGlb(buffer);
    if (!gltfJson) return false;
    const targetNames = [];
    for (const mesh of gltfJson.meshes || []) {
        const names = mesh?.extras?.targetNames;
        const primitives = mesh?.primitives;
        if (Array.isArray(names) && names.length > 0 &&
            Array.isArray(primitives) && primitives.length > 0 &&
            primitives.every(primitive =>
                Array.isArray(primitive.targets) && primitive.targets.length === names.length
            )) {
            targetNames.push(...names);
        }
    }
    if (faceAvatarRig.hasRecognizedMorphTarget(targetNames)) return true;

    const extensions = gltfJson.extensions || {};
    const vrmExpressions = extensions.VRMC_vrm?.expressions;
    const expressionGroups = [
        ...Object.entries(vrmExpressions?.preset || {}),
        ...Object.entries(vrmExpressions?.custom || {})
    ];
    if (expressionGroups.some(([name, expression]) =>
        faceAvatarRig.isRecognizedVrmExpression(name) &&
        Array.isArray(expression?.morphTargetBinds) &&
        expression.morphTargetBinds.length > 0
    )) {
        return true;
    }

    const vrm0Groups = extensions.VRM?.blendShapeMaster?.blendShapeGroups || [];
    if (vrm0Groups.some(group =>
        faceAvatarRig.isRecognizedVrmExpression(group?.presetName || group?.name) &&
        Array.isArray(group?.binds) &&
        group.binds.length > 0
    )) {
        return true;
    }

    const facialBoneNames = [];
    for (const node of gltfJson.nodes || []) {
        const skin = gltfJson.skins?.[node?.skin];
        const primitives = gltfJson.meshes?.[node?.mesh]?.primitives || [];
        const hasSkinWeights = primitives.some(primitive =>
            Number.isInteger(primitive?.attributes?.JOINTS_0) &&
            Number.isInteger(primitive?.attributes?.WEIGHTS_0)
        );
        if (!skin || !hasSkinWeights) continue;
        for (const jointIndex of skin?.joints || []) {
            const name = gltfJson.nodes?.[jointIndex]?.name;
            if (typeof name === 'string') facialBoneNames.push(name);
        }
    }
    return faceAvatarRig.hasRecognizedFacialBones(facialBoneNames);
}

function sendFaceAvatarOverlayJson(res, status, payload) {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json; charset=utf-8'
    });
    res.end(JSON.stringify(payload));
}

function receiveFaceAvatarOverlayModel(req, res, username) {
    const modelFormat = req.headers['x-avatar-format'];
    const declaredType = req.headers['content-type'];
    if (!['glb', 'vrm'].includes(modelFormat) ||
        !['application/octet-stream', 'model/gltf-binary'].includes(declaredType)) {
        sendFaceAvatarOverlayJson(res, 415, { message: 'Choisis un modèle 3D au format GLB ou VRM.' });
        req.resume();
        return;
    }

    const chunks = [];
    let receivedBytes = 0;
    let settled = false;
    const reject = (status, message) => {
        if (settled) return;
        settled = true;
        chunks.length = 0;
        req.resume();
        sendFaceAvatarOverlayJson(res, status, { message });
    };

    req.on('data', chunk => {
        if (settled) return;
        receivedBytes += chunk.length;
        if (receivedBytes > FACE_AVATAR_OVERLAY_MAX_BYTES) {
            reject(413, 'Le modèle 3D ne doit pas dépasser 25 Mo.');
            return;
        }
        chunks.push(chunk);
    });
    req.once('aborted', () => { settled = true; });
    req.once('error', error => {
        settled = true;
        console.error('Échec de réception de l’avatar du suivi facial :', error.message);
    });
    req.once('end', () => {
        if (settled) return;
        const buffer = Buffer.concat(chunks, receivedBytes);
        if (!parseFaceAvatarOverlayGlb(buffer)) {
            reject(400, 'Le fichier GLB/VRM est invalide ou incomplet.');
            return;
        }
        if (!hasFaceAvatarOverlayRig(buffer)) {
            reject(400, 'Ce modèle ne contient pas d’expressions faciales reconnues ni d’armature faciale reconnue. Utilise un VRM avec expressions, un GLB avec des morph targets faciaux nommés ou un rig avec mâchoire et paupières/sourcils.');
            return;
        }

        const current = store.getCreatorAvatarOverlaySettings(username);
        const modelId = crypto.randomBytes(16).toString('hex');
        const modelPath = getFaceAvatarOverlayModelPath(username, modelId, modelFormat);
        try {
            fs.mkdirSync(path.dirname(modelPath), { recursive: true });
            fs.writeFileSync(modelPath, buffer, { flag: 'wx', mode: 0o600 });
            store.setCreatorAvatarOverlaySettings(username, {
                ...current,
                modelId,
                modelFormat
            });
        } catch (error) {
            try { fs.unlinkSync(modelPath); } catch (cleanupError) {
                if (cleanupError.code !== 'ENOENT') {
                    console.error('Échec du nettoyage du modèle temporaire :', cleanupError.message);
                }
            }
            console.error('Échec de sauvegarde du modèle du suivi facial :', error.message);
            sendFaceAvatarOverlayJson(res, 500, { message: 'Impossible d’enregistrer ce modèle 3D.' });
            return;
        }

        if (current.modelId && current.modelFormat) {
            try { fs.unlinkSync(getFaceAvatarOverlayModelPath(username, current.modelId, current.modelFormat)); }
            catch (error) {
                if (error.code !== 'ENOENT') {
                    console.error('Échec du nettoyage de l’ancien modèle :', error.message);
                }
            }
        }
        sendFaceAvatarOverlayJson(res, 200, { success: true });
    });
}

function getFaceAvatarOverlayUser(req) {
    if (!access.isAuthenticated(req)) return null;
    const username = access.usernameForRequest(req);
    return username && canUseCreatorTts(username) ? username : null;
}

const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url, 'http://localhost');
    const pathname = requestUrl.pathname;
    if (pathname === '/api/deepface-live/connectors' && req.method === 'GET') {
        if (!access.isPrimaryAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ success: false, message: 'Accès réservé à l’administrateur principal.' }));
            return;
        }
        res.writeHead(200, {
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8',
            'X-Content-Type-Options': 'nosniff'
        });
        res.end(JSON.stringify({ success: true, connectors: deepFaceLiveRelay.list() }));
        return;
    }
    if (pathname === '/api/deepface-live/select-model' && req.method === 'POST') {
        if (!access.isPrimaryAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ success: false, message: 'Accès réservé à l’administrateur principal.' }));
            return;
        }
        readJsonBody(req, res, body => {
            const result = deepFaceLiveRelay.sendSelection(body);
            res.writeHead(result.status, {
                'Cache-Control': 'no-store',
                'Content-Type': 'application/json; charset=utf-8',
                'X-Content-Type-Options': 'nosniff'
            });
            res.end(JSON.stringify(result.body));
        }, 2048);
        return;
    }
    if (pathname === '/auth/tiktok' && req.method === 'GET') {
        tiktokFreeGames.startLogin(req, res, requestUrl.searchParams.get('returnTo'));
        return;
    }
    if (pathname === '/auth/tiktok/callback' && req.method === 'GET') {
        void tiktokFreeGames.completeLogin(req, res, requestUrl, store);
        return;
    }
    if (pathname === '/auth/tiktok/logout' && req.method === 'POST') {
        tiktokFreeGames.logout(req, res);
        return;
    }
    if (pathname === '/api/free-games/status' && req.method === 'GET') {
        const status = tiktokFreeGames.getPlayerStatus(req, store, getApplicationDate());
        if (!status) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ authenticated: false, message: 'Connecte-toi avec TikTok pour utiliser les jeux gratuits.' }));
            return;
        }
        res.writeHead(status.allowed ? 200 : 403, {
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8'
        });
        res.end(JSON.stringify({ authenticated: true, ...status }));
        return;
    }
    if (pathname === '/api/free-games/heartbeat' && req.method === 'POST') {
        const identity = tiktokFreeGames.getIdentity(req);
        if (!identity) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ authenticated: false, message: 'La session TikTok a expiré.' }));
            return;
        }
        readJsonBody(req, res, body => {
            if (typeof body.active !== 'boolean') {
                res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Signal de temps de jeu invalide.' }));
                return;
            }
            try {
                const current = store.getTikTokFreeGameStatus(identity.playerId, getApplicationDate());
                if (!current) {
                    res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ authenticated: false, message: 'Session TikTok introuvable.' }));
                    return;
                }
                const result = current.allowed && !current.banned
                    ? store.recordTikTokFreeGameHeartbeat(
                        identity.playerId,
                        getApplicationDate(),
                        Date.now(),
                        body.active
                    )
                    : current;
                const status = result && result.allowed && !result.banned ? 200 : 403;
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ authenticated: true, ...result }));
            } catch (error) {
                console.error('Échec de suivi du temps de jeu TikTok :', error.message);
                res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Impossible d’enregistrer le temps de jeu.' }));
            }
        }, 1024);
        return;
    }
    if (pathname === '/api/admin/free-games' &&
        (req.method === 'GET' || req.method === 'POST')) {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        if (req.method === 'GET') {
            const date = getApplicationDate();
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                date,
                defaultLimitMinutes: store.getFreeGameDefaultLimitMinutes(),
                games: tiktokFreeGames.FREE_GAME_IDS.map(id => ({
                    id,
                    title: staticGameTitles[id] || id
                })),
                players: store.listTikTokFreeGamePlayers(date)
            }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                if (body.action === 'default-limit') {
                    const limitMinutes = Number(body.limitMinutes);
                    if (!Number.isSafeInteger(limitMinutes) || limitMinutes < 1 || limitMinutes > 1440) {
                        throw invalidAdminInput('La limite quotidienne par défaut doit être comprise entre 1 et 1 440 minutes.');
                    }
                    store.setFreeGameDefaultLimitMinutes(limitMinutes);
                } else if (body.action === 'player') {
                    const id = typeof body.id === 'string' ? body.id : '';
                    const limitMinutes = body.limitMinutes === null
                        ? null
                        : Number(body.limitMinutes);
                    if (!/^[a-f0-9]{64}$/.test(id) || typeof body.banned !== 'boolean' ||
                        (limitMinutes !== null &&
                            (!Number.isSafeInteger(limitMinutes) || limitMinutes < 1 || limitMinutes > 1440))) {
                        throw invalidAdminInput('Les réglages du pseudo TikTok sont invalides.');
                    }
                    if (!store.setTikTokFreeGamePlayerAccess(id, {
                        banned: body.banned,
                        limitMinutes
                    })) {
                        throw invalidAdminInput('Joueur TikTok introuvable.');
                    }
                } else {
                    throw invalidAdminInput('Action de gestion des jeux gratuits inconnue.');
                }
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de mise à jour des accès aux jeux gratuits :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible d’enregistrer les réglages des jeux gratuits.'
                        : error.message
                }));
            }
        }, 4096);
        return;
    }
    if (handleMedia(req, res, pathname, requestUrl.searchParams)) return;
    if (pathname === '/api/face-avatar-overlay-settings') {
        const username = getFaceAvatarOverlayUser(req);
        if (!username) {
            sendFaceAvatarOverlayJson(res, access.isAuthenticated(req) ? 403 : 401, {
                message: 'Cette option est réservée aux créateurs autorisés.'
            });
            return;
        }
        if (req.method === 'GET') {
            const settings = store.getCreatorAvatarOverlaySettings(username);
            const hasModel = Boolean(settings.modelId && settings.modelFormat &&
                fs.existsSync(getFaceAvatarOverlayModelPath(username, settings.modelId, settings.modelFormat)));
            sendFaceAvatarOverlayJson(res, 200, {
                enabled: settings.enabled,
                hasModel,
                modelFormat: hasModel ? settings.modelFormat : null,
                link: settings.token
                    ? `/avatar-face-tracker/index.html?token=${encodeURIComponent(settings.token)}`
                    : ''
            });
            return;
        }
        if (req.method !== 'POST') {
            sendFaceAvatarOverlayJson(res, 405, { message: 'Méthode non autorisée.' });
            return;
        }
        readJsonBody(req, res, body => {
            try {
                const current = store.getCreatorAvatarOverlaySettings(username);
                let settings;
                if (body.action === 'set-enabled' && typeof body.enabled === 'boolean') {
                    if (body.enabled && (!current.modelId || !current.modelFormat ||
                        !fs.existsSync(getFaceAvatarOverlayModelPath(username, current.modelId, current.modelFormat)))) {
                        sendFaceAvatarOverlayJson(res, 400, { message: 'Téléverse d’abord un modèle GLB ou VRM avec expressions faciales.' });
                        return;
                    }
                    settings = { ...current, enabled: body.enabled };
                } else if (body.action === 'create-link') {
                    if (!current.modelId || !current.modelFormat ||
                        !fs.existsSync(getFaceAvatarOverlayModelPath(username, current.modelId, current.modelFormat))) {
                        sendFaceAvatarOverlayJson(res, 400, { message: 'Téléverse d’abord un modèle GLB ou VRM avec expressions faciales.' });
                        return;
                    }
                    if (body.enabled !== true) {
                        sendFaceAvatarOverlayJson(res, 400, { message: 'Active l’avatar avant de créer son lien.' });
                        return;
                    }
                    settings = {
                        ...current,
                        enabled: true,
                        token: crypto.randomBytes(32).toString('hex')
                    };
                } else if (body.action === 'revoke-link') {
                    settings = { ...current, enabled: false, token: null };
                } else {
                    sendFaceAvatarOverlayJson(res, 400, { message: 'Réglage de l’avatar invalide.' });
                    return;
                }
                store.setCreatorAvatarOverlaySettings(username, settings);
                if (settings.token !== current.token || settings.enabled !== current.enabled) {
                    closeFaceAvatarSockets(username.toLowerCase());
                }
                sendFaceAvatarOverlayJson(res, 200, { success: true });
            } catch (error) {
                console.error('Échec de mise à jour de l’overlay d’avatar :', error.message);
                sendFaceAvatarOverlayJson(res, 500, { message: 'Impossible d’enregistrer ce réglage.' });
            }
        }, 2048);
        return;
    }
    if (pathname === '/api/face-avatar-overlay-model' && req.method === 'POST') {
        const username = getFaceAvatarOverlayUser(req);
        if (!username) {
            req.resume();
            sendFaceAvatarOverlayJson(res, access.isAuthenticated(req) ? 403 : 401, {
                message: 'Connecte-toi à un compte créateur autorisé pour téléverser un modèle.'
            });
            return;
        }
        receiveFaceAvatarOverlayModel(req, res, username);
        return;
    }
    if (pathname === '/api/face-avatar-overlay-model' && req.method === 'GET') {
        const token = requestUrl.searchParams.get('token');
        const owner = token
            ? store.getCreatorAvatarOverlayOwner(token)
            : getFaceAvatarOverlayUser(req);
        if (!owner || !canUseCreatorOverlay(owner)) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Avatar introuvable.');
            return;
        }
        const settings = store.getCreatorAvatarOverlaySettings(owner);
        if ((token && (!settings.enabled || settings.token !== token)) ||
            !settings.modelId || !settings.modelFormat) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Avatar introuvable.');
            return;
        }
        const modelPath = getFaceAvatarOverlayModelPath(owner, settings.modelId, settings.modelFormat);
        fs.readFile(modelPath, (error, model) => {
            if (error) {
                if (error.code !== 'ENOENT') console.error('Échec de lecture du modèle d’avatar :', error.message);
                res.writeHead(error.code === 'ENOENT' ? 404 : 500, { 'Cache-Control': 'no-store' });
                res.end(error.code === 'ENOENT' ? 'Avatar introuvable.' : 'Impossible de lire le modèle.');
                return;
            }
            if (!parseFaceAvatarOverlayGlb(model) || !hasFaceAvatarOverlayRig(model)) {
                console.error(`Le fichier de modèle d’avatar de ${owner} est invalide ou sans rig facial reconnu.`);
                res.writeHead(500, { 'Cache-Control': 'no-store' });
                res.end('Modèle d’avatar invalide.');
                return;
            }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Length': model.length,
                'Content-Type': 'model/gltf-binary',
                'Referrer-Policy': 'no-referrer',
                'X-Content-Type-Options': 'nosniff'
            });
            res.end(model);
        });
        return;
    }
    if (pathname === '/api/face-avatar-overlay-model') {
        res.writeHead(405, { 'Cache-Control': 'no-store' });
        res.end('Méthode non autorisée.');
        return;
    }
    if (pathname === '/avatar-face-tracker/index.html' && req.method === 'GET') {
        fs.readFile(path.join(__dirname, 'avatar-face-tracker', 'index.html'), (error, content) => {
            if (error) {
                res.writeHead(500, { 'Cache-Control': 'no-store' });
                res.end('Page de suivi facial introuvable.');
                return;
            }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer',
                'X-Content-Type-Options': 'nosniff'
            });
            res.end(content);
        });
        return;
    }
    if (pathname === '/api/progress-overlay-settings' && req.method === 'GET') {
        const owner = handleMedia.findOverlayOwner(requestUrl.searchParams.get('token'));
        if (!owner || !canUseCreatorOverlay(owner)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Lien overlay invalide ou accès révoqué.' }));
            return;
        }
        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ settings: getProgressOverlaySettings(owner) }));
        return;
    }
    if (pathname === '/api/progress-overlay-settings' && req.method === 'POST') {
        readJsonBody(req, res, body => {
            const owner = handleMedia.findOverlayOwner(body.token);
            if (!owner || !canUseCreatorOverlay(owner)) {
                res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Lien overlay invalide ou accès révoqué.' }));
                return;
            }
            try {
                const submittedSettings = body.layoutOnly === true
                    ? { layout: body.settings?.layout }
                    : body.settings;
                const settings = normalizeProgressOverlaySettings(
                    submittedSettings,
                    getProgressOverlaySettings(owner)
                );
                store.setCreatorProgressOverlaySettings(owner, settings);
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ settings }));
            } catch (error) {
                const status = error.statusCode || 400;
                if (status >= 500) console.error('Échec de sauvegarde des objectifs overlay :', error);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status >= 500 ? 'Impossible d’enregistrer les objectifs.' : error.message
                }));
            }
        }, 8192);
        return;
    }
    if (pathname === '/progress-overlay.html' && req.method === 'GET') {
        const previewOnly = requestUrl.searchParams.get('preview') === '1' &&
            !requestUrl.searchParams.has('token') &&
            !requestUrl.searchParams.has('edit');
        if (!previewOnly) {
            const owner = handleMedia.findOverlayOwner(requestUrl.searchParams.get('token'));
            if (!owner || !canUseCreatorOverlay(owner)) {
                res.writeHead(404, { 'Cache-Control': 'no-store' });
                res.end('Lien overlay invalide ou accès révoqué.');
                return;
            }
        }
        fs.readFile(path.join(__dirname, 'progress-overlay.html'), (error, content) => {
            if (error) { res.writeHead(500); res.end('Page introuvable.'); return; }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer'
            });
            res.end(content);
        });
        return;
    }
    if (pathname === '/overlay-texte-sang.html' && req.method === 'GET') {
        const owner = handleMedia.findOverlayOwner(requestUrl.searchParams.get('token'));
        if (!owner || !access.isAdminUser(owner)) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Lien overlay invalide ou accès réservé à l’administrateur.');
            return;
        }
        fs.readFile(path.join(__dirname, 'overlay-texte-sang.html'), (error, content) => {
            if (error) { res.writeHead(500); res.end('Page introuvable.'); return; }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer'
            });
            res.end(content);
        });
        return;
    }
    if (pathname === '/overlay-pentagramme.html' && req.method === 'GET') {
        const owner = handleMedia.findOverlayOwner(requestUrl.searchParams.get('token'));
        if (!owner || !access.isAdminUser(owner)) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Lien overlay invalide ou accès réservé à l’administrateur.');
            return;
        }
        fs.readFile(path.join(__dirname, 'overlay-pentagramme.html'), (error, content) => {
            if (error) { res.writeHead(500); res.end('Page introuvable.'); return; }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer'
            });
            res.end(content);
        });
        return;
    }
    if (pathname === '/overlay-mr-bean.html' && req.method === 'GET') {
        const owner = handleMedia.findOverlayOwner(requestUrl.searchParams.get('token'));
        if (!owner || !access.isAdminUser(owner)) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Lien overlay invalide ou accès réservé à l’administrateur.');
            return;
        }
        fs.readFile(path.join(__dirname, 'overlay-mr-bean.html'), (error, content) => {
            if (error) { res.writeHead(500); res.end('Page introuvable.'); return; }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer'
            });
            res.end(content);
        });
        return;
    }
    if (pathname === '/overlay-gryphon-agency-neon.html' && req.method === 'GET') {
        const owner = handleMedia.findOverlayOwner(requestUrl.searchParams.get('token'));
        if (!owner || !access.isAdminUser(owner)) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Lien overlay invalide ou accès réservé à l’administrateur.');
            return;
        }
        fs.readFile(path.join(__dirname, 'overlay-gryphon-agency-neon.html'), (error, content) => {
            if (error) { res.writeHead(500); res.end('Page introuvable.'); return; }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer'
            });
            res.end(content);
        });
        return;
    }
    if (pathname.startsWith('/overlay/') && req.method === 'GET') {
        const owner = handleMedia.findOverlayOwner(pathname.slice('/overlay/'.length));
        if (!owner) { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end('Lien overlay invalide ou révoqué.'); return; }
        fs.readFile(path.join(__dirname, 'media-overlay.html'), (error, content) => {
            if (error) { res.writeHead(500); res.end('Page introuvable.'); return; }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer'
            });
            res.end(content);
        });
        return;
    }
    if ((pathname === '/medias.html' || pathname === '/overlay-carrousel.html') && req.method === 'GET') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(302, { 'Cache-Control': 'no-store', Location: '/?connexion=requise' });
            res.end();
            return;
        }
        if (pathname === '/medias.html' && !canManageMedia(req)) {
            res.writeHead(302, { 'Cache-Control': 'no-store', Location: '/?acces=medias' });
            res.end();
            return;
        }
        fs.readFile(path.join(__dirname, 'medias.html'), (error, content) => {
            if (error) { res.writeHead(500); res.end('Page introuvable.'); return; }
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' });
            res.end(content);
        });
        return;
    }
    const avatarMatch = pathname.match(/^\/api\/tiktok-avatars\/([a-f0-9]{64})$/);
    if (avatarMatch && req.method === 'GET') {
        if (!access.canAccessGames(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store' });
            res.end();
            return;
        }
        const avatarKey = avatarMatch[1];
        const player = Object.values(store.listTikTokPlayers())
            .find(item => item.avatarKey === avatarKey);
        const avatarPath = store.getTikTokAvatarPath(avatarKey);
        const avatarTypeByExtension = {
            '.jpg': 'image/jpeg',
            '.png': 'image/png',
            '.webp': 'image/webp'
        };
        if (avatarPath) {
            const contentType = player?.avatarType ||
                avatarTypeByExtension[path.extname(avatarPath).toLowerCase()];
            res.writeHead(200, {
                'Cache-Control': 'private, max-age=86400',
                'Content-Type': contentType,
                'X-Content-Type-Options': 'nosniff'
            });
            fs.createReadStream(avatarPath).pipe(res);
            return;
        }
        downloadAvatarFromCloudinary(avatarKey).then(avatar => {
            if (!avatar) {
                res.writeHead(404, { 'Cache-Control': 'no-store' });
                res.end();
                return;
            }
            res.writeHead(200, {
                'Cache-Control': 'private, max-age=86400',
                'Content-Type': player?.avatarType || avatar.contentType,
                'X-Content-Type-Options': 'nosniff'
            });
            res.end(avatar.content);
        }).catch(() => {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end();
        });
        return;
    }
    if (pathname === '/api/tiktok-stars/leaderboard' && req.method === 'GET') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connexion à l’arcade requise.' }));
            return;
        }
        const query = new URL(req.url, 'http://localhost').searchParams;
        try {
            if (query.get('scope') === 'wallet') {
                // Portefeuille propre au compte connecté : jamais les soldes d'un autre compte.
                if (!access.canAccessGames(req)) {
                    res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Accès aux jeux requis.' }));
                    return;
                }
                const players = store.listTikTokStarLeaderboard(access.usernameForRequest(req))
                    .filter(player => player.totalEarned > 0 || player.totalSpent > 0 || player.balance > 0);
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ scope: 'wallet', players }));
                return;
            }
            if (query.get('scope') === 'total') {
                if (!access.isAdmin(req)) {
                    res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Le total des étoiles est réservé à l’administrateur.' }));
                    return;
                }
                const players = store.listTikTokStarLeaderboard();
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    scope: 'total',
                    totalOwed: players.reduce((sum, player) => sum + Math.max(0, Number(player.balance) || 0), 0),
                    playerCount: players.filter(player => player.balance > 0).length
                }));
                return;
            }
            if (query.get('scope') === 'all') {
                if (!access.isAdmin(req)) {
                    res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Le classement complet est réservé à l’administrateur.' }));
                    return;
                }
                const players = store.listTikTokStarLeaderboard();
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ scope: 'all', players }));
                return;
            }
            const player = store.getTikTokStarSummaryForAccount(access.usernameForRequest(req));
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ scope: 'self', player }));
        } catch (error) {
            console.error('Impossible de calculer le récapitulatif personnel des étoiles :', error.message);
            res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Impossible de calculer le récapitulatif des étoiles.' }));
        }
        return;
    }
    if (pathname === '/api/tiktok-stars/leaderboard/import' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'L’import du classement est réservé à l’administrateur.' }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                const result = store.importTikTokStarLeaderboard(body);
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    success: true,
                    updatedPlayers: result.updatedPlayers,
                    message: `Classement importé. ${result.updatedPlayers} correction(s) appliquée(s).`
                }));
            } catch (error) {
                res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: error.message || 'Fichier de classement invalide.' }));
            }
        }, 1024 * 1024);
        return;
    }
    if (pathname === '/api/wallet/import' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.canAccessGames(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connexion à l’arcade requise.' }));
            return;
        }
        const walletOwner = access.usernameForRequest(req).toLowerCase();
        readJsonBody(req, res, body => {
            const send = (status, payload) => {
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify(payload));
            };
            if (!body || body.format !== 'gryphon-wallet' || body.version !== 1 || !Array.isArray(body.players)) {
                return send(400, { message: 'Ce fichier n’est pas une sauvegarde de portefeuille compatible.' });
            }
            if (body.players.length > 5000) return send(400, { message: 'Trop de joueurs dans ce fichier.' });
            // Seul le portefeuille du compte connecté est modifié, jamais celui d'un autre compte.
            let updated = 0;
            let skipped = 0;
            for (const entry of body.players) {
                const handle = String(entry?.username || '').trim().replace(/^@/, '').toLowerCase();
                const target = Number(entry?.balance);
                if (!/^[a-z0-9._]{1,32}$/.test(handle) || !Number.isSafeInteger(target) || target < 0 || target > 10000000) {
                    skipped += 1;
                    continue;
                }
                let player = store.resolveTikTokPlayer(handle);
                if (!player) {
                    if (target === 0) continue;
                    store.creditBrowserStars({ username: handle, amount: target, gameId: '/import-portefeuille', transactionId: `import:${crypto.randomUUID()}`, owner: walletOwner });
                    updated += 1;
                    continue;
                }
                const delta = target - store.getWalletBalance(player, walletOwner);
                if (delta === 0) continue;
                const result = store.applyTikTokStarTransaction({
                    transactionId: `import:${crypto.randomUUID()}`,
                    playerId: player.id,
                    delta,
                    gameId: '/import-portefeuille',
                    reason: delta > 0 ? 'game-reward' : 'run',
                    owner: walletOwner
                });
                if (result.applied) updated += 1; else skipped += 1;
            }
            send(200, { success: true, updated, skipped, message: `Portefeuille importé : ${updated} solde(s) mis à jour${skipped ? `, ${skipped} ignoré(s)` : ''}.` });
        }, 1024 * 1024);
        return;
    }
    if (pathname === '/api/admin/stars-restore' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Réservé à l’administrateur.' }));
            return;
        }
        readJsonBody(req, res, body => {
            // Complète seulement : un solde n'est jamais abaissé, et les joueurs absents sont recréés.
            const players = Array.isArray(body.players) ? body.players.slice(0, 5000) : [];
            let restored = 0;
            let added = 0;
            for (const entry of players) {
                const target = Number(entry?.balance);
                if (!Number.isSafeInteger(target) || target < 1) continue;
                const handle = String(entry.username || '').trim().replace(/^@/, '').toLowerCase();
                const current = store.resolveTikTokPlayer(handle);
                const missing = target - (current ? current.stars : 0);
                if (missing < 1) continue;
                const result = store.creditBrowserStars({
                    username: handle,
                    amount: missing,
                    gameId: '/restauration-navigateur',
                    transactionId: `restore:${crypto.randomUUID()}`
                });
                if (result.applied) { restored += 1; added += missing; }
            }
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ restored, added }));
        }, 1024 * 1024);
        return;
    }
    if (pathname === '/api/admin/stars-adjust' && req.method === 'POST') {
        // Chaque membre règle uniquement les dettes de son propre portefeuille ; l'administrateur règle le sien.
        if (!access.isAuthenticated(req) || !access.canAccessGames(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connexion à l’arcade requise.' }));
            return;
        }
        const walletOwner = access.usernameForRequest(req).toLowerCase();
        readJsonBody(req, res, body => {
            const send = (status, payload) => {
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify(payload));
            };
            const handle = String(body.username || '').trim().replace(/^@/, '').toLowerCase();
            const target = Number(body.balance);
            if (!/^[a-z0-9._]{1,32}$/.test(handle)) return send(400, { message: 'Pseudo invalide.' });
            if (!Number.isSafeInteger(target) || target < 0 || target > 10000000) return send(400, { message: 'Solde invalide.' });
            let player = store.resolveTikTokPlayer(handle);
            if (!player) {
                if (target === 0) return send(200, { balance: 0, changed: false });
                store.creditBrowserStars({ username: handle, amount: target, gameId: '/ajustement-admin', transactionId: `adjust:${crypto.randomUUID()}`, owner: walletOwner });
                player = store.resolveTikTokPlayer(handle);
                return send(200, { balance: store.getWalletBalance(player, walletOwner), changed: true });
            }
            const current = store.getWalletBalance(player, walletOwner);
            const delta = target - current;
            if (delta === 0) return send(200, { balance: current, changed: false });
            const result = store.applyTikTokStarTransaction({
                transactionId: `adjust:${crypto.randomUUID()}`,
                playerId: player.id,
                delta,
                gameId: '/ajustement-admin',
                reason: delta > 0 ? 'game-reward' : 'run',
                owner: walletOwner
            });
            send(result.applied ? 200 : 409, { balance: result.balance, changed: result.applied });
        }, 4096);
        return;
    }
    if (pathname === '/api/admin/stars-collect' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.canAccessGames(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connexion à l’arcade requise.' }));
            return;
        }
        const walletOwner = access.usernameForRequest(req).toLowerCase();
        readJsonBody(req, res, body => {
            const entries = Array.isArray(body.entries) ? body.entries.slice(0, 5000) : [];
            let applied = 0;
            let skipped = 0;
            let total = 0;
            const results = [];
            for (const entry of entries) {
                const amount = Number(entry?.amount);
                const gameId = typeof entry?.gameId === 'string' ? entry.gameId : '';
                const transactionId = typeof entry?.transactionId === 'string' ? entry.transactionId : '';
                if (!Number.isSafeInteger(amount) || amount < 1 || amount > 250000 ||
                    !/^\/[a-zA-Z0-9._/-]{1,100}$/.test(gameId) ||
                    !/^[a-zA-Z0-9._:-]{1,128}$/.test(transactionId)) {
                    skipped += 1;
                    results.push(false);
                    continue;
                }
                const result = store.creditBrowserStars({ username: entry.username, amount, gameId, transactionId, absolute: entry.absolute === true, owner: walletOwner });
                if (result.applied) { applied += 1; total += amount; } else { skipped += 1; }
                results.push(Boolean(result.applied));
            }
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ applied, skipped, total, results }));
        }, 1024 * 1024);
        return;
    }
    if (pathname === '/api/tiktok-stars' && req.method === 'GET') {
        if (!access.canAccessGames(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connexion à l’arcade requise.' }));
            return;
        }
        const player = store.resolveTikTokPlayer(
            new URL(req.url, 'http://localhost').searchParams.get('player')
        );
        if (!player) {
            res.writeHead(404, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Profil TikTok introuvable sur un live connecté.' }));
            return;
        }
        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ player: getPublicTikTokPlayer(player, access.usernameForRequest(req)) }));
        return;
    }
    if (pathname === '/api/admin/machina-gifts' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Seul le compte administrateur peut attribuer ces cadeaux.' }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                const gifts = new Map([
                    [3007, { name: 'Dinosaure', amount: 1000 }],
                    [3008, { name: 'Batterie', amount: 1000 }],
                    [3009, { name: 'Rubans fleuris', amount: 1000 }],
                    [3001, { name: 'Couple puissant', amount: 2000 }],
                    [3002, { name: "Je t'offre une rose !", amount: 2000 }],
                    [3003, { name: 'Drift en voiture', amount: 3000 }],
                    [3004, { name: 'Pluie de météorites', amount: 3000 }],
                    [3005, { name: 'Fusil à Diamants', amount: 5000 }],
                    [3006, { name: "Elise l'éléphante", amount: 5000 }]
                ]);
                const gift = gifts.get(Number(body.giftId));
                const username = typeof body.username === 'string'
                    ? body.username.trim().replace(/^@/, '')
                    : '';
                if (!gift || !/^[a-zA-Z0-9._]{1,32}$/.test(username)) {
                    res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Cadeau ou pseudo TikTok invalide.' }));
                    return;
                }
                const owner = access.usernameForRequest(req).toLowerCase();
                const credit = store.creditBrowserStars({
                    username,
                    amount: gift.amount,
                    gameId: '/machina-cadeau-circulaire.html',
                    transactionId: `machina-gift:${gift.id || Number(body.giftId)}:${crypto.randomUUID()}`,
                    owner
                });
                const player = store.resolveTikTokPlayer(username);
                if (credit.skipped || !player || (!credit.applied && !credit.duplicate)) {
                    res.writeHead(404, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Pseudo TikTok introuvable dans le portefeuille.' }));
                    return;
                }
                const publicPlayer = getPublicTikTokPlayer(player, owner);
                for (const session of sessions.values()) {
                    const ownedByAccount = [...session.clients].some(client =>
                        authenticatedClientUsernames.get(client)?.toLowerCase() === owner);
                    if (ownedByAccount) broadcastSessionMessage(session, {
                        type: 'WALLET_BALANCE',
                        player: publicPlayer
                    });
                }
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true, gift: gift.name, player: publicPlayer }));
            } catch (error) {
                console.error('Échec de l’attribution d’un cadeau exclusif de Machina :', error);
                res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Impossible d’attribuer ce cadeau. Vérifie le portefeuille et réessaie.' }));
            }
        }, 16 * 1024);
        return;
    }
    if (pathname === '/api/tiktok-stars' && req.method === 'POST') {
        if (!access.canAccessGames(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connexion à l’arcade requise.' }));
            return;
        }
        readJsonBody(req, res, body => {
            const gameId = typeof body.gameId === 'string' ? body.gameId : '';
            const uploadedGameMatch = gameId.match(/^\/uploaded-games\/([a-f0-9-]{36})$/i);
            const canonicalGameId = gameRouteIds.get(gameId) || uploadedGameMatch?.[1] || gameId;
            if (body.action !== 'award' ||
                !/^(?:\/[a-zA-Z0-9._/-]{1,100}|[a-f0-9-]{36})$/.test(canonicalGameId) ||
                !access.canAccessGames(req, canonicalGameId)) {
                res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Récompense non autorisée pour ce jeu.' }));
                return;
            }
            const amount = Number(body.amount);
            const transactionId = typeof body.transactionId === 'string' ? body.transactionId : '';
            if (!Number.isSafeInteger(amount) || amount < 1 || amount > 250000 ||
                !/^[a-zA-Z0-9._:-]{1,128}$/.test(transactionId)) {
                res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Récompense invalide.' }));
                return;
            }
            const player = store.resolveTikTokPlayer(body.playerId || body.username);
            const accountName = access.usernameForRequest(req).toLowerCase();
            const appearedOnOwnerLive = player && [...sessions.values()].some(session =>
                session.isLive &&
                session.seenPlayerIds?.has(player.id) &&
                [...session.clients].some(client =>
                    authenticatedClientUsernames.get(client)?.toLowerCase() === accountName));
            if (!appearedOnOwnerLive && access.isAdmin(req)) {
                const credit = store.creditBrowserStars({
                    username: body.username || body.playerId,
                    amount,
                    gameId: canonicalGameId,
                    transactionId,
                    owner: accountName
                });
                const creditedPlayer = store.resolveTikTokPlayer(body.username || body.playerId);
                if (credit.skipped || !creditedPlayer || (!credit.applied && !credit.duplicate)) {
                    res.writeHead(404, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Pseudo TikTok non valide pour le portefeuille.' }));
                    return;
                }
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ applied: credit.applied, duplicate: credit.duplicate, player: getPublicTikTokPlayer(creditedPlayer, accountName) }));
                return;
            }
            if (!appearedOnOwnerLive) {
                res.writeHead(404, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Le joueur doit apparaître sur un live TikTok connecté avant de recevoir des étoiles.' }));
                return;
            }
            const result = store.applyTikTokStarTransaction({
                transactionId,
                playerId: player.id,
                delta: amount,
                gameId: canonicalGameId,
                reason: 'game-reward',
                owner: accountName
            });
            if (!result.applied && !result.duplicate) {
                res.writeHead(409, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'La récompense n’a pas pu être enregistrée.' }));
                return;
            }
            const updatedPlayer = store.resolveTikTokPlayer(player.id);
            const publicPlayer = getPublicTikTokPlayer(updatedPlayer, accountName);
            for (const session of sessions.values()) {
                const ownedByAccount = [...session.clients].some(client =>
                    authenticatedClientUsernames.get(client)?.toLowerCase() === accountName);
                if (ownedByAccount) {
                    broadcastSessionMessage(session, {
                        type: 'WALLET_BALANCE',
                        player: publicPlayer
                    });
                }
            }
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                applied: result.applied,
                duplicate: result.duplicate,
                player: publicPlayer
            }));
        });
        return;
    }
    if (pathname === '/api/machina-background' && req.method === 'GET') {
        try {
            let backgroundUrl = DEFAULT_MACHINA_BACKGROUND_URL;
            if (fs.existsSync(machinaBackgroundFile)) {
                const settings = JSON.parse(fs.readFileSync(machinaBackgroundFile, 'utf8'));
                let parsedBackground;
                try {
                    parsedBackground = new URL(settings.backgroundUrl);
                } catch {
                    throw new Error('Stored Machina background URL is invalid.');
                }
                if (parsedBackground.protocol !== 'https:' || parsedBackground.username || parsedBackground.password) {
                    throw new Error('Stored Machina background URL is invalid.');
                }
                backgroundUrl = parsedBackground.href;
            }
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ backgroundUrl }));
        } catch (error) {
            console.error('Échec de lecture du fond animé de Machina :', error);
            res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Impossible de charger le réglage du fond animé.' }));
        }
        return;
    }
    if (pathname === '/api/machina-background' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Seul le compte administrateur peut modifier le fond animé.' }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                if (typeof body.backgroundUrl !== 'string' || body.backgroundUrl.length > 2048) {
                    throw invalidAdminInput('URL de fond animé invalide.');
                }
                let backgroundUrl;
                try {
                    const parsed = new URL(body.backgroundUrl);
                    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
                        throw new Error('Use an HTTPS URL without embedded credentials.');
                    }
                    backgroundUrl = parsed.href;
                } catch {
                    throw invalidAdminInput('Saisis une URL HTTPS valide pour le fond animé.');
                }
                fs.mkdirSync(path.dirname(machinaBackgroundFile), { recursive: true });
                const temporaryFile = `${machinaBackgroundFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
                fs.writeFileSync(temporaryFile, JSON.stringify({ backgroundUrl }), { flag: 'wx', mode: 0o600 });
                fs.renameSync(temporaryFile, machinaBackgroundFile);
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true, backgroundUrl }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de sauvegarde du fond animé de Machina :', error);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible d’enregistrer le fond animé dans le stockage persistant.'
                        : error.message
                }));
            }
        }, 8 * 1024);
        return;
    }
    if (pathname === '/api/arcade-treasure-overlay-status' && req.method === 'GET') {
        const token = new URL(req.url, 'http://localhost').searchParams.get('token') || '';
        const owner = store.getCreatorTreasureOverlayOwner(token);
        if (!owner) {
            res.writeHead(404, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Lien overlay invalide.' }));
            return;
        }
        const settings = store.getCreatorSettings(owner);
        if (!hasTreasureOverlayAccess(owner)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'L’accès à cet overlay a expiré ou a été révoqué.' }));
            return;
        }
        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
            owner,
            username: getTreasureOverlayTikTokUsername(owner),
            enabled: settings.arcadeTreasureChestEnabled === true,
            resetAt: Number.isSafeInteger(settings.arcadeTreasureGiftResetAt)
                ? settings.arcadeTreasureGiftResetAt
                : 0,
            layout: settings.arcadeTreasureLayout || DEFAULT_TREASURE_LAYOUT
        }));
        return;
    }
    if (pathname === '/api/arcade-treasure-reset' && req.method === 'POST') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connecte-toi pour vider le coffre au trésor.' }));
            return;
        }
        const owner = access.usernameForRequest(req);
        if (!hasTreasureOverlayAccess(owner)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Tu n’as pas accès au coffre au trésor.' }));
            return;
        }
        const resetAt = store.resetCreatorTreasureGifts(owner);
        const message = JSON.stringify({ type: 'RESET_TREASURE_GIFTS', resetAt });
        for (const [socket, socketOwner] of treasureOverlaySocketOwners) {
            if (socketOwner.toLowerCase() === owner.toLowerCase() && socket.readyState === WebSocket.OPEN) {
                try {
                    socket.send(message);
                } catch (error) {
                    console.warn('La commande de vidage du coffre n’a pas été envoyée à une source connectée :', error.message);
                }
            }
        }
        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: true, resetAt }));
        return;
    }
    if (pathname === '/api/arcade-treasure-layout' && req.method === 'POST') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connecte-toi pour enregistrer la position du coffre.' }));
            return;
        }
        readJsonBody(req, res, body => {
            const layout = body.layout;
            if (!layout || typeof layout !== 'object' || Array.isArray(layout) ||
                !Number.isFinite(layout.x) || layout.x < 0 || layout.x > 100 ||
                !Number.isFinite(layout.y) || layout.y < 0 || layout.y > 100 ||
                !Number.isFinite(layout.width) || layout.width < 12 || layout.width > 90 ||
                (layout.giftSize !== undefined &&
                    (!Number.isFinite(layout.giftSize) || layout.giftSize < 24 || layout.giftSize > 144))) {
                res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'La position de la zone ou la taille des cadeaux est invalide.' }));
                return;
            }
            const normalizedLayout = {
                x: Math.round(layout.x * 10) / 10,
                y: Math.round(layout.y * 10) / 10,
                width: Math.round(layout.width * 10) / 10,
                giftSize: Number.isFinite(layout.giftSize)
                    ? Math.round(layout.giftSize)
                    : DEFAULT_TREASURE_LAYOUT.giftSize
            };
            const owner = access.usernameForRequest(req);
            store.setCreatorTreasureLayout(owner, normalizedLayout);
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ layout: normalizedLayout }));
        });
        return;
    }
    if (pathname === '/api/arcade-treasure-overlay-link' && req.method === 'POST') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connecte-toi pour créer ton lien overlay.' }));
            return;
        }
        readJsonBody(req, res, body => {
            const owner = access.usernameForRequest(req);
            const tiktokUsername = resolveCreatorOverlayTikTokUsername(
                owner,
                store.getAccountLiveTts(owner)?.username || body.tiktokUsername
            );
            if (!/^[a-zA-Z0-9._]{1,32}$/.test(tiktokUsername)) {
                res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Saisis un pseudo TikTok valide (1 à 32 caractères).' }));
                return;
            }
            const currentSettings = store.getCreatorSettings(owner);
            const token = currentSettings.arcadeTreasureOverlayToken || crypto.randomBytes(32).toString('hex');
            const usernameChanged = currentSettings.arcadeTreasureTikTokUsername !== tiktokUsername;
            store.setCreatorTreasureOverlaySettings(owner, tiktokUsername, token);
            if (usernameChanged) closeTreasureOverlaySockets(owner);
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                url: `/arcade-treasure-overlay.html?token=${encodeURIComponent(token)}`,
                tiktokUsername
            }));
        });
        return;
    }
    if (pathname === '/api/session' && req.method === 'GET') {
        const session = access.getSessionContext(req);
        const {
            authenticated,
            configured,
            isAdmin,
            username,
            hasSubscription,
            accessExpiresAt,
            canUseTts,
            canAccessGames,
            creatorSettings,
            creatorTts,
            roomNumber
        } = session;
        res.writeHead(200, {
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8'
        });
        res.end(JSON.stringify({
            authenticated,
            configured,
            isAdmin,
            isPrimaryAdmin: access.isPrimaryAdmin(req),
            username,
            hasSubscription,
            accessExpiresAt,
            serverNow: Date.now(),
            canUseTts,
            canAccessGames,
            arcadeBigGiftOverlayEnabled: username
                ? creatorSettings.arcadeBigGiftOverlayEnabled !== false
                : false,
            arcadeTreasureChestEnabled: username
                ? creatorSettings.arcadeTreasureChestEnabled === true
                : false,
            arcadeTreasureLayoutEditing: username
                ? creatorSettings.arcadeTreasureLayoutEditing === true
                : false,
            arcadeTreasureTikTokUsername: username
                ? getTreasureOverlayTikTokUsername(username)
                : '',
            arcadeTreasureOverlayToken: username
                ? creatorSettings.arcadeTreasureOverlayToken || ''
                : '',
            arcadeTreasureLayout: creatorSettings.arcadeTreasureLayout || DEFAULT_TREASURE_LAYOUT,
            creatorTts: creatorTts
                ? { active: true, username: creatorTts.username }
                : { active: false, username: null },
            roomNumber
        }));
        return;
    }
    if (pathname === '/api/arcade-effects-settings' && req.method === 'POST') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connecte-toi pour modifier les overlays Griffon Arcade.' }));
            return;
        }
        readJsonBody(req, res, body => {
            const hasBigGiftSetting = Object.prototype.hasOwnProperty.call(body, 'arcadeBigGiftOverlayEnabled');
            const hasTreasureSetting = Object.prototype.hasOwnProperty.call(body, 'arcadeTreasureChestEnabled');
            const hasTreasureLayoutEditingSetting = Object.prototype.hasOwnProperty.call(body, 'arcadeTreasureLayoutEditing');
            if ((!hasBigGiftSetting && !hasTreasureSetting && !hasTreasureLayoutEditingSetting) ||
                (hasBigGiftSetting && typeof body.arcadeBigGiftOverlayEnabled !== 'boolean') ||
                (hasTreasureSetting && typeof body.arcadeTreasureChestEnabled !== 'boolean') ||
                (hasTreasureLayoutEditingSetting && typeof body.arcadeTreasureLayoutEditing !== 'boolean')) {
                res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Le réglage des overlays est invalide.' }));
                return;
            }
            if (hasBigGiftSetting && !access.canAccessGames(req)) {
                res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'L’effet cadeau interactif nécessite un accès aux jeux.' }));
                return;
            }
            const username = access.usernameForRequest(req);
            if (hasBigGiftSetting) {
                store.setCreatorArcadeBigGiftOverlayEnabled(username, body.arcadeBigGiftOverlayEnabled);
            }
            if (hasTreasureSetting) {
                store.setCreatorArcadeTreasureChestEnabled(username, body.arcadeTreasureChestEnabled);
                if (!body.arcadeTreasureChestEnabled) closeTreasureOverlaySockets(username);
            }
            if (hasTreasureLayoutEditingSetting) {
                store.setCreatorTreasureLayoutEditing(username, body.arcadeTreasureLayoutEditing);
            }
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            const result = {};
            if (hasBigGiftSetting) result.arcadeBigGiftOverlayEnabled = body.arcadeBigGiftOverlayEnabled;
            if (hasTreasureSetting) result.arcadeTreasureChestEnabled = body.arcadeTreasureChestEnabled;
            if (hasTreasureLayoutEditingSetting) result.arcadeTreasureLayoutEditing = body.arcadeTreasureLayoutEditing;
            res.end(JSON.stringify(result));
        });
        return;
    }
    if (pathname === '/api/live-alerts' && req.method === 'GET') {
        if (!access.isAdmin(req)) {
            res.writeHead(access.isAuthenticated(req) ? 403 : 401, {
                'Cache-Control': 'no-store',
                'Content-Type': 'application/json; charset=utf-8'
            });
            res.end(JSON.stringify({ message: 'Connecte-toi au compte administrateur pour gérer ces alertes.' }));
            return;
        }
        res.writeHead(200, {
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8'
        });
        res.end(JSON.stringify({
            tiktokUsername: liveAlertTikTokUsername,
            publicKey: liveAlertVapidKeys.publicKey
        }));
        return;
    }
    if (pathname === '/api/live-alerts' && req.method === 'POST') {
        if (!access.isAdmin(req)) {
            res.writeHead(access.isAuthenticated(req) ? 403 : 401, {
                'Cache-Control': 'no-store',
                'Content-Type': 'application/json; charset=utf-8'
            });
            res.end(JSON.stringify({ message: 'Connecte-toi au compte administrateur pour gérer ces alertes.' }));
            return;
        }
        readJsonBody(req, res, async body => {
            const username = liveAlertTikTokUsername;
            if (body.action === 'subscribe') {
                const subscription = body.subscription;
                const keys = subscription?.keys;
                if (!validPushEndpoint(subscription?.endpoint) ||
                    !keys || typeof keys !== 'object' ||
                    typeof keys.p256dh !== 'string' || !/^[a-zA-Z0-9_-]{40,200}$/.test(keys.p256dh) ||
                    typeof keys.auth !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(keys.auth)) {
                    res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Abonnement push invalide.' }));
                    return;
                }
                try {
                    const devices = store.saveLiveAlertPushSubscription(username, {
                        endpoint: subscription.endpoint,
                        keys: { p256dh: keys.p256dh, auth: keys.auth }
                    });
                    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ success: true, devices }));
                } catch (error) {
                    console.error('Impossible d’enregistrer l’appareil pour les alertes live :', error);
                    res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Impossible d’enregistrer cet appareil.' }));
                }
                return;
            }
            if (body.action === 'unsubscribe') {
                if (!validPushEndpoint(body.endpoint)) {
                    res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Adresse d’abonnement invalide.' }));
                    return;
                }
                try {
                    const removed = store.removeLiveAlertPushSubscription(username, body.endpoint);
                    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ success: true, removed }));
                } catch (error) {
                    console.error('Impossible de désinscrire l’appareil des alertes live :', error);
                    res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Impossible de désactiver les alertes sur cet appareil.' }));
                }
                return;
            }
            if (body.action === 'test') {
                try {
                    const result = await sendLiveStartAlert({ test: true });
                    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ success: true, devices: result.sent }));
                } catch (error) {
                    console.error('Échec du test des alertes TikTok :', error);
                    res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Impossible d’envoyer l’alerte de test.' }));
                }
                return;
            }
            res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Action d’alerte inconnue.' }));
        }, 12 * 1024);
        return;
    }
    if (pathname === '/api/presence' && req.method === 'POST') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connexion requise.' }));
            return;
        }
        readJsonBody(req, res, body => {
            const clientId = typeof body.clientId === 'string' ? body.clientId : '';
            if (!/^[a-f0-9-]{36}$/i.test(clientId) ||
                (body.action !== 'heartbeat' && body.action !== 'leave')) {
                res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Signal de présence invalide.' }));
                return;
            }
            const username = access.usernameForRequest(req);
            store.recordDailyUsage(username, getApplicationDate());
            if (body.action === 'leave') {
                if (applicationPresence.get(clientId)?.username === username) {
                    applicationPresence.delete(clientId);
                }
            } else {
                const game = typeof body.game === 'string' &&
                    /^\/[a-zA-Z0-9._/-]{1,100}$/.test(body.game)
                    ? body.game
                    : '/';
                const existing = applicationPresence.get(clientId);
                applicationPresence.set(clientId, {
                    username,
                    game,
                    connectedAt: existing?.username === username ? existing.connectedAt : Date.now(),
                    gameStartedAt: existing?.username === username && existing.game === game
                        ? existing.gameStartedAt || existing.connectedAt
                        : Date.now(),
                    ...(existing?.username === username && existing.roomNumberOverride !== undefined
                        ? { roomNumberOverride: existing.roomNumberOverride }
                        : {}),
                    lastSeenAt: Date.now()
                });
            }
            res.writeHead(204, { 'Cache-Control': 'no-store' });
            res.end();
        });
        return;
    }
    if (pathname === '/api/tts/voices' && req.method === 'GET') {
        const sourceToken = typeof req.headers['x-live-tts-token'] === 'string'
            ? req.headers['x-live-tts-token']
            : '';
        const liveSource = sourceToken ? getLiveTtsSource(sourceToken) : null;
        if (sourceToken && !liveSource) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Lien de source audio invalide ou révoqué.' }));
            return;
        }
        if (liveSource && !canUseCreatorTts(liveSource.accountUsername)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'L’accès au TTS a expiré ou a été révoqué.' }));
            return;
        }
        const primaryAdmin = liveSource
            ? access.isPrimaryAdminUser(liveSource.accountUsername)
            : access.isPrimaryAdmin(req);
        res.writeHead(200, {
            'Cache-Control': primaryAdmin ? 'private, no-store' : 'public, max-age=3600',
            'Content-Type': 'application/json; charset=utf-8'
        });
        res.end(JSON.stringify(ttsVoices.getCatalog(primaryAdmin)));
        return;
    }
    if (pathname === '/api/admin/tts/reference' && req.method === 'GET') {
        if (!access.isPrimaryAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à l’administrateur principal.' }));
            return;
        }
        ttsVoices.hasVoiceReference().then(available => {
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                configured: ttsVoices.getCatalog(true).voices.some(voice => voice.id === ttsVoices.CLONED_VOICE_ID),
                available
            }));
        }).catch(error => {
            res.writeHead(503, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: error.message }));
        });
        return;
    }
    if (pathname === '/api/admin/tts/reference' && req.method === 'PUT') {
        if (!access.isPrimaryAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à l’administrateur principal.' }));
            return;
        }
        const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (contentType !== 'audio/mpeg') {
            res.writeHead(415, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Envoie un fichier MP3.' }));
            return;
        }
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > 10 * 1024 * 1024) {
                tooLarge = true;
                chunks.length = 0;
            } else if (!tooLarge) {
                chunks.push(chunk);
            }
        });
        req.on('end', async () => {
            if (tooLarge) {
                res.writeHead(413, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Le fichier de référence ne doit pas dépasser 10 Mo.' }));
                return;
            }
            const audio = Buffer.concat(chunks);
            const isMp3 = audio.length >= 3 &&
                (audio.subarray(0, 3).toString('ascii') === 'ID3' ||
                    (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0));
            if (!isMp3) {
                res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: 'Le fichier envoyé ne semble pas être un MP3 valide.' }));
                return;
            }
            try {
                const result = await ttsVoices.uploadVoiceReference(audio);
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify(result));
            } catch (error) {
                const status = error.statusCode || 502;
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: error.message }));
            }
        });
        return;
    }
    if (pathname === '/api/tts/speak' && req.method === 'POST') {
        readJsonBody(req, res, async body => {
            try {
                const hasSourceToken = Object.prototype.hasOwnProperty.call(body, 'token');
                let owner;
                if (hasSourceToken) {
                    const source = getLiveTtsSource(body.token);
                    if (!source) {
                        res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ message: 'Lien de source audio invalide ou révoqué.' }));
                        return;
                    }
                    owner = source.accountUsername;
                    if (typeof owner !== 'string' || !owner.trim() || !canUseCreatorTts(owner)) {
                        res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ message: 'L’accès au TTS a expiré ou a été révoqué.' }));
                        return;
                    }
                } else {
                    if (!access.isAuthenticated(req)) {
                        res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ message: 'Connexion requise pour utiliser cette voix.' }));
                        return;
                    }
                    owner = access.usernameForRequest(req);
                    if (!canUseCreatorTts(owner)) {
                        res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ message: 'Un abonnement actif est requis pour utiliser le TTS.' }));
                        return;
                    }
                }

                if (!ttsVoices.hasVoice(body.voiceId, access.isPrimaryAdminUser(owner))) {
                    res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'La voix sélectionnée n’est pas disponible.' }));
                    return;
                }
                if (typeof body.text !== 'string' || !body.text.trim() ||
                    body.text.length > ttsVoices.MAX_TEXT_LENGTH) {
                    res.writeHead(400, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: `Le texte doit contenir de 1 à ${ttsVoices.MAX_TEXT_LENGTH} caractères.` }));
                    return;
                }
                if (!consumeTtsRequestBudget(owner.toLocaleLowerCase())) {
                    res.writeHead(429, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ message: 'Trop de demandes TTS. Réessaie dans une minute.' }));
                    return;
                }
                const audio = await ttsVoices.synthesizeSpeech(body.voiceId, body.text);
                res.writeHead(200, {
                    'Cache-Control': 'no-store',
                    'Content-Length': audio.length,
                    'Content-Type': body.voiceId === ttsVoices.CLONED_VOICE_ID ? 'audio/wav' : 'audio/mpeg',
                    'X-Content-Type-Options': 'nosniff'
                });
                res.end(audio);
            } catch (error) {
                const status = error.statusCode || 502;
                if (status === 502) console.error('Échec de synthèse d’une voix TTS :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 400 || status === 503
                        ? error.message
                        : 'Impossible de générer la voix TTS sélectionnée.'
                }));
            }
        }, 4096);
        return;
    }
    if (pathname === '/api/account/live-tts' &&
        (req.method === 'GET' || req.method === 'POST')) {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connexion requise.' }));
            return;
        }
        const username = access.usernameForRequest(req);
        if (!canUseCreatorTts(username)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Un abonnement actif est requis et l’accès TTS ne doit pas avoir été révoqué par l’administrateur.' }));
            return;
        }
        if (req.method === 'GET') {
            const source = store.getAccountLiveTts(username);
            const creatorSettings = store.getCreatorSettings(username);
            const tiktokUsername = source?.username || creatorSettings.tiktokUsername || null;
            const tiktokSessionKey = String(tiktokUsername || '').toLocaleLowerCase();
            const tiktokSession = sessions.get(tiktokSessionKey);
            const isCentralTikTokSession = tiktokSessionKey === centralTikTokSessionKey;
            const liveConnected = Boolean(tiktokSessionKey &&
                (isCentralTikTokSession ? centralTikTokConnected : tiktokSession?.isLive));
            const roomId = isCentralTikTokSession
                ? centralTikTokRoomId
                : tiktokSession?.roomId || null;
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                active: Boolean(source),
                revoked: !access.isAdminUser(username) &&
                    store.isAccountTtsLinkRevoked(username) &&
                    !access.hasActiveSubscription(store.getAccount(username)),
                username: tiktokUsername,
                locked: creatorSettings.locked === true,
                roomNumber: getCreatorRoomNumber(username),
                liveConnected,
                roomId
            }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                if (store.getCreatorSettings(username).locked === true) {
                    const error = new Error('Les réglages de ce membre sont verrouillés. Contacte l’administrateur pour les modifier.');
                    error.statusCode = 403;
                    throw error;
                }
                const existing = store.getAccountLiveTts(username);
                if (body.action === 'revoke') {
                    const error = new Error('Seul l’administrateur peut révoquer un lien TTS.');
                    error.statusCode = 403;
                    throw error;
                }
                if (!['create', 'replace'].includes(body.action)) throw invalidAdminInput('Action TTS inconnue.');
                if (existing && body.action === 'create') {
                    const error = new Error('Un lien TTS est déjà actif. Choisis l’action de remplacement.');
                    error.statusCode = 409;
                    throw error;
                }
                if (!existing && body.action === 'replace') {
                    const error = new Error('Aucun lien TTS actif à remplacer. Crée ton premier lien.');
                    error.statusCode = 409;
                    throw error;
                }
                if (!access.isAdminUser(username) &&
                    store.isAccountTtsLinkRevoked(username) &&
                    !access.hasActiveSubscription(store.getAccount(username))) {
                    const error = new Error('Le lien TTS a été révoqué par l’administrateur. Contacte-le pour rétablir ton accès.');
                    error.statusCode = 403;
                    throw error;
                }
                const previousTikTokUsername =
                    store.getCreatorSettings(username).tiktokUsername || existing?.username || '';
                const result = createAccountLiveTts(username, body.username);
                store.setCreatorTiktokUsername(username, result.username);
                store.setAccountTtsLinkRevoked(username, false);
                if (previousTikTokUsername.toLocaleLowerCase() !== result.username.toLocaleLowerCase()) {
                    closeCreatorTikTokOverlaySockets(username);
                }
                if (existing) {
                    closeAccountLiveTtsSockets(username);
                    closeTtsControlSockets(username);
                }
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true, ...result }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de configuration du TTS du créateur :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible de configurer le TTS. Vérifie le stockage persistant.'
                        : error.message
                }));
            }
        });
        return;
    }
    if (pathname === '/api/admin/dashboard-layout' &&
        (req.method === 'GET' || req.method === 'POST')) {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        const username = access.usernameForRequest(req);
        if (req.method === 'GET') {
            const layout = normalizeAdminDashboardLayout(
                store.getAdminDashboardLayout(username, 'gryphon.agency')
            );
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ layout }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                const layout = normalizeAdminDashboardLayout(body.layout);
                store.saveAdminDashboardLayout(username, layout);
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true, layout }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de sauvegarde du tableau de bord :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible d’enregistrer la disposition du tableau de bord.'
                        : error.message
                }));
            }
        }, 32 * 1024);
        return;
    }
    if (pathname === '/api/admin/creators' &&
        (req.method === 'GET' || req.method === 'POST')) {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        if (req.method === 'GET') {
            const connections = getActivePresence();
            const hostUsername = access.usernameForRequest(req);
            const hostRoomNumber = getCreatorRoomNumber(hostUsername) || 1;
            const activeTtsSources = store.listAccountLiveTtsSources()
                .filter(([accountUsername]) => canUseCreatorOverlay(accountUsername))
                .map(([accountUsername, source]) => ({
                    accountUsername,
                    username: source.username,
                    legacy: false
                }));
            const legacySource = store.getLiveTtsSource();
            if (legacySource?.accountUsername && canUseCreatorOverlay(legacySource.accountUsername)) {
                activeTtsSources.unshift({
                    accountUsername: legacySource.accountUsername,
                    username: legacySource.username,
                    legacy: true
                });
            }
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                creators: listCreatorAccounts(),
                gameCatalog: getGameCatalog(),
                hostUsername,
                hostRoomNumber,
                roomMembers: connections.filter(connection => connection.roomNumber === hostRoomNumber),
                onlineCount: new Set(connections.map(connection => connection.username.toLowerCase())).size,
                dailyUniqueUsers: store.getDailyUsageCount(getApplicationDate()),
                dailyUsageDate: getApplicationDate(),
                activeTtsSources,
                connections
            }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                if (body.action === 'manual-create') {
                    const username = typeof body.username === 'string'
                        ? body.username.trim().toLowerCase()
                        : '';
                    const password = typeof body.password === 'string' ? body.password : '';
                    const durationDays = Number(body.durationDays);
                    if (!/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
                        access.isAdminUser(username)) {
                        throw invalidAdminInput('Choisis un identifiant valide qui n’est pas déjà utilisé.');
                    }
                    if (!Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
                        throw invalidAdminInput('La durée d’accès doit être un nombre entier de 1 à 3 650 jours.');
                    }
                    const existingAccount = store.getAccount(username);
                    if (existingAccount) {
                        if (existingAccount.accessMode !== 'MANUAL' &&
                            access.hasActiveSubscription(existingAccount)) {
                            throw invalidAdminInput('Ce compte a un abonnement actif. Gère son accès dans sa fiche membre.');
                        }
                        const renewed = store.grantManualAccess(username, durationDays);
                        if (!renewed) {
                            throw invalidAdminInput('Impossible de réactiver ce compte.');
                        }
                        store.setCreatorServiceAccess(username, 'games', true);
                        store.setCreatorServiceAccess(username, 'tts', true);
                        access.revokeUserSessions(username);
                        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({
                            success: true,
                            username,
                            ...renewed,
                            renewed: true
                        }));
                        return;
                    }

                    if (access.hasConfiguredUser(username)) {
                        store.restoreCreatorAccess(username);
                        store.setCreatorServiceAccess(username, 'games', true);
                        store.setCreatorServiceAccess(username, 'tts', true);
                        access.revokeUserSessions(username);
                        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({
                            success: true,
                            username,
                            accessExpiresAt: null,
                            configuredAccount: true
                        }));
                        return;
                    }

                    if (password.length < 12 || password.length > 256) {
                        throw invalidAdminInput('Le mot de passe doit contenir de 12 à 256 caractères.');
                    }
                    const salt = crypto.randomBytes(16).toString('hex');
                    const createdAt = new Date();
                    const accessExpiresAt = new Date(createdAt.getTime() + durationDays * 24 * 60 * 60 * 1000);
                    const created = store.createManualAccount(username, {
                        salt,
                        passwordHash: crypto.scryptSync(password, salt, 64).toString('hex'),
                        status: 'ACTIVE',
                        subscriptionId: null,
                        plan: 'Accès manuel',
                        accessMode: 'MANUAL',
                        createdAt: createdAt.toISOString(),
                        accessExpiresAt: accessExpiresAt.toISOString(),
                        durationDays,
                        updatedAt: createdAt.toISOString()
                    });
                    if (!created) {
                        throw invalidAdminInput('Choisis un identifiant valide qui n’est pas déjà utilisé.');
                    }
                    store.setCreatorServiceAccess(username, 'games', true);
                    store.setCreatorServiceAccess(username, 'tts', true);
                    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({
                        success: true,
                        username,
                        durationDays,
                        accessExpiresAt: accessExpiresAt.toISOString()
                    }));
                    return;
                }
                const username = typeof body.accountUsername === 'string'
                    ? body.accountUsername.trim().toLowerCase()
                    : '';
                if (!/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
                    store.isCreatorRemoved(username) ||
                    (!access.hasConfiguredUser(username) && !store.getAccount(username))) {
                    throw invalidAdminInput('Compte créateur introuvable.');
                }
                if (access.isAdminUser(username) &&
                    !['tts-create', 'tts-revoke', 'room', 'room-access', 'room-close', 'room-open',
                        'service-access', 'settings-lock', 'presence-room',
                        'progress-overlay-visibility', 'like-avatar-overlay'].includes(body.action)) {
                    throw invalidAdminInput('La protection de l’administrateur principal ne peut pas être modifiée ici.');
                }
                if (body.action === 'settings-lock') {
                    const settings = store.getCreatorSettings(username);
                    if (access.isAdminUser(username) || typeof body.locked !== 'boolean' ||
                        (settings.locked === true && body.locked)) {
                        throw invalidAdminInput('Le verrouillage des réglages de ce compte est impossible.');
                    }
                    if (body.locked) {
                        const roomNumber = body.roomNumber;
                        const gameCatalog = getGameCatalog();
                        if (roomNumber !== null &&
                            (!Number.isInteger(roomNumber) || roomNumber < 1 || roomNumber > 9999)) {
                            throw invalidAdminInput('Le numéro de salon doit être compris entre 1 et 9999.');
                        }
                        if (roomNumber !== null && !canUseCreatorRoom(username)) {
                            throw invalidAdminInput('Un abonnement actif ou un compte créé manuellement par l’administrateur est requis pour attribuer un salon.');
                        }
                        const tiktokUsername = typeof body.tiktokUsername === 'string'
                            ? body.tiktokUsername.trim().replace(/^@/, '')
                            : '';
                        if (tiktokUsername && !/^[a-zA-Z0-9._]{1,32}$/.test(tiktokUsername)) {
                            throw invalidAdminInput('Pseudo TikTok invalide.');
                        }
                        if (!Array.isArray(body.gameIds) ||
                            body.gameIds.length > gameCatalog.length ||
                            body.gameIds.some(gameId =>
                                typeof gameId !== 'string' ||
                                !gameCatalog.some(game => game.id === gameId)) ||
                            new Set(body.gameIds).size !== body.gameIds.length) {
                            throw invalidAdminInput('La sélection des jeux est invalide.');
                        }
                        if (access.hasActiveSubscription(store.getAccount(username)) &&
                            body.gameIds.length === 0) {
                            throw invalidAdminInput('Un abonné actif doit conserver l’accès à au moins un jeu.');
                        }
                        const previousTikTokUsername =
                            store.getCreatorSettings(username).tiktokUsername ||
                            store.getAccountLiveTts(username)?.username || '';
                        store.setCreatorGameAccess(username, body.gameIds);
                        store.setCreatorRoom(username, roomNumber);
                        store.setCreatorTiktokUsername(username, tiktokUsername || null);
                        if (previousTikTokUsername.toLocaleLowerCase() !== tiktokUsername.toLocaleLowerCase()) {
                            closeCreatorTikTokOverlaySockets(username);
                        }
                    }
                    store.setCreatorSettingsLocked(username, body.locked);
                } else if (store.getCreatorSettings(username).locked === true) {
                    throw invalidAdminInput('Les réglages de ce membre sont verrouillés. Déverrouille-les avant de les modifier.');
                } else if (body.action === 'progress-overlay-visibility') {
                    if (typeof body.enabledLike !== 'boolean' || typeof body.enabledSub !== 'boolean') {
                        throw invalidAdminInput('Les réglages de visibilité des compteurs sont invalides.');
                    }
                    const settings = normalizeProgressOverlaySettings({
                        ...getProgressOverlaySettings(username),
                        enabledLike: body.enabledLike,
                        enabledSub: body.enabledSub
                    }, getProgressOverlaySettings(username));
                    store.setCreatorProgressOverlaySettings(username, settings);
                } else if (body.action === 'like-avatar-overlay') {
                    if (typeof body.enabled !== 'boolean' ||
                        !Number.isSafeInteger(body.size) || body.size < 24 || body.size > 160) {
                        throw invalidAdminInput('Les réglages des photos de profil sont invalides.');
                    }
                    const current = getProgressOverlaySettings(username);
                    store.setCreatorProgressOverlaySettings(username, {
                        ...current,
                        likeAvatarsEnabled: body.enabled,
                        likeAvatarSize: body.size
                    });
                } else if (body.action === 'presence-room') {
                    const clientId = typeof body.clientId === 'string' ? body.clientId : '';
                    const roomNumber = body.roomNumber;
                    if (!/^[a-f0-9-]{36}$/i.test(clientId) ||
                        (roomNumber !== null &&
                            (!Number.isInteger(roomNumber) || roomNumber < 1 || roomNumber > 9999))) {
                        throw invalidAdminInput('Session active ou numéro de chambre invalide.');
                    }
                    const session = applicationPresence.get(clientId);
                    if (!session || session.lastSeenAt <= Date.now() - PRESENCE_EXPIRY_MS ||
                        session.username.toLowerCase() !== username) {
                        throw invalidAdminInput('Cette session n’est plus active. Actualise la liste des connexions.');
                    }
                    const settings = store.getCreatorSettings(username);
                    if (!canUseCreatorRoom(username) || settings.roomRevoked === true ||
                        store.isCreatorRemoved(username) || store.isUserRevoked(username)) {
                        throw invalidAdminInput('Un salon autorisé est requis pour affecter cette session.');
                    }
                    if (roomNumber === null) delete session.roomNumberOverride;
                    else session.roomNumberOverride = roomNumber;
                } else if (body.action === 'room-close' || body.action === 'remove-creator') {
                    if (access.isAdminUser(username)) {
                        throw invalidAdminInput('Le salon et le compte de l’administrateur principal sont protégés.');
                    }
                    if (access.hasActiveSubscription(store.getAccount(username))) {
                        throw invalidAdminInput('Les accès de l’abonné restent actifs jusqu’à la fin de la période payée.');
                    }
                    const removedSources = body.action === 'room-close'
                        ? store.closeCreatorRoom(username)
                        : store.removeCreator(username);
                    access.revokeUserSessions(username);
                    for (const [clientId, session] of applicationPresence) {
                        if (session.username.toLowerCase() === username) applicationPresence.delete(clientId);
                    }
                    closeAuthenticatedSockets(username);
                    closeCreatorTikTokOverlaySockets(username);
                    if (removedSources.ttsSource) closeLiveTtsSockets(removedSources.ttsSource.username);
                    if (removedSources.legacyTtsSource) closeLiveTtsSockets(removedSources.legacyTtsSource.username);
                } else if (body.action === 'room-open') {
                    if (access.isAdminUser(username)) {
                        throw invalidAdminInput('Le salon de l’administrateur principal ne peut pas être fermé ici.');
                    }
                    store.setUserRevoked(username, false);
                    access.revokeUserSessions(username);
                } else if (body.action === 'access') {
                    if (typeof body.enabled !== 'boolean') throw invalidAdminInput('État d’accès invalide.');
                    if (!body.enabled && access.hasActiveSubscription(store.getAccount(username))) {
                        throw invalidAdminInput('Les accès de l’abonné restent actifs jusqu’à la fin de la période payée.');
                    }
                    store.setUserRevoked(username, !body.enabled);
                    access.revokeUserSessions(username);
                    if (!body.enabled) {
                        for (const [clientId, session] of applicationPresence) {
                            if (session.username.toLowerCase() === username) applicationPresence.delete(clientId);
                        }
                        closeAuthenticatedSockets(username);
                        closeCreatorTikTokOverlaySockets(username);
                    }
                } else if (body.action === 'room') {
                    const roomNumber = body.roomNumber;
                    if (roomNumber !== null &&
                        (!Number.isInteger(roomNumber) || roomNumber < 1 || roomNumber > 9999)) {
                        throw invalidAdminInput('Le numéro de salon doit être compris entre 1 et 9999.');
                    }
                    if (roomNumber !== null && !access.isAdminUser(username) &&
                        !canManageCreatorAccess(username)) {
                        throw invalidAdminInput('Un compte joueur autorisé est requis pour attribuer un salon.');
                    }
                    store.setCreatorRoom(username, roomNumber);
                } else if (body.action === 'room-access') {
                    if (access.isAdminUser(username) || typeof body.enabled !== 'boolean') {
                        throw invalidAdminInput('État d’accès au salon invalide.');
                    }
                    const settings = store.getCreatorSettings(username);
                    if (!settings.roomNumber) {
                        throw invalidAdminInput('Attribue d’abord un numéro de salon à ce membre.');
                    }
                    if (body.enabled) {
                        if (!canManageCreatorAccess(username)) {
                            throw invalidAdminInput('Un compte joueur autorisé est requis pour rétablir le salon.');
                        }
                    }
                    store.setCreatorRoomRevoked(username, !body.enabled);
                } else if (body.action === 'service-access') {
                    const service = body.service;
                    if (!['games', 'tts'].includes(service) || typeof body.enabled !== 'boolean') {
                        throw invalidAdminInput('Service ou autorisation invalide.');
                    }
                    if (access.isAdminUser(username)) {
                        throw invalidAdminInput('Les droits de service de l’administrateur principal ne peuvent pas être modifiés.');
                    }
                    const targetAccount = store.getAccount(username);
                    if (!body.enabled && access.hasActiveSubscription(targetAccount)) {
                        throw invalidAdminInput('Les accès aux jeux et au TTS restent obligatoires jusqu’à la fin de la période payée.');
                    }
                    if (body.enabled && !canManageCreatorAccess(username)) {
                        throw invalidAdminInput('Un compte joueur autorisé est requis.');
                    }
                    store.setCreatorServiceAccess(username, service, body.enabled);
                    if (service === 'games' && body.enabled) {
                        store.setUserRevoked(username, false);
                    }
                    if (service === 'tts' && body.enabled) {
                        store.setAccountTtsLinkRevoked(username, false);
                    }
                    if (service === 'tts' && !body.enabled) {
                        const existing = store.getAccountLiveTts(username);
                        if (existing) {
                            store.saveAccountLiveTts(username, null);
                            closeLiveTtsSockets(existing.username);
                        }
                        closeCreatorTikTokOverlaySockets(username);
                        closeTtsControlSockets(username);
                    }
                    if (service === 'games' && !body.enabled) {
                        for (const [clientId, session] of applicationPresence) {
                            if (session.username.toLowerCase() === username) applicationPresence.delete(clientId);
                        }
                        closeAuthenticatedSockets(username);
                    }
                } else if (body.action === 'game-access') {
                    if (access.isAdminUser(username)) {
                        throw invalidAdminInput('Les droits de jeu de l’administrateur principal ne peuvent pas être modifiés.');
                    }
                    const targetAccount = store.getAccount(username);
                    if (!canManageCreatorAccess(username)) {
                        throw invalidAdminInput('Un compte joueur autorisé est requis.');
                    }
                    const gameCatalog = getGameCatalog();
                    if (!Array.isArray(body.gameIds) ||
                        body.gameIds.length > gameCatalog.length ||
                        body.gameIds.some(gameId =>
                            typeof gameId !== 'string' ||
                            !gameCatalog.some(game => game.id === gameId)) ||
                        new Set(body.gameIds).size !== body.gameIds.length) {
                        throw invalidAdminInput('La sélection des jeux est invalide.');
                    }
                    if (access.hasActiveSubscription(targetAccount) && !body.gameIds.length) {
                        throw invalidAdminInput('Un abonné actif doit conserver l’accès à au moins un jeu.');
                    }
                    store.setCreatorGameAccess(username, body.gameIds);
                    if (!body.gameIds.length) {
                        for (const [clientId, session] of applicationPresence) {
                            if (session.username.toLowerCase() === username) applicationPresence.delete(clientId);
                        }
                        closeAuthenticatedSockets(username);
                    }
                } else if (body.action === 'tts-create') {
                    if (!canUseCreatorTts(username)) {
                        throw invalidAdminInput('Un abonnement actif est requis et l’accès TTS ne doit pas avoir été révoqué par l’administrateur.');
                    }
                    const existing = store.getAccountLiveTts(username);
                    if (existing) {
                        closeLiveTtsSockets(existing.username);
                        closeTtsControlSockets(username);
                    }
                    const previousTikTokUsername =
                        store.getCreatorSettings(username).tiktokUsername || existing?.username || '';
                    const result = createAccountLiveTts(username, body.username);
                    store.setCreatorTiktokUsername(username, result.username);
                    store.setAccountTtsLinkRevoked(username, false);
                    if (previousTikTokUsername.toLocaleLowerCase() !== result.username.toLocaleLowerCase()) {
                        closeCreatorTikTokOverlaySockets(username);
                    }
                    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ success: true, ...result }));
                    return;
                } else if (body.action === 'tts-revoke') {
                    if (access.hasActiveSubscription(store.getAccount(username))) {
                        throw invalidAdminInput('Le TTS reste obligatoire jusqu’à la fin de la période payée.');
                    }
                    const existing = store.getAccountLiveTts(username);
                    if (!existing) {
                        const error = new Error('Aucun lien TTS actif pour ce créateur.');
                        error.statusCode = 404;
                        throw error;
                    }
                    store.saveAccountLiveTts(username, null);
                    store.setAccountTtsLinkRevoked(username, true);
                    closeCreatorTikTokOverlaySockets(username);
                    closeLiveTtsSockets(existing.username);
                    closeTtsControlSockets(username);
                } else if (body.action === 'legacy-tts-revoke') {
                    const existing = store.getLiveTtsSource();
                    if (!existing) {
                        const error = new Error('Aucune source TTS globale active.');
                        error.statusCode = 404;
                        throw error;
                    }
                    store.saveLiveTtsSource(null);
                    closeLiveTtsSockets(existing.username);
                } else {
                    throw invalidAdminInput('Action de gestion du créateur inconnue.');
                }
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de gestion d’un créateur :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible de gérer ce créateur. Vérifie le stockage persistant.'
                        : error.message
                }));
            }
        }, 256 * 1024);
        return;
    }
    if (pathname === '/api/games' && req.method === 'GET') {
        const session = access.getSessionContext(req);
        const catalogData = store.getGameCatalogData(
            staticGameIds,
            session.authenticated ? session.username : ''
        );
        const storedGames = catalogData.games;
        const hiddenGames = catalogData.hiddenGames;
        const canAccessGame = gameId => session.isAdmin || (
            session.canAccessGames &&
            (!catalogData.creatorGameAccess || catalogData.creatorGameAccess.includes(gameId))
        );
        const games = storedGames
            .filter(game => game.uploaded && (session.isAdmin || !hiddenGames.includes(game.id)))
            .map(game => ({
                id: game.id,
                title: game.title,
                description: game.description,
                href: `/uploaded-games/${game.id}`,
                image: cloudinaryImageUrl(game.imageUrl)
                    ? game.imageUrl
                    : `/game-assets/${game.image}`,
                hidden: hiddenGames.includes(game.id),
                allowed: canAccessGame(game.id)
            }));
        const allowedGameIds = getGameCatalog(catalogData)
            .filter(game => canAccessGame(game.id))
            .map(game => game.id);
        const gameImages = {};
        for (const [gameId, image] of Object.entries(catalogData.gameImages)) {
            gameImages[gameId] = cloudinaryImageUrl(image)
                ? image
                : `/game-assets/${image}`;
        }
        const savedHomepageNotice = catalogData.homepageNotice;
        const homepageNotice = savedHomepageNotice
            ? {
                ...savedHomepageNotice,
                text: savedHomepageNotice.text === 'Notre arcade propose plusieurs jeux interactifs, et de nouvelles expériences sont en préparation. Une idée de jeu ou une fonctionnalité vous intéresse ? Faites-nous part de vos suggestions : nous les étudierons avec attention pour enrichir la vitrine.'
                    ? defaultHomepageNotice.text
                    : savedHomepageNotice.text,
                fontSizeDoubled: savedHomepageNotice.fontSizeDoubled === true,
                widthPercent: savedHomepageNotice.widthPercent ?? 100
            }
            : defaultHomepageNotice;
        res.writeHead(200, {
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8'
        });
        res.end(JSON.stringify({
            games,
            images: gameImages,
            metadata: catalogData.metadata,
            hidden: hiddenGames,
            allowedGameIds: session.authenticated ? allowedGameIds : null,
            homepageNotice,
            paypalLink: catalogData.paypalLink
        }));
        return;
    }
    if (pathname === '/api/favorites' && req.method === 'GET') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connecte-toi pour gérer tes favoris.' }));
            return;
        }
        try {
            const username = access.usernameForRequest(req);
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ gameIds: store.getGameFavorites(username) }));
        } catch (error) {
            console.error('Échec de lecture des favoris du compte :', error.message);
            res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Impossible de charger tes favoris.' }));
        }
        return;
    }
    if (pathname === '/api/favorites' && req.method === 'POST') {
        if (!access.isAuthenticated(req)) {
            res.writeHead(401, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Connecte-toi pour gérer tes favoris.' }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                const { gameId, favorite } = body;
                const uploadedGameIds = store.listGames()
                    .filter(game => game.uploaded)
                    .map(game => `/uploaded-games/${game.id}`);
                if (typeof gameId !== 'string' ||
                    !new Set([...staticGameIds, ...uploadedGameIds]).has(gameId) ||
                    typeof favorite !== 'boolean') {
                    throw invalidAdminInput('Le jeu ou l’action de favori est invalide.');
                }
                const gameIds = store.setGameFavorite(
                    access.usernameForRequest(req),
                    gameId,
                    favorite
                );
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ gameIds }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de mise à jour des favoris :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible d’enregistrer ce favori. Vérifie le stockage persistant.'
                        : error.message
                }));
            }
        });
        return;
    }
    if (pathname === '/api/admin/game-favorites' && req.method === 'GET') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        try {
            const titlesById = new Map();
            for (const game of getGameCatalog()) {
                titlesById.set(game.id, game.title);
                titlesById.set(game.href, game.title);
            }
            const users = store.listGameFavorites().map(({ username, gameIds }) => ({
                username,
                games: gameIds.map(id => ({ id, title: titlesById.get(id) || id }))
            }));
            res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ users }));
        } catch (error) {
            console.error('Échec de lecture des favoris :', error.message);
            res.writeHead(500, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Impossible de charger les favoris des membres.' }));
        }
        return;
    }
    if (pathname === '/api/admin/paypal-link' && req.method === 'POST') {
        if (!access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à l’administrateur Gryphon Agency.' }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                const url = normalizePaypalLink(body.url);
                store.savePaypalLink(url);
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true, url }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de sauvegarde du lien PayPal :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible d’enregistrer le lien PayPal.'
                        : error.message
                }));
            }
        }, 4096);
        return;
    }
    if (pathname === '/api/admin/live-tts' && req.method === 'GET') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        const source = store.getLiveTtsSource();
        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
        const active = Boolean(source?.accountUsername && canUseCreatorOverlay(source.accountUsername));
        res.end(JSON.stringify({ active, username: active ? source.username : null }));
        return;
    }
    if (pathname === '/api/live-sessions' && req.method === 'GET') {
        const liveSessions = [...sessions.values()]
            .filter(session => session.isLive === true &&
                session.clients.size > 0 &&
                /^[a-zA-Z0-9._]{1,32}$/.test(session.username))
            .map(session => ({
                username: session.username,
                avatarUrl: session.avatarUrl || null
            }))
            .sort((left, right) => left.username.localeCompare(right.username, 'fr', { sensitivity: 'base' }));
        res.writeHead(200, {
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8',
            'X-Content-Type-Options': 'nosniff'
        });
        res.end(JSON.stringify({ sessions: liveSessions }));
        return;
    }
    if (pathname === '/api/admin/live-sessions' && req.method === 'GET') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        const source = store.getLiveTtsSource();
        const activeSource = source?.accountUsername && canUseCreatorOverlay(source.accountUsername)
            ? source
            : null;
        const accountSources = store.listAccountLiveTtsSources()
            .filter(([accountUsername]) => canUseCreatorOverlay(accountUsername))
            .map(([, item]) => item);
        const protectedSubscriberTtsNames = new Set([
            ...(activeSource &&
                access.hasActiveSubscription(store.getAccount(activeSource.accountUsername))
                ? [activeSource.username.toLocaleLowerCase()]
                : []),
            ...store.listAccountLiveTtsSources()
                .filter(([accountUsername]) => access.hasActiveSubscription(store.getAccount(accountUsername)))
                .map(([, item]) => item.username.toLocaleLowerCase())
        ]);
        const lockedTtsNames = new Set([
            ...(source?.accountUsername &&
                store.getCreatorSettings(source.accountUsername).locked === true
                ? [source.username.toLocaleLowerCase()]
                : []),
            ...store.listAccountLiveTtsSources()
                .filter(([accountUsername]) => store.getCreatorSettings(accountUsername).locked === true)
                .map(([, item]) => item.username.toLocaleLowerCase())
        ]);
        const liveSessions = [...sessions.values()]
            .filter(session => session.isLive)
            .map(session => ({
                username: session.username,
                roomId: session.roomId,
                hasTtsLink: [activeSource, ...accountSources].some(item =>
                    item?.username.toLocaleLowerCase() === session.username.toLocaleLowerCase()),
                subscriptionActive: protectedSubscriberTtsNames.has(session.username.toLocaleLowerCase()),
                settingsLocked: lockedTtsNames.has(session.username.toLocaleLowerCase())
            }));
        res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ sessions: liveSessions }));
        return;
    }
    if (pathname === '/api/admin/live-sessions' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                const username = typeof body.username === 'string' ? body.username.trim().replace(/^@/, '') : '';
                if (!/^[a-zA-Z0-9._]{1,32}$/.test(username)) {
                    throw invalidAdminInput('Pseudo TikTok invalide.');
                }
                const sessionKey = username.toLocaleLowerCase();
                if (body.action === 'disconnect') {
                    if (sessionKey === centralTikTokSessionKey) {
                        throw invalidAdminInput('La connexion TikTok centrale reste active pour les alertes et les jeux.');
                    }
                    if (!disconnectLiveSession(sessionKey)) {
                        const error = new Error('Ce live n’est plus connecté.');
                        error.statusCode = 404;
                        throw error;
                    }
                } else if (body.action === 'revoke') {
                    const legacySource = store.getLiveTtsSource();
                    const accountSource = store.listAccountLiveTtsSources().find(([, item]) =>
                        item.username.toLocaleLowerCase() === sessionKey
                    );
                    if (legacySource?.username.toLocaleLowerCase() === sessionKey) {
                        if (legacySource.accountUsername &&
                            store.getCreatorSettings(legacySource.accountUsername).locked === true) {
                            throw invalidAdminInput('Les réglages TTS de ce membre sont verrouillés. Déverrouille-les avant de révoquer son lien.');
                        }
                        if (legacySource.accountUsername &&
                            access.hasActiveSubscription(store.getAccount(legacySource.accountUsername))) {
                            throw invalidAdminInput('Le TTS reste obligatoire jusqu’à la fin de la période payée.');
                        }
                        store.saveLiveTtsSource(null);
                    } else if (accountSource) {
                        if (store.getCreatorSettings(accountSource[0]).locked === true) {
                            throw invalidAdminInput('Les réglages TTS de ce membre sont verrouillés. Déverrouille-les avant de révoquer son lien.');
                        }
                        if (access.hasActiveSubscription(store.getAccount(accountSource[0]))) {
                            throw invalidAdminInput('Le TTS reste obligatoire jusqu’à la fin de la période payée.');
                        }
                        store.saveAccountLiveTts(accountSource[0], null);
                        store.setAccountTtsLinkRevoked(accountSource[0], true);
                        closeTtsControlSockets(accountSource[0]);
                    } else {
                        const error = new Error('Aucun lien TTS actif pour ce pseudo.');
                        error.statusCode = 404;
                        throw error;
                    }
                    closeLiveTtsSockets(username);
                } else {
                    throw invalidAdminInput('Action d’administration du live inconnue.');
                }
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de gestion du live TikTok :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ message: status === 500 ? 'Impossible de gérer ce live.' : error.message }));
            }
        });
        return;
    }
    if (pathname === '/api/admin/live-tts' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        readJsonBody(req, res, body => {
            try {
                if (body.action === 'revoke') {
                    const existing = store.getLiveTtsSource();
                    if (existing?.accountUsername &&
                        store.getCreatorSettings(existing.accountUsername).locked === true) {
                        throw invalidAdminInput('Les réglages TTS de ce membre sont verrouillés. Déverrouille-les avant de révoquer son lien.');
                    }
                    if (existing?.accountUsername &&
                        access.hasActiveSubscription(store.getAccount(existing.accountUsername))) {
                        throw invalidAdminInput('Le TTS reste obligatoire jusqu’à la fin de la période payée.');
                    }
                    store.saveLiveTtsSource(null);
                    closeLiveTtsSockets();
                    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ success: true, revoked: true }));
                    return;
                }
                if (body.action !== 'create') throw invalidAdminInput('Action de source audio inconnue.');
                const username = typeof body.username === 'string' ? body.username.trim().replace(/^@/, '') : '';
                if (!/^[a-zA-Z0-9._]{1,32}$/.test(username)) {
                    throw invalidAdminInput('Saisis un pseudo TikTok valide de 1 à 32 caractères.');
                }
                const accountUsername = access.usernameForRequest(req);
                if (!canUseCreatorTts(accountUsername)) {
                    throw invalidAdminInput('Un abonnement actif est requis et l’accès TTS ne doit pas avoir été révoqué par l’administrateur.');
                }
                const token = crypto.randomBytes(32).toString('hex');
                const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
                store.saveLiveTtsSource({ username, tokenHash, accountUsername });
                closeLiveTtsSockets();
                res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ success: true, username, url: `/live-tts/${token}` }));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec de configuration de la source TTS :', error.message);
                res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible de configurer la source TTS. Vérifie le stockage persistant.'
                        : error.message
                }));
            }
        });
        return;
    }
    if (pathname.startsWith('/live-tts/') && req.method === 'GET') {
        const token = pathname.slice('/live-tts/'.length);
        if (!getLiveTtsSource(token)) {
            res.writeHead(404, {
                'Cache-Control': 'no-store',
                'Referrer-Policy': 'no-referrer',
                'Content-Type': 'text/plain; charset=utf-8'
            });
            res.end('Source audio introuvable ou révoquée.');
            return;
        }
        fs.readFile(liveTtsFile, (error, content) => {
            if (error) {
                console.error('Fichier de source TTS introuvable :', error.message);
                res.writeHead(500, { 'Cache-Control': 'no-store' });
                res.end('Source audio indisponible.');
                return;
            }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer',
                'X-Content-Type-Options': 'nosniff'
            });
            res.end(content);
        });
        return;
    }
    if (pathname === '/api/admin/games' && req.method === 'POST') {
        if (!access.isAuthenticated(req) || !access.isAdmin(req)) {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ message: 'Accès réservé à un administrateur connecté.' }));
            return;
        }
        readJsonBody(req, res, async body => {
            try {
                const result = await saveAdminGame(body);
                res.writeHead(200, {
                    'Cache-Control': 'no-store',
                    'Content-Type': 'application/json; charset=utf-8'
                });
                res.end(JSON.stringify(result));
            } catch (error) {
                const status = error.statusCode || 500;
                if (status === 500) console.error('Échec d’une action d’administration :', error.message);
                res.writeHead(status, {
                    'Cache-Control': 'no-store',
                    'Content-Type': 'application/json; charset=utf-8'
                });
                res.end(JSON.stringify({
                    message: status === 500
                        ? 'Impossible d’enregistrer les modifications. Vérifie le stockage persistant.'
                        : error.message
                }));
            }
        }, GAME_HTML_MAX_BYTES * 2 + GAME_IMAGE_MAX_BYTES * 2 + 8192);
        return;
    }
    if (pathname === '/api/paypal/config' && req.method === 'GET') {
        paypal.getPublicConfiguration()
            .then(configuration => {
                res.writeHead(200, {
                    'Cache-Control': 'no-store',
                    'Content-Type': 'application/json; charset=utf-8'
                });
                res.end(JSON.stringify(configuration));
            })
            .catch(error => {
                console.error('Impossible de configurer les formules PayPal :', error.message);
                res.writeHead(503, {
                    'Cache-Control': 'no-store',
                    'Content-Type': 'application/json; charset=utf-8'
                });
                res.end(JSON.stringify({
                    configured: false,
                    message: 'Le paiement PayPal est temporairement indisponible.'
                }));
            });
        return;
    }
    if (pathname === '/api/paypal/checkout' && req.method === 'POST') {
        readJsonBody(req, res, async body => {
            try {
                const checkout = await paypal.createCheckout(body.username, body.password, body.plan, req);
                res.writeHead(200, {
                    'Cache-Control': 'no-store',
                    'Content-Type': 'application/json; charset=utf-8'
                });
                res.end(JSON.stringify(checkout));
            } catch (error) {
                res.writeHead(400, {
                    'Cache-Control': 'no-store',
                    'Content-Type': 'application/json; charset=utf-8'
                });
                res.end(JSON.stringify({ message: error.message }));
            }
        });
        return;
    }
    if (pathname === '/api/paypal/confirm' && req.method === 'POST') {
        readJsonBody(req, res, async body => {
            try {
                const result = await paypal.confirmSubscription(
                    body.subscriptionID,
                    body.checkoutId,
                    body.password,
                    req,
                    res
                );
                res.writeHead(result.status, {
                    'Cache-Control': 'no-store',
                    'Content-Type': 'application/json; charset=utf-8'
                });
                res.end(JSON.stringify(result));
            } catch (error) {
                console.error('La confirmation de l’abonnement PayPal a échoué :', error.message);
                res.writeHead(502, {
                    'Cache-Control': 'no-store',
                    'Content-Type': 'application/json; charset=utf-8'
                });
                res.end(JSON.stringify({
                    success: false,
                    message: 'Impossible de vérifier le paiement pour le moment.'
                }));
            }
        });
        return;
    }
    if (pathname === '/api/paypal/webhook' && req.method === 'POST') {
        readJsonBody(req, res, async event => {
            try {
                const result = await paypal.verifyWebhook(event, req.headers);
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify(result));
            } catch (error) {
                console.error('Webhook PayPal refusé :', error.message);
                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ received: false }));
            }
        });
        return;
    }
    if (pathname === '/api/login' && req.method === 'POST') {
        readJsonBody(req, res, (body) => {
            const result = access.login(body.username, body.password, req, res);
            res.writeHead(result.success ? 200 : result.limited ? 429 : 401, {
                'Cache-Control': 'no-store',
                'Content-Type': 'application/json; charset=utf-8'
            });
            res.end(JSON.stringify({
                success: result.success,
                message: result.success
                    ? 'Connexion réussie.'
                    : result.limited
                        ? 'Trop de tentatives. Réessaie dans quinze minutes.'
                        : 'Identifiant ou mot de passe incorrect.'
            }));
        });
        return;
    }
    if (pathname === '/api/logout' && req.method === 'POST') {
        access.logout(req, res);
        res.writeHead(200, {
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8'
        });
        res.end(JSON.stringify({ success: true }));
        return;
    }
    const routes = new Map([
        ['/', [homepageFile, 'text/html; charset=utf-8']],
        ['/confidentialite.html', [path.join(__dirname, 'confidentialite.html'), 'text/html; charset=utf-8']],
        ['/live-alerts.html', [path.join(__dirname, 'live-alerts.html'), 'text/html; charset=utf-8']],
        ['/deepface-live.html', [path.join(__dirname, 'deepface-live.html'), 'text/html; charset=utf-8']],
        ['/live-alerts-sw.js', [path.join(__dirname, 'live-alerts-sw.js'), 'text/javascript; charset=utf-8']],
        ['/arcade-treasure-overlay.html', [path.join(__dirname, 'arcade-treasure-overlay.html'), 'text/html; charset=utf-8']],
        ['/overlay-maison-hantee.html', [path.join(__dirname, 'overlay-maison-hantee.html'), 'text/html; charset=utf-8']],
        ['/overlay-traineau-pere-noel.html', [path.join(__dirname, 'overlay-traineau-pere-noel.html'), 'text/html; charset=utf-8']],
        ['/overlay-gryphon-agency.html', [path.join(__dirname, 'overlay-gryphon-agency.html'), 'text/html; charset=utf-8']],
        ['/overlay-maison-du-futur.html', [path.join(__dirname, 'overlay-maison-du-futur.html'), 'text/html; charset=utf-8']],
        ['/overlay-vaisseau-spatial.html', [path.join(__dirname, 'overlay-vaisseau-spatial.html'), 'text/html; charset=utf-8']],
        ['/overlay-maison-jungle-griffon.html', [path.join(__dirname, 'overlay-maison-jungle-griffon.html'), 'text/html; charset=utf-8']],
        ['/overlay-canape-blanc.html', [path.join(__dirname, 'overlay-canape-blanc.html'), 'text/html; charset=utf-8']],
        ['/overlay-diamant.html', [path.join(__dirname, 'overlay-diamant.html'), 'text/html; charset=utf-8']],
        ['/overlay-supercar-remorque.html', [path.join(__dirname, 'overlay-supercar-remorque.html'), 'text/html; charset=utf-8']],
        ['/overlay-coffre-cristal.html', [path.join(__dirname, 'overlay-coffre-cristal.html'), 'text/html; charset=utf-8']],
        ['/overlay-bocal.html', [path.join(__dirname, 'overlay-bocal.html'), 'text/html; charset=utf-8']],
        ['/maison-en-pain-epices-preview.html', [path.join(__dirname, 'maison-en-pain-epices-overlay.txt'), 'text/html; charset=utf-8']],
        ['/maison-en-pain-epices-overlay.txt', [path.join(__dirname, 'maison-en-pain-epices-overlay.txt'), 'text/plain; charset=utf-8']],
        ['/overlay-preview.html', [path.join(__dirname, 'media-overlay.html'), 'text/html; charset=utf-8']],
        ['/avatar-face-tracker/app.js', [path.join(__dirname, 'avatar-face-tracker', 'app.js'), 'text/javascript; charset=utf-8']],
        ['/avatar-face-tracker/face-avatar-rig.js', [path.join(__dirname, 'avatar-face-tracker', 'face-avatar-rig.js'), 'text/javascript; charset=utf-8']],
        ['/avatar-face-tracker/body-avatar-rig.js', [path.join(__dirname, 'avatar-face-tracker', 'body-avatar-rig.js'), 'text/javascript; charset=utf-8']],
        ['/avatar-face-tracker/assets/luffy.vrm', [path.join(__dirname, 'avatar-face-tracker', 'assets', 'luffy.vrm'), 'model/gltf-binary']],
        ['/avatar-face-tracker/style.css', [path.join(__dirname, 'avatar-face-tracker', 'style.css'), 'text/css; charset=utf-8']],
        ['/arcade-presence.js', [presenceScriptFile, 'text/javascript; charset=utf-8']],
        ['/arcade-effects.js', [path.join(__dirname, 'arcade-effects.js'), 'text/javascript; charset=utf-8']],
        ['/free-game-session.js', [freeGameSessionScriptFile, 'text/javascript; charset=utf-8']],
        ['/free-games-admin.js', [freeGamesAdminScriptFile, 'text/javascript; charset=utf-8']],
        ['/masques-vocaux.html', [path.join(__dirname, 'masques-vocaux.html'), 'text/html; charset=utf-8']],
        ['/voice-mask-assets/iron-man/scene.gltf', [path.join(__dirname, 'voice-mask-assets', 'iron-man', 'scene.gltf'), 'model/gltf+json; charset=utf-8']],
        ['/voice-mask-assets/iron-man/scene.bin', [path.join(__dirname, 'voice-mask-assets', 'iron-man', 'scene.bin'), 'application/octet-stream']],
        ['/voice-mask-assets/iron-man/license.txt', [path.join(__dirname, 'voice-mask-assets', 'iron-man', 'license.txt'), 'text/plain; charset=utf-8']],
        ['/voice-mask-assets/iron-man/textures/Scene_-_Root_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man', 'textures', 'Scene_-_Root_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man/textures/Scene_-_Root_metallicRoughness.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man', 'textures', 'Scene_-_Root_metallicRoughness.png'), 'image/png']],
        ['/voice-mask-assets/iron-man/textures/Scene_-_Root_normal.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man', 'textures', 'Scene_-_Root_normal.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/scene.gltf', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'scene.gltf'), 'model/gltf+json; charset=utf-8']],
        ['/voice-mask-assets/iron-man-mk3/scene.bin', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'scene.bin'), 'application/octet-stream']],
        ['/voice-mask-assets/iron-man-mk3/license.txt', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'license.txt'), 'text/plain; charset=utf-8']],
        ['/voice-mask-assets/iron-man-mk3/textures/Backhead_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Backhead_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Backhead_metallicRoughness.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Backhead_metallicRoughness.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Backhead_normal.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Backhead_normal.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Chin_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Chin_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Chin_metallicRoughness.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Chin_metallicRoughness.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Chin_normal.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Chin_normal.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Ears_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Ears_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Ears_metallicRoughness.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Ears_metallicRoughness.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Ears_normal.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Ears_normal.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Eyes_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Eyes_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Eyes_metallicRoughness.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Eyes_metallicRoughness.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Eyes_normal.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Eyes_normal.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Forehead_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Forehead_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Forehead_metallicRoughness.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Forehead_metallicRoughness.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Forehead_normal.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Forehead_normal.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Upperhead_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Upperhead_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Upperhead_metallicRoughness.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Upperhead_metallicRoughness.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/Upperhead_normal.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'Upperhead_normal.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/eyesemissive_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'eyesemissive_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/material_baseColor.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'material_baseColor.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/material_metallicRoughness.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'material_metallicRoughness.png'), 'image/png']],
        ['/voice-mask-assets/iron-man-mk3/textures/material_normal.png', [path.join(__dirname, 'voice-mask-assets', 'iron-man-mk3', 'textures', 'material_normal.png'), 'image/png']],
        ['/voice-mask-assets/deadpool/scene.gltf', [path.join(__dirname, 'voice-mask-assets', 'deadpool', 'scene.gltf'), 'model/gltf+json; charset=utf-8']],
        ['/voice-mask-assets/deadpool/scene.bin', [path.join(__dirname, 'voice-mask-assets', 'deadpool', 'scene.bin'), 'application/octet-stream']],
        ['/voice-mask-assets/deadpool/license.txt', [path.join(__dirname, 'voice-mask-assets', 'deadpool', 'license.txt'), 'text/plain; charset=utf-8']],
        ['/voice-mask-assets/deadpool/textures/Material_0_baseColor.jpeg', [path.join(__dirname, 'voice-mask-assets', 'deadpool', 'textures', 'Material_0_baseColor.jpeg'), 'image/jpeg']],
        ['/images-vitrine/overlay-coffre-tresor.png', [path.join(__dirname, 'images-vitrine', 'overlay-coffre-tresor.png'), 'image/png']],
        ['/arcade-mobile-controls.js', [path.join(__dirname, 'arcade-mobile-controls.js'), 'text/javascript; charset=utf-8']],
        ['/overlay-firework.js', [path.join(__dirname, 'overlay-firework.js'), 'text/javascript; charset=utf-8']],
        ['/arcade-stars.js', [arcadeStarsFile, 'text/javascript; charset=utf-8']],
        ['/arene-combattants.html', [arenaGameFile, 'text/html; charset=utf-8']],
        ['/combat-goku-luffy.html', [path.join(__dirname, 'combat-goku-luffy.html'), 'text/html; charset=utf-8']],
        ['/combat-goku-luffy-assets/luffy.vrm', [path.join(__dirname, 'combat-goku-luffy-assets', 'luffy.vrm'), 'model/gltf-binary']],
        ['/combat-goku-luffy-assets/goku.vrm', [path.join(__dirname, 'combat-goku-luffy-assets', 'goku.vrm'), 'model/gltf-binary']],
        ['/showdown-tiktok.html', [path.join(__dirname, 'showdown-tiktok.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/showdown-tiktok.svg', [path.join(__dirname, 'images-vitrine', 'showdown-tiktok.svg'), 'image/svg+xml']],
        ['/images-vitrine/combat-goku-luffy.png', [path.join(__dirname, 'images-vitrine', 'combat-goku-luffy.png'), 'image/png']],
        ['/super-mario-live.html', [path.join(__dirname, 'super-mario-live.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/super-mario-live.png', [path.join(__dirname, 'images-vitrine', 'super-mario-live.png'), 'image/png']],
        ['/combat-retro.html', [retroFightFile, 'text/html; charset=utf-8']],
        ['/bingo-gryphon.html', [path.join(__dirname, 'bingo-gryphon.html'), 'text/html; charset=utf-8']],
        ['/puissance-4-tiktok.html', [path.join(__dirname, 'puissance-4-tiktok.html'), 'text/html; charset=utf-8']],
        ['/123-soleil-live.html', [path.join(__dirname, '123-soleil-live.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/puissance-4-apercu.svg', [path.join(__dirname, 'images-vitrine', 'puissance-4-apercu.svg'), 'image/svg+xml']],
        ['/images-vitrine/123-soleil-live.svg', [path.join(__dirname, 'images-vitrine', '123-soleil-live.svg'), 'image/svg+xml']],
        ['/images-vitrine/123-soleil-terre.svg', [path.join(__dirname, 'images-vitrine', '123-soleil-terre.svg'), 'image/svg+xml']],
        ['/images-vitrine/coffres-live.svg', [path.join(__dirname, 'images-vitrine', 'coffres-live.svg'), 'image/svg+xml']],
        ['/images-vitrine/six-boites-live.svg', [path.join(__dirname, 'images-vitrine', 'six-boites-live.svg'), 'image/svg+xml']],
        ['/images-vitrine/123-soleil-poupee-dos.png', [path.join(__dirname, 'images-vitrine', '123-soleil-poupee-dos.png'), 'image/png']],
        ['/images-vitrine/123-soleil-poupee-face.png', [path.join(__dirname, 'images-vitrine', '123-soleil-poupee-face.png'), 'image/png']],
        ['/embleme-ga.png', [path.join(__dirname, 'embleme-ga.png'), 'image/png']],
        ['/images-vitrine/bingo-gryphon.png', [path.join(__dirname, 'images-vitrine', 'bingo-gryphon.png'), 'image/png']],
        ['/course-anneaux.html', [ringRunFile, 'text/html; charset=utf-8']],
        ['/images-vitrine/course-anneaux.png', [path.join(__dirname, 'images-vitrine', 'course-anneaux.png'), 'image/png']],
        ['/sonic-accueil.png', [path.join(__dirname, 'sonic-accueil.png'), 'image/png']],
        ['/course-anneaux-sonic.gif', [path.join(__dirname, 'course-anneaux-sonic.gif'), 'image/gif']],
        ['/course-anneaux-sonic-sprites.png', [path.join(__dirname, 'course-anneaux-sonic-sprites.png'), 'image/png']],
        ['/images-vitrine/combat-retro.png', [path.join(__dirname, 'images-vitrine', 'combat-retro.png'), 'image/png']],
        ['/images-vitrine/arene-combattants.png', [path.join(__dirname, 'images-vitrine', 'arene-combattants.png'), 'image/png']],
        ['/images-vitrine/bataille-des-planetes.png', [path.join(__dirname, 'images-vitrine', 'bataille-des-planetes.png'), 'image/png']],
        ...Object.entries(arenaAssets).map(([name, type]) => ['/' + name, [path.join(__dirname, name), type]]),
        ['/pousoire.html', [gameFile, 'text/html; charset=utf-8']],
        ['/pendu', [hangmanFile, 'text/html; charset=utf-8']],
        ['/pendu.html', [hangmanFile, 'text/html; charset=utf-8']],
        ['/coffres', [coffersGameFile, 'text/html; charset=utf-8']],
        ['/coffres.html', [coffersGameFile, 'text/html; charset=utf-8']],
        ['/jeu-foot-tiktok.html', [footballFile, 'text/html; charset=utf-8']],
        ['/ambiance-stade-maximale.html', [path.join(__dirname, 'ambiance-stade-maximale.html'), 'text/html; charset=utf-8']],
        ['/qui-veut-gagner-des-etoiles.html', [starsGameFile, 'text/html; charset=utf-8']],
        ['/escape-bunker.html', [path.join(__dirname, 'escape-bunker.html'), 'text/html; charset=utf-8']],
        ['/defi-des-questions.html', [path.join(__dirname, 'defi-des-questions.html'), 'text/html; charset=utf-8']],
        ['/defi-questions-1.js', [path.join(__dirname, 'defi-questions-1.js'), 'text/javascript; charset=utf-8']],
        ['/defi-questions-2.js', [path.join(__dirname, 'defi-questions-2.js'), 'text/javascript; charset=utf-8']],
        ['/defi-topic-bank-a.js', [path.join(__dirname, 'defi-topic-bank-a.js'), 'text/javascript; charset=utf-8']],
        ['/defi-topic-bank-b.js', [path.join(__dirname, 'defi-topic-bank-b.js'), 'text/javascript; charset=utf-8']],
        ['/defi-topic-bank-c.js', [path.join(__dirname, 'defi-topic-bank-c.js'), 'text/javascript; charset=utf-8']],
        ['/defi-topic-bank-d.js', [path.join(__dirname, 'defi-topic-bank-d.js'), 'text/javascript; charset=utf-8']],
        ['/defi-topic-bank-e.js', [path.join(__dirname, 'defi-topic-bank-e.js'), 'text/javascript; charset=utf-8']],
        ['/defi-topic-bank-f.js', [path.join(__dirname, 'defi-topic-bank-f.js'), 'text/javascript; charset=utf-8']],
        ['/defi-topic-bank-g.js', [path.join(__dirname, 'defi-topic-bank-g.js'), 'text/javascript; charset=utf-8']],
        ['/defi-topic-bank-h.js', [path.join(__dirname, 'defi-topic-bank-h.js'), 'text/javascript; charset=utf-8']],
        ...['manga', 'film', 'jeux', 'histoire', 'sport', 'musique', 'science', 'culture'].flatMap(theme =>
            Array.from({ length: ['histoire', 'science', 'culture'].includes(theme) ? 4 : 3 }, (_, index) => {
                const file = `defi-${theme}-expansion-${index + 1}.js`;
                return [`/${file}`, [path.join(__dirname, file), 'text/javascript; charset=utf-8']];
            })
        ),
        ['/bunker-player-original.jpg', [path.join(__dirname, 'bunker-player-original.jpg'), 'image/jpeg']],
        ['/bunker-route-02.jpg', [path.join(__dirname, 'bunker-route-02.jpg'), 'image/jpeg']],
        ['/bunker-route-03.jpg', [path.join(__dirname, 'bunker-route-03.jpg'), 'image/jpeg']],
        ['/bunker-route-04.jpg', [path.join(__dirname, 'bunker-route-04.jpg'), 'image/jpeg']],
        ['/bunker-route-05.jpg', [path.join(__dirname, 'bunker-route-05.jpg'), 'image/jpeg']],
        ['/bunker-route-06.jpg', [path.join(__dirname, 'bunker-route-06.jpg'), 'image/jpeg']],
        ['/defi-decor.jpg', [path.join(__dirname, 'defi-decor.jpg'), 'image/jpeg']],
        ['/inedexd.html', [path.join(__dirname, 'inedexd.html'), 'text/html; charset=utf-8']],
        ['/gemini-code-1792321382503.js', [sixBoxesScript, 'text/javascript; charset=utf-8']],
        ['/coin-pusher-tiktok.html', [coinPusherFile, 'text/html; charset=utf-8']],
        ['/carte-pusher.html', [path.join(__dirname, 'carte-pusher.html'), 'text/html; charset=utf-8']],
        ['/top-3-coin-pusher.html', [top3CoinPusherFile, 'text/html; charset=utf-8']],
        ['/images-vitrine/top-3-coin-pusher.png', [path.join(__dirname, 'images-vitrine', 'top-3-coin-pusher.png'), 'image/png']],
        ['/images-vitrine/supercar-remorque.png', [path.join(__dirname, 'images-vitrine', 'supercar-remorque.png'), 'image/png']],
        ['/images-vitrine/overlay-coffre-cristal.png', [path.join(__dirname, 'images-vitrine', 'overlay-coffre-cristal.png'), 'image/png']],
        ['/images-vitrine/overlay-bocal.png', [path.join(__dirname, 'images-vitrine', 'overlay-bocal.png'), 'image/png']],
        ['/coin-pusher-2000.html', [path.join(coinPusher2000Directory, 'index.html'), 'text/html; charset=utf-8']],
        ['/coin-pusher-3d-preview.html', [astraPush3dFile, 'text/html; charset=utf-8']],
        ['/gryphon-agency-coin-pusher-3d.html', [gryphonCoinPusher3dFile, 'text/html; charset=utf-8']],
        ['/bobo-pusher.html', [boboPusherFile, 'text/html; charset=utf-8']],
        ['/pousse-pieces-arcade-nouveau.html', [boboPusherFile, 'text/html; charset=utf-8']],
        ['/coin-pusher-canard.html', [coinPusherDuckFile, 'text/html; charset=utf-8']],
        ['/coin-pusher-tiktok-2d-ancien.html', [coinPusher2dOldFile, 'text/html; charset=utf-8']],
        ['/jeu-foot-tiktok-v2.html', [footballV2File, 'text/html; charset=utf-8']],
        ['/live-foot-interactif-stadium.html', [path.join(__dirname, 'live-foot-interactif-stadium.html'), 'text/html; charset=utf-8']],
        ['/aquarium-tiktok-live.html', [aquariumLiveFile, 'text/html; charset=utf-8']],
        ['/quartier-des-veilleurs.html', [path.join(__dirname, 'quartier-des-veilleurs.html'), 'text/html; charset=utf-8']],
        ['/petits-chevaux-tiktok.html', [petitTrotFile, 'text/html; charset=utf-8']],
        ['/petits-chevaux.html', [petitsChevauxFile, 'text/html; charset=utf-8']],
        ['/images-vitrine/petits-chevaux.png', [path.join(__dirname, 'images-vitrine', 'petits-chevaux.png'), 'image/png']],
        ['/lunar-interstellar.html', [lunarInterstellarFile, 'text/html; charset=utf-8']],
        ['/monopoly-royal-tiktok-live.html', [path.join(__dirname, 'monopoly-royal-tiktok-live.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/monopoly-royal-tiktok-live.png', [path.join(__dirname, 'images-vitrine', 'monopoly-royal-tiktok-live.png'), 'image/png']],
        ['/images-vitrine/lunar-interstellar.png', [path.join(__dirname, 'images-vitrine', 'lunar-interstellar.png'), 'image/png']],
        ['/wish-lab.html', [wishLabFile, 'text/html; charset=utf-8']],
        ['/bataille-des-planetes.html', [path.join(__dirname, 'bataille-des-planetes.html'), 'text/html; charset=utf-8']],
        ['/bataille-planetes-centre-frames.webp', [path.join(__dirname, 'bataille-planetes-centre-frames.webp'), 'image/webp']],
        ['/bataille-planetes-blanche-frames.webp', [path.join(__dirname, 'bataille-planetes-blanche-frames.webp'), 'image/webp']],
        ['/maya-island.html', [mayaIslandFile, 'text/html; charset=utf-8']],
        ['/maya-island/assets/index-D2suOsh3.js', [mayaIslandScriptFile, 'text/javascript; charset=utf-8']],
        ['/maya-island/assets/index-B0kkXLGt.css', [mayaIslandStylesheetFile, 'text/css; charset=utf-8']],
        ['/maya-island/images/maya-island-clean.jpg', [mayaIslandMapFile, 'image/jpeg']],
        ['/maya-island/maya-navigation.js', [path.join(mayaIslandDirectory, 'maya-navigation.js'), 'text/javascript; charset=utf-8']],
        ['/maya-island/assets/maya-navigation.css', [path.join(mayaIslandDirectory, 'assets', 'maya-navigation.css'), 'text/css; charset=utf-8']],
        ['/maya-island/assets/tiktok-header-connection.css', [path.join(mayaIslandDirectory, 'assets', 'tiktok-header-connection.css'), 'text/css; charset=utf-8']],
        ['/maya-island/assets/maya-map-fullscreen.css', [path.join(mayaIslandDirectory, 'assets', 'maya-map-fullscreen.css'), 'text/css; charset=utf-8']],
        ['/maya-island/assets/maya-game-fullscreen.css', [path.join(mayaIslandDirectory, 'assets', 'maya-game-fullscreen.css'), 'text/css; charset=utf-8']],
        ['/maya-island/assets/maya-game-cleanup.css', [path.join(mayaIslandDirectory, 'assets', 'maya-game-cleanup.css'), 'text/css; charset=utf-8']],
        ['/maya-island/assets/maya-staircase.css', [path.join(mayaIslandDirectory, 'assets', 'maya-staircase.css'), 'text/css; charset=utf-8']],
        ['/maya-island/assets/maya-water-mask.png', [path.join(mayaIslandDirectory, 'assets', 'maya-water-mask.png'), 'image/png']],
        ['/maya-island/assets/horse-racer.svg', [path.join(mayaIslandDirectory, 'assets', 'horse-racer.svg'), 'image/svg+xml']],
        ['/monde-du-ballon.html', [balloonGameFile, 'text/html; charset=utf-8']],
        ['/montgolfieres-tour.html', [montgolfieresTourFile, 'text/html; charset=utf-8']],
        ['/peluches-mutantes.html', [plushGameFile, 'text/html; charset=utf-8']],
        ['/noyau-des-abysses.html', [path.join(__dirname, 'noyau-des-abysses.html'), 'text/html; charset=utf-8']],
        ['/machine-cadeaux.html', [path.join(__dirname, 'machine-cadeaux.html'), 'text/html; charset=utf-8']],
        ['/machine_cadeaux_atelier_d_horlogerie_royale.html', [path.join(__dirname, 'machine_cadeaux_atelier_d_horlogerie_royale.html'), 'text/html; charset=utf-8']],
        ['/machina-cadeau-circulaire.html', [path.join(__dirname, 'machina-cadeau-circulaire.html'), 'text/html; charset=utf-8']],
        ['/machine-a-pinces.html', [path.join(__dirname, 'machine-a-pinces.html'), 'text/html; charset=utf-8']],
        ['/memoire-du-cirque.html', [path.join(__dirname, 'memoire-du-cirque.html'), 'text/html; charset=utf-8']],
        ['/lancer-de-cerceaux.html', [path.join(__dirname, 'lancer-de-cerceaux.html'), 'text/html; charset=utf-8']],
        ['/lion-temple-maya.html', [path.join(__dirname, 'lion-temple-maya.html'), 'text/html; charset=utf-8']],
        ['/mots-associes.html', [path.join(__dirname, 'mots-associes.html'), 'text/html; charset=utf-8']],
        ['/mot-du-live.html', [path.join(__dirname, 'mot-du-live.html'), 'text/html; charset=utf-8']],
        ['/dessiner-cest-gagne.html', [path.join(__dirname, 'dessiner-cest-gagne.html'), 'text/html; charset=utf-8']],
        ['/flipper-neon.html', [path.join(__dirname, 'flipper-neon.html'), 'text/html; charset=utf-8']],
        ['/gryphon-blackjack.html', [path.join(__dirname, 'gryphon-blackjack.html'), 'text/html; charset=utf-8']],
        ['/telepusher.html', [path.join(__dirname, 'telepusher.html'), 'text/html; charset=utf-8']],
        ['/machine-pusher.html', [path.join(__dirname, 'machine-pusher.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/clown-gauche-cut.png', [path.join(__dirname, 'images-vitrine', 'clown-gauche-cut.png'), 'image/png']],
        ['/images-vitrine/clown-gauche-basecut.png', [path.join(__dirname, 'images-vitrine', 'clown-gauche-basecut.png'), 'image/png']],
        ['/images-vitrine/clown-droite-cut.png', [path.join(__dirname, 'images-vitrine', 'clown-droite-cut.png'), 'image/png']],
        ['/images-vitrine/clown-droite-basecut.png', [path.join(__dirname, 'images-vitrine', 'clown-droite-basecut.png'), 'image/png']],
        ['/images-vitrine/decheterie.jpg', [path.join(__dirname, 'images-vitrine', 'decheterie.jpg'), 'image/jpeg']],
        ['/clowns-tomates.html', [path.join(__dirname, 'clowns-tomates.html'), 'text/html; charset=utf-8']],
        ['/peche-en-mer.html', [path.join(__dirname, 'peche-en-mer.html'), 'text/html; charset=utf-8']],
        ['/ile-au-tresor.html', [path.join(__dirname, 'ile-au-tresor.html'), 'text/html; charset=utf-8']],
        ['/course-karts.html', [path.join(__dirname, 'course-karts.html'), 'text/html; charset=utf-8']],
        ['/bouteilles-colorees.html', [bottleGameFile, 'text/html; charset=utf-8']],
        ['/a-prendre-ou-a-laisser.html', [dealGameFile, 'text/html; charset=utf-8']],
        ['/vrai-ou-faux.html', [trueFalseGameFile, 'text/html; charset=utf-8']],
        ['/course-de-billes.html', [marbleRaceGameFile, 'text/html; charset=utf-8']],
        ['/billes-tour.html', [path.join(__dirname, 'billes-tour.html'), 'text/html; charset=utf-8']],
        ['/course-de-billes-controle.html', [marbleRaceControlFile, 'text/html; charset=utf-8']],
        ['/peche-aux-canards.html', [duckFishingGameFile, 'text/html; charset=utf-8']],
        ['/tir-aux-canards-fou.html', [duckShootingGameFile, 'text/html; charset=utf-8']],
        ['/roue-du-cirque.html', [circusWheelGameFile, 'text/html; charset=utf-8']],
        ['/multirou.html', [path.join(__dirname, 'multirou.html'), 'text/html; charset=utf-8']],
        ['/araignee.html', [path.join(__dirname, 'araignee.html'), 'text/html; charset=utf-8']],
        ['/rallye-neon.html', [path.join(__dirname, 'rallye-neon.html'), 'text/html; charset=utf-8']],
        ['/apex-formula.html', [path.join(__dirname, 'apex-formula', 'index.html'), 'text/html; charset=utf-8']],
        ...apexFormulaAssetRoutes,
        ['/city-hunter-tiktok.html', [path.join(__dirname, 'city-hunter-tiktok.html'), 'text/html; charset=utf-8']],
        ['/pokefight-live.html', [path.join(__dirname, 'pokefight-live.html'), 'text/html; charset=utf-8']],
        ['/grand-prix-pokemon.html', [path.join(__dirname, 'grand-prix-pokemon.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/grand-prix-pokemon.png', [path.join(__dirname, 'images-vitrine', 'grand-prix-pokemon.png'), 'image/png']],
        ['/images-vitrine/pokefight-live.png', [path.join(__dirname, 'images-vitrine', 'pokefight-live.png'), 'image/png']],
        ['/images-vitrine/pokefight-space-loop.mp4', [path.join(__dirname, 'images-vitrine', 'pokefight-space-loop.mp4'), 'video/mp4']],
        ['/images-vitrine/pokefight-live-arena.mp4', [path.join(__dirname, 'images-vitrine', 'pokefight-live-arena.mp4'), 'video/mp4']],
        ['/coffre-incandescent.html', [path.join(__dirname, 'coffre-incandescent.html'), 'text/html; charset=utf-8']],
        ['/train-gemini.html', [path.join(__dirname, 'train-gemini.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/coffre-incandescent.png', [path.join(__dirname, 'images-vitrine', 'coffre-incandescent.png'), 'image/png']],
        ['/images-vitrine/apex-formula.jpg', [path.join(__dirname, 'images-vitrine', 'apex-formula.jpg'), 'image/jpeg']],
        ['/images-vitrine/city-hunter-tiktok.jpg', [path.join(__dirname, 'images-vitrine', 'city-hunter-tiktok.jpg'), 'image/jpeg']],
        ['/squid-storm.html', [path.join(squidStormDirectory, 'index.html'), 'text/html; charset=utf-8']],
        ['/tower-up.html', [towerUpFile, 'text/html; charset=utf-8']],
        ['/tir-a-la-corde.html', [path.join(__dirname, 'tir-a-la-corde.html'), 'text/html; charset=utf-8']],
        ['/tir_a_la_corde_tiktok_realiste.html', [path.join(__dirname, 'tir_a_la_corde_tiktok_realiste.html'), 'text/html; charset=utf-8']],
        ['/stand_piscine_de_ballons_en_pagaille.html', [path.join(__dirname, 'stand_piscine_de_ballons_en_pagaille.html'), 'text/html; charset=utf-8']],
        ['/gryphon-agency-live-tiktok-3d.html', [path.join(__dirname, 'gryphon-agency-live-tiktok-3d.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/gryphon-agency-live-tiktok-3d.png', [path.join(__dirname, 'images-vitrine', 'gryphon-agency-live-tiktok-3d.png'), 'image/png']],
        ['/morpion_live.html', [path.join(__dirname, 'morpion_live.html'), 'text/html; charset=utf-8']],
        ['/pont-de-verre.html', [path.join(__dirname, 'pont-de-verre.html'), 'text/html; charset=utf-8']],
        ['/gryphon-plinko', [gryphonPlinkoFile, 'text/html; charset=utf-8']],
        ['/index.html', [gryphonPlinkoFile, 'text/html; charset=utf-8']],
        ['/plinko.html', [plinkoFile, 'text/html; charset=utf-8']],
        ['/pachinko-live.html', [path.join(__dirname, 'pachinko-live.html'), 'text/html; charset=utf-8']],
        ['/live-photo-printer-studio.html', [path.join(__dirname, 'live-photo-printer-studio.html'), 'text/html; charset=utf-8']],
        ['/live-photo-printer-studio-realiste.html', [path.join(__dirname, 'live-photo-printer-studio-realiste.html'), 'text/html; charset=utf-8']],
        ['/gryphon-zombie.html', [path.join(__dirname, 'gryphon-zombie.html'), 'text/html; charset=utf-8']],
        ['/gryphon-box.html', [path.join(__dirname, 'gryphon-box.html'), 'text/html; charset=utf-8']],
        ['/bonneteau-urbain.html', [path.join(__dirname, 'bonneteau-urbain.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/bonneteau-urbain.svg', [path.join(__dirname, 'images-vitrine', 'bonneteau-urbain.svg'), 'image/svg+xml; charset=utf-8']],
        ['/images-vitrine/gryphon-box.svg', [path.join(__dirname, 'images-vitrine', 'gryphon-box.svg'), 'image/svg+xml; charset=utf-8']],
        ['/images-vitrine/gryphon-box.webp', [path.join(__dirname, 'images-vitrine', 'gryphon-box.webp'), 'image/webp']],
        ['/videos/griffons-demoniaques.mp4', [path.join(__dirname, 'videos', 'griffons-demoniaques.mp4'), 'video/mp4']],
        ['/videos/griffons-demoniaques.mp3', [path.join(__dirname, 'videos', 'griffons-demoniaques.mp3'), 'audio/mpeg']],
        ['/zombie-unter.html', [path.join(__dirname, 'zombie-unter.html'), 'text/html; charset=utf-8']],
        ['/aegis-city-meteorites.html', [path.join(__dirname, 'aegis-city-meteorites.html'), 'text/html; charset=utf-8']],
        ['/roue-de-la-fortune-tiktok.html', [path.join(__dirname, 'roue-de-la-fortune-tiktok.html'), 'text/html; charset=utf-8']],
        ['/juste-prix.html', [path.join(__dirname, 'juste-prix.html'), 'text/html; charset=utf-8']],
        ['/le-rat-mutant.html', [path.join(__dirname, 'le-rat-mutant.html'), 'text/html; charset=utf-8']],
        ['/images-vitrine/le-rat-mutant.png', [path.join(__dirname, 'images-vitrine', 'le-rat-mutant.png'), 'image/png']],
        ['/gryphon-zombie-assets/laser-pistol-80/scene.gltf', [path.join(__dirname, 'gryphon-zombie-assets', 'laser-pistol-80', 'scene.gltf'), 'model/gltf+json; charset=utf-8']],
        ['/gryphon-zombie-assets/laser-pistol-80/scene.bin', [path.join(__dirname, 'gryphon-zombie-assets', 'laser-pistol-80', 'scene.bin'), 'application/octet-stream']],
        ['/gryphon-zombie-assets/laser-pistol-80/textures/Scene_-_Root_baseColor.png', [path.join(__dirname, 'gryphon-zombie-assets', 'laser-pistol-80', 'textures', 'Scene_-_Root_baseColor.png'), 'image/png']],
        ['/gryphon-zombie-assets/laser-pistol-80/textures/Scene_-_Root_normal.png', [path.join(__dirname, 'gryphon-zombie-assets', 'laser-pistol-80', 'textures', 'Scene_-_Root_normal.png'), 'image/png']],
        ['/gryphon-zombie-assets/ray-gun-black-ops/scene.gltf', [path.join(__dirname, 'gryphon-zombie-assets', 'ray-gun-black-ops', 'scene.gltf'), 'model/gltf+json; charset=utf-8']],
        ['/gryphon-zombie-assets/ray-gun-black-ops/scene.bin', [path.join(__dirname, 'gryphon-zombie-assets', 'ray-gun-black-ops', 'scene.bin'), 'application/octet-stream']],
        ['/gryphon-zombie-assets/ray-gun-black-ops/license.txt', [path.join(__dirname, 'gryphon-zombie-assets', 'ray-gun-black-ops', 'license.txt'), 'text/plain; charset=utf-8']],
        ['/gryphon-zombie-assets/mystery-box/scene.gltf', [path.join(__dirname, 'gryphon-zombie-assets', 'mystery-box', 'scene.gltf'), 'model/gltf+json; charset=utf-8']],
        ['/gryphon-zombie-assets/mystery-box/scene.bin', [path.join(__dirname, 'gryphon-zombie-assets', 'mystery-box', 'scene.bin'), 'application/octet-stream']],
        ['/gryphon-zombie-assets/mystery-box/textures/Mysteri_Box_Mystery_BoxMat_baseColor.png', [path.join(__dirname, 'gryphon-zombie-assets', 'mystery-box', 'textures', 'Mysteri_Box_Mystery_BoxMat_baseColor.png'), 'image/png']],
        ['/gryphon-zombie-assets/mystery-box/textures/Mysteri_Box_Mystery_BoxMat_metallicRoughness.png', [path.join(__dirname, 'gryphon-zombie-assets', 'mystery-box', 'textures', 'Mysteri_Box_Mystery_BoxMat_metallicRoughness.png'), 'image/png']],
        ['/gryphon-zombie-assets/mystery-box/textures/Mysteri_Box_Mystery_BoxMat_normal.png', [path.join(__dirname, 'gryphon-zombie-assets', 'mystery-box', 'textures', 'Mysteri_Box_Mystery_BoxMat_normal.png'), 'image/png']],
        ['/gryphon-zombie-assets/mystery-box/textures/Mystery_Tapa_Mystery_BoxMat_emissive.png', [path.join(__dirname, 'gryphon-zombie-assets', 'mystery-box', 'textures', 'Mystery_Tapa_Mystery_BoxMat_emissive.png'), 'image/png']],
        ['/griffon-gauche.jpg', [gryphonImage, 'image/jpeg']],
        ['/donut.jpg', [path.join(__dirname, 'donut.jpg'), 'image/jpeg']],
        ['/epee-fanfan-detouree.png', [gryphonSwordImage, 'image/png']],
        ['/aquarium-fish-boss.png', [aquariumFishBossImage, 'image/png']],
        ['/images-vitrine/table-a-pieces.png', [path.join(__dirname, 'images-vitrine', 'table-a-pieces.png'), 'image/png']],
        ['/images-vitrine/escape-bunker.png', [path.join(__dirname, 'images-vitrine', 'escape-bunker.png'), 'image/png']],
        ['/images-vitrine/defi-des-questions.png', [path.join(__dirname, 'images-vitrine', 'defi-des-questions.png'), 'image/png']],
        ['/images-vitrine/pendu.png', [path.join(__dirname, 'images-vitrine', 'pendu.png'), 'image/png']],
        ['/images-vitrine/gryphon-plinko.png', [path.join(__dirname, 'images-vitrine', 'gryphon-plinko.png'), 'image/png']],
        ['/images-vitrine/pachinko-live.png', [path.join(__dirname, 'images-vitrine', 'pachinko-live.png'), 'image/png']],
        ['/images-vitrine/live-photo-printer-studio.png', [path.join(__dirname, 'images-vitrine', 'live-photo-printer-studio.png'), 'image/png']],
        ['/images-vitrine/gryphon-zombie.png', [path.join(__dirname, 'images-vitrine', 'gryphon-zombie.png'), 'image/png']],
        ['/images-vitrine/zombie-unter.png', [path.join(__dirname, 'images-vitrine', 'zombie-unter.png'), 'image/png']],
        ['/images-vitrine/aegis-city-meteorites.png', [path.join(__dirname, 'images-vitrine', 'aegis-city-meteorites.png'), 'image/png']],
        ['/images-vitrine/dessiner-cest-gagne.png', [path.join(__dirname, 'images-vitrine', 'dessiner-cest-gagne.png'), 'image/png']],
        ['/images-vitrine/gryphon-tiktok-profile.png', [path.join(__dirname, 'images-vitrine', 'gryphon-tiktok-profile.png'), 'image/png']],
        ['/images-vitrine/aquarium-live.png', [path.join(__dirname, 'images-vitrine', 'aquarium-live.png'), 'image/png']],
        ['/images-vitrine/quartier-des-veilleurs.png', [path.join(__dirname, 'images-vitrine', 'quartier-des-veilleurs.png'), 'image/png']],
        ['/images-vitrine/multirou-apercu.png', [path.join(__dirname, 'images-vitrine', 'multirou-apercu.png'), 'image/png']],
        ['/images-vitrine/coin-pusher.png', [path.join(__dirname, 'images-vitrine', 'coin-pusher.png'), 'image/png']],
        ['/images-vitrine/carte-pusher.svg', [path.join(__dirname, 'images-vitrine', 'carte-pusher.svg'), 'image/svg+xml']],
        ['/images-vitrine/astra-push.png', [path.join(__dirname, 'images-vitrine', 'astra-push.png'), 'image/png']],
        ['/images-vitrine/gryphon-agency-coin-pusher-3d.png', [path.join(__dirname, 'images-vitrine', 'gryphon-agency-coin-pusher-3d.png'), 'image/png']],
        ['/images-vitrine/bobo-pusher.png', [path.join(__dirname, 'images-vitrine', 'bobo-pusher.png'), 'image/png']],
        ['/images-vitrine/coin-pusher-2000.png', [path.join(__dirname, 'images-vitrine', 'coin-pusher-2000.png'), 'image/png']],
        ['/images-vitrine/pousse-pieces-arcade-nouveau.png', [path.join(__dirname, 'images-vitrine', 'bobo-pusher.png'), 'image/png']],
        ['/images-vitrine/coin-pusher-canard.png', [path.join(__dirname, 'images-vitrine', 'coin-pusher-canard.png'), 'image/png']],
        ['/images-vitrine/wish-lab.png', [path.join(__dirname, 'images-vitrine', 'wish-lab.png'), 'image/png']],
        ['/images-vitrine/coup-de-pied.png', [path.join(__dirname, 'images-vitrine', 'coup-de-pied.png'), 'image/png']],
        ['/images-vitrine/ambiance-stade-maximale.png', [path.join(__dirname, 'images-vitrine', 'ambiance-stade-maximale.png'), 'image/png']],
        ['/images-vitrine/coffres.png', [path.join(__dirname, 'images-vitrine', 'coffres.png'), 'image/png']],
        ['/images-vitrine/six-boites.png', [path.join(__dirname, 'images-vitrine', 'six-boites.png'), 'image/png']],
        ['/images-vitrine/petit-trot.png', [path.join(__dirname, 'images-vitrine', 'petit-trot.png'), 'image/png']],
        ['/images-vitrine/monde-du-ballon.png', [path.join(__dirname, 'images-vitrine', 'monde-du-ballon.png'), 'image/png']],
        ['/images-vitrine/monde-du-ballon-double.png', [path.join(__dirname, 'images-vitrine', 'monde-du-ballon-double.png'), 'image/png']],
        ['/images-vitrine/montgolfieres-tour.png', [path.join(__dirname, 'images-vitrine', 'montgolfieres-tour.png'), 'image/png']],
        ['/images-vitrine/peluches-mutantes-apercu.png', [path.join(__dirname, 'images-vitrine', 'peluches-mutantes-apercu.png'), 'image/png']],
        ['/images-vitrine/live-foot-interactif-stadium.png', [path.join(__dirname, 'images-vitrine', 'live-foot-interactif-stadium.png'), 'image/png']],
        ['/images-vitrine/machine-cadeaux.png', [path.join(__dirname, 'images-vitrine', 'machine-cadeaux.png'), 'image/png']],
        ['/images-vitrine/machine-cadeaux-circulaire.png', [path.join(__dirname, 'images-vitrine', 'machine-cadeaux-circulaire.png'), 'image/png']],
        ['/images-vitrine/machine-a-pinces.png', [path.join(__dirname, 'images-vitrine', 'machine-a-pinces.png'), 'image/png']],
        ['/images-vitrine/memoire-du-cirque.png', [path.join(__dirname, 'images-vitrine', 'memoire-du-cirque.png'), 'image/png']],
        ['/images-vitrine/lancer-de-cerceaux.png', [path.join(__dirname, 'images-vitrine', 'lancer-de-cerceaux.png'), 'image/png']],
        ['/images-vitrine/lion-temple-maya.png', [path.join(__dirname, 'images-vitrine', 'lion-temple-maya.png'), 'image/png']],
        ['/images-vitrine/mots-associes.png', [path.join(__dirname, 'images-vitrine', 'mots-associes.png'), 'image/png']],
        ['/images-vitrine/flipper-neon.png', [path.join(__dirname, 'images-vitrine', 'flipper-neon.png'), 'image/png']],
        ['/images-vitrine/gryphon-blackjack.png', [path.join(__dirname, 'images-vitrine', 'gryphon-blackjack.png'), 'image/png']],
        ['/images-vitrine/telepusher.png', [path.join(__dirname, 'images-vitrine', 'telepusher.png'), 'image/png']],
        ['/images-vitrine/machine-pusher.png', [path.join(__dirname, 'images-vitrine', 'machine-pusher.png'), 'image/png']],
        ['/images-vitrine/clowns-tomates.png', [path.join(__dirname, 'images-vitrine', 'clowns-tomates.png'), 'image/png']],
        ['/images-vitrine/peche-en-mer.png', [path.join(__dirname, 'images-vitrine', 'peche-en-mer.png'), 'image/png']],
        ['/images-vitrine/ile-au-tresor.png', [path.join(__dirname, 'images-vitrine', 'ile-au-tresor.png'), 'image/png']],
        ['/images-vitrine/ile-au-tresor-vitrine.png', [path.join(__dirname, 'images-vitrine', 'ile-au-tresor-vitrine.png'), 'image/png']],
        ['/images-vitrine/course-karts.png', [path.join(__dirname, 'images-vitrine', 'course-karts.png'), 'image/png']],
        ['/images-vitrine/peche-math-fish95.png', [path.join(__dirname, 'images-vitrine', 'peche-math-fish95.png'), 'image/png']],
        ['/images-vitrine/bouteilles-colorees-apercu.png', [path.join(__dirname, 'images-vitrine', 'bouteilles-colorees-apercu.png'), 'image/png']],
        ['/images-vitrine/a-prendre-ou-a-laisser-apercu.png', [path.join(__dirname, 'images-vitrine', 'a-prendre-ou-a-laisser-apercu.png'), 'image/png']],
        ['/images-vitrine/vrai-ou-faux-apercu.png', [path.join(__dirname, 'images-vitrine', 'vrai-ou-faux-apercu.png'), 'image/png']],
        ['/images-vitrine/course-de-billes-apercu.png', [path.join(__dirname, 'images-vitrine', 'course-de-billes-apercu.png'), 'image/png']],
        ['/images-vitrine/billes-tour.png', [path.join(__dirname, 'images-vitrine', 'billes-tour.png'), 'image/png']],
        ['/images-vitrine/course-de-billes-apercu.webm', [path.join(__dirname, 'images-vitrine', 'course-de-billes-apercu.webm'), 'video/webm']],
        ['/images-vitrine/peche-aux-canards-apercu.png', [path.join(__dirname, 'images-vitrine', 'peche-aux-canards-apercu.png'), 'image/png']],
        ['/images-vitrine/tir-aux-canards-fou.png', [path.join(__dirname, 'images-vitrine', 'tir-aux-canards-fou.png'), 'image/png']],
        ['/images-vitrine/roue-du-cirque-apercu.png', [path.join(__dirname, 'images-vitrine', 'roue-du-cirque-apercu.png'), 'image/png']],
        ['/images-vitrine/roue-de-la-fortune-tiktok.png', [path.join(__dirname, 'images-vitrine', 'roue-de-la-fortune-tiktok.png'), 'image/png']],
        ['/images-vitrine/juste-prix.png', [path.join(__dirname, 'images-vitrine', 'juste-prix.png'), 'image/png']],
        ['/images-vitrine/araignee.png', [path.join(__dirname, 'images-vitrine', 'araignee.png'), 'image/png']],
        ['/images-vitrine/rallye-neon.png', [path.join(__dirname, 'images-vitrine', 'rallye-neon.png'), 'image/png']],
        ['/images-vitrine/squid-storm.png', [path.join(__dirname, 'images-vitrine', 'squid-storm.png'), 'image/png']],
        ['/images-vitrine/tower-up.png', [path.join(__dirname, 'images-vitrine', 'tower-up.png'), 'image/png']],
        ['/images-vitrine/tir-a-la-corde.svg', [path.join(__dirname, 'images-vitrine', 'tir-a-la-corde.svg'), 'image/svg+xml; charset=utf-8']],
        ['/images-vitrine/tir-a-la-corde-tiktok-realiste.png', [path.join(__dirname, 'images-vitrine', 'tir-a-la-corde-tiktok-realiste.png'), 'image/png']],
        ['/images-vitrine/stand-piscine-de-ballons-en-pagaille.png', [path.join(__dirname, 'images-vitrine', 'stand-piscine-de-ballons-en-pagaille.png'), 'image/png']],
        ['/images-vitrine/morpion-live.png', [path.join(__dirname, 'images-vitrine', 'morpion-live.png'), 'image/png']],
        ['/images-vitrine/pont-de-verre.svg', [path.join(__dirname, 'images-vitrine', 'pont-de-verre.svg'), 'image/svg+xml; charset=utf-8']],
        ['/images-vitrine/noyau-des-abysses.svg', [path.join(__dirname, 'images-vitrine', 'noyau-des-abysses.svg'), 'image/svg+xml; charset=utf-8']],
        ['/images-vitrine/mot-du-live.svg', [path.join(__dirname, 'images-vitrine', 'mot-du-live.svg'), 'image/svg+xml; charset=utf-8']],
        ['/images-vitrine/clown-cirque.png', [path.join(__dirname, 'images-vitrine', 'clown-cirque.png'), 'image/png']],
        ['/matter.min.js', [matterFile, 'text/javascript; charset=utf-8']],
        ['/node_modules/matter-js/build/matter.min.js', [matterFile, 'text/javascript; charset=utf-8']],
        ['/ballon-foot-reel.jpg', [footballImage, 'image/jpeg']]
    ]);
    let route = routes.get(pathname);
    if (!route) {
        const webpMatch = pathname.match(/^\/images-vitrine\/([a-z0-9._-]+)\.webp$/i);
        if (webpMatch) {
            const baseRoute = `/images-vitrine/${webpMatch[1]}`;
            const sourceRoute = routes.get(`${baseRoute}.png`) ||
                routes.get(`${baseRoute}.jpg`) ||
                routes.get(`${baseRoute}.jpeg`);
            if (sourceRoute && sourceRoute[1].startsWith('image/')) {
                route = [sourceRoute[0].replace(/\.(?:png|jpe?g)$/i, '.webp'), 'image/webp'];
            }
        }
    }
    if (!route && pathname.startsWith('/squid-storm/')) {
        const relativeFile = pathname.slice('/squid-storm/'.length);
        const resolvedFile = path.resolve(squidStormDirectory, relativeFile);
        const allowedExtensions = new Map([
            ['.css', 'text/css; charset=utf-8'],
            ['.gif', 'image/gif'],
            ['.js', 'text/javascript; charset=utf-8'],
            ['.jpg', 'image/jpeg'],
            ['.png', 'image/png'],
            ['.svg', 'image/svg+xml'],
            ['.webp', 'image/webp'],
            ['.woff2', 'font/woff2']
        ]);
        const contentType = allowedExtensions.get(path.extname(resolvedFile).toLowerCase());
        if (!/^(?:assets|images)\/[a-zA-Z0-9._/-]+$/.test(relativeFile) ||
            relativeFile.split('/').includes('..') ||
            !resolvedFile.startsWith(`${squidStormDirectory}${path.sep}`) ||
            !contentType) {
            res.writeHead(404);
            res.end('Ressource SQUID STORM introuvable.');
            return;
        }
        route = [resolvedFile, contentType];
    }
    if (!route && pathname.startsWith('/coin-pusher-2000/')) {
        const relativeFile = pathname.slice('/coin-pusher-2000/'.length);
        const resolvedFile = path.resolve(coinPusher2000Directory, relativeFile);
        const allowedExtensions = new Map([
            ['.css', 'text/css; charset=utf-8'],
            ['.exr', 'application/octet-stream'],
            ['.glb', 'model/gltf-binary'],
            ['.html', 'text/html; charset=utf-8'],
            ['.js', 'text/javascript; charset=utf-8'],
            ['.png', 'image/png'],
            ['.txt', 'text/plain; charset=utf-8'],
            ['.woff2', 'font/woff2']
        ]);
        const contentType = allowedExtensions.get(path.extname(resolvedFile).toLowerCase());
        if (!/^(?:assets|views|rapier3d-f64)\/[a-zA-Z0-9._/-]+$/.test(relativeFile) ||
            relativeFile.split('/').includes('..') ||
            !resolvedFile.startsWith(`${coinPusher2000Directory}${path.sep}`) ||
            !contentType) {
            res.writeHead(404);
            res.end('Ressource Coin Pusher 2000 introuvable.');
            return;
        }
        route = [resolvedFile, contentType];
    }
    if (!route && /^\/sequences\/[\w-]+\.(png|json)$/.test(pathname)) {
        route = [path.join(__dirname, pathname), pathname.endsWith('.json') ? 'application/json; charset=utf-8' : 'image/png'];
    }
    const giftImageMatch = /^\/images-vitrine\/petit-trot-cadeaux\/([a-z0-9-]+\.png)$/.exec(pathname);
    if (!route && giftImageMatch) {
        route = [path.join(__dirname, 'images-vitrine', 'petit-trot-cadeaux', giftImageMatch[1]), 'image/png'];
    }

    if (pathname.startsWith('/uploaded-games/')) {
        if (!access.canAccessGames(req)) {
            res.writeHead(302, {
                'Cache-Control': 'no-store',
                Location: access.isAuthenticated(req) ? '/?acces=jeux' : '/?connexion=requise'
            });
            res.end();
            return;
        }
        const gameId = pathname.slice('/uploaded-games/'.length);
        const game = store.listGames().find(item => item.id === gameId && item.uploaded);
        if (!game || !/^[a-f0-9-]{36}$/.test(game.id)) {
            res.writeHead(404);
            res.end('Jeu introuvable.');
            return;
        }
        if (store.getHiddenGames().includes(game.id) && !access.isAdmin(req)) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Jeu introuvable.');
            return;
        }
        if (!access.canAccessGames(req, game.id)) {
            res.writeHead(302, {
                'Cache-Control': 'no-store',
                Location: '/?acces=jeux'
            });
            res.end();
            return;
        }
        fs.readFile(path.join(store.getGameFilesDirectory(), game.html), (error, content) => {
            if (error) {
                console.error('Fichier de jeu importé introuvable :', error.message);
                res.writeHead(500);
                res.end('Fichier de jeu introuvable.');
                return;
            }
            res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/html; charset=utf-8'
            });
            res.end(injectArcadeScripts(content.toString('utf8'), pathname));
        });
        return;
    }

    if (pathname.startsWith('/cadeaux-machine/')) {
        const file = pathname.slice('/cadeaux-machine/'.length);
        if (!/^[a-z0-9-]+\.(?:svg|png|jpg|gif|mp4)$/.test(file)) {
            res.writeHead(404);
            res.end('Image introuvable.');
            return;
        }
        fs.readFile(path.join(__dirname, 'cadeaux-machine', file), (error, content) => {
            if (error) {
                res.writeHead(404);
                res.end('Image introuvable.');
                return;
            }
            res.writeHead(200, {
                'Cache-Control': 'public, max-age=3600',
                'Content-Type': file.endsWith('.svg') ? 'image/svg+xml' : file.endsWith('.png') ? 'image/png' : file.endsWith('.gif') ? 'image/gif' : file.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg',
                'X-Content-Type-Options': 'nosniff'
            });
            res.end(content);
        });
        return;
    }

    if (pathname === '/favicon.ico') {
        res.writeHead(204, {
            'Cache-Control': 'public, max-age=86400',
            'Content-Type': 'image/x-icon'
        });
        res.end();
        return;
    }
    if (pathname.startsWith('/game-assets/')) {
        const filename = pathname.slice('/game-assets/'.length);
        if (!/^[a-f0-9-]{36}\.(?:png|jpe?g|webp)$/.test(filename)) {
            res.writeHead(404);
            res.end('Image introuvable.');
            return;
        }
        fs.readFile(path.join(store.getGameFilesDirectory(), filename), (error, content) => {
            if (error) {
                res.writeHead(error.code === 'ENOENT' ? 404 : 500);
                res.end('Image introuvable.');
                return;
            }
            const extension = path.extname(filename).toLowerCase();
            const contentType = extension === '.png' ? 'image/png'
                : extension === '.webp' ? 'image/webp' : 'image/jpeg';
            res.writeHead(200, {
                'Cache-Control': 'public, max-age=3600',
                'Content-Type': contentType,
                'X-Content-Type-Options': 'nosniff'
            });
            res.end(content);
        });
        return;
    }

    if (route && pathname === '/live-alerts.html' && !access.isAdmin(req)) {
        res.writeHead(302, {
            'Cache-Control': 'no-store',
            Location: access.isAuthenticated(req) ? '/?acces=alertes' : '/?connexion=requise'
        });
        res.end();
    } else if (route && pathname === '/deepface-live.html' && !access.isPrimaryAdmin(req)) {
        res.writeHead(302, {
            'Cache-Control': 'no-store',
            Location: access.isAuthenticated(req) ? '/?acces=administrateur' : '/?connexion=requise'
        });
        res.end();
    } else if (route) {
        const hasArcadeGameAccess = access.canAccessGames(req);
        if (tiktokFreeGames.requiresTikTokAccess(pathname, hasArcadeGameAccess)) {
            const identity = tiktokFreeGames.getIdentity(req);
            if (!identity) {
                tiktokFreeGames.sendAccessPage(
                    res,
                    401,
                    'unauthenticated',
                    `${pathname}${requestUrl.search}`
                );
                return;
            }
            const status = store.getTikTokFreeGameStatus(identity.playerId, getApplicationDate());
            if (!status || status.banned || !status.allowed) {
                tiktokFreeGames.sendAccessPage(
                    res,
                    403,
                    status?.banned ? 'banned' : 'limit'
                );
                return;
            }
        }
        const gameId = gameRouteIds.get(pathname);
        if (gameId && store.getHiddenGames().includes(gameId) && !access.isAdmin(req)) {
            res.writeHead(404, { 'Cache-Control': 'no-store' });
            res.end('Jeu introuvable.');
            return;
        }
        if (protectedRoutes.has(pathname) && !freeTrialRoutes.has(pathname) &&
            (!access.canAccessGames(req) ||
                (gameId !== undefined && !access.canAccessGames(req, gameId)))) {
            res.writeHead(302, {
                'Cache-Control': 'no-store',
                Location: access.isAuthenticated(req) ? '/?acces=jeux' : '/?connexion=requise'
            });
            res.end();
            return;
        }
        const [requestedFile, contentType] = route;
        // Si l'image n'est pas dans images-vitrine/ (import à plat sur GitHub), on la cherche à la racine.
        const flatFile = path.join(__dirname, path.basename(requestedFile));
        const sourceFile = !fs.existsSync(requestedFile) && fs.existsSync(flatFile) ? flatFile : requestedFile;
        fs.readFile(sourceFile, (error, content) => {
            if (error) {
                res.writeHead(500);
                return res.end('Fichier de jeu introuvable.');
            }
            const headers = { 'Content-Type': contentType };
            if (contentType.startsWith('text/html;')) {
                headers['Cache-Control'] = 'no-store';
            } else if (contentType.startsWith('text/javascript;')) {
                headers['Cache-Control'] = protectedRoutes.has(pathname)
                    ? 'private, max-age=300'
                    : 'public, max-age=300';
            } else if (contentType.startsWith('image/')) {
                headers['Cache-Control'] = 'public, max-age=3600';
            } else if (pathname === '/videos/griffons-demoniaques.mp4' ||
                pathname === '/videos/griffons-demoniaques.mp3') {
                headers['Cache-Control'] = 'public, max-age=3600';
            } else if (pathname.startsWith('/coin-pusher-2000/')) {
                headers['Cache-Control'] = 'public, max-age=3600';
            }
            if (pathname === '/live-alerts-sw.js') {
                headers['Cache-Control'] = 'no-store';
                headers['Service-Worker-Allowed'] = '/';
                headers['X-Content-Type-Options'] = 'nosniff';
            }
            res.writeHead(200, headers);
            res.end(contentType.startsWith('text/html;')
                ? injectArcadeScripts(content.toString('utf8'), pathname, hasArcadeGameAccess)
                : content);
        });
    } else {
        res.writeHead(404);
        res.end('Introuvable');
    }
});

function readJsonBody(req, res, callback, maxBytes = 8192) {
    let body = '';
    let tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', chunk => {
        if (tooLarge) return;
        body += chunk;
        if (Buffer.byteLength(body, 'utf8') > maxBytes) {
            tooLarge = true;
            body = '';
        }
    });
    req.on('end', () => {
        if (tooLarge) {
            res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ success: false, message: 'Requête trop volumineuse.' }));
            return;
        }
        let parsed;
        try {
            parsed = JSON.parse(body);
        } catch {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ success: false, message: 'Requête invalide.' }));
            return;
        }
        callback(parsed && typeof parsed === 'object' ? parsed : {});
    });
}

const wss = new WebSocket.Server({ noServer: true, maxPayload: 512 * 1024 });
const deepFaceLiveRelay = new DeepFaceLiveRelay(WebSocket);
const publicPachinkoRelayGate = new PublicPachinkoRelayGate();
const publicPachinkoSockets = new WeakSet();
const publicPachinkoConnectedSockets = new WeakSet();
const publicPachinkoAdmissions = new WeakMap();
const publicPachinkoConnectTimeouts = new WeakMap();
const freeGameRelaySockets = new WeakSet();
const freeGameRelayConnectedSockets = new WeakSet();
const freeGameRelayGameIds = new WeakMap();
const freeGameRelayUsernames = new WeakMap();
const freeGameRelayConnectTimeouts = new WeakMap();
const MAX_PUBLIC_PACHINKO_SESSIONS = 3;
const liveTtsClientUsernames = new WeakMap();
const liveTtsClientOwners = new WeakMap();
const liveTtsSockets = new Set();
const overlaySockets = new Map();
const mediaAlertOverlaySockets = new WeakSet();
const treasureOverlaySocketOwners = new Map();
const treasureOverlaySocketTikTokUsernames = new Map();
const voiceMaskSockets = new Map();
const voiceMaskOverlaySocketsByOwner = new Map();
const voiceMaskControlSocketsByOwner = new Map();
const voiceMaskStates = new Map();
const voiceMaskLastLevelAt = new WeakMap();
const voiceMaskLastJawAt = new WeakMap();
const voiceMaskLastFaceAt = new WeakMap();
const voiceMaskLastPoseAt = new WeakMap();
const faceAvatarSockets = new Map();
const faceAvatarOverlaySocketsByToken = new Map();
const faceAvatarControlSocketsByToken = new Map();
const faceAvatarTrackingStates = new Map();
const faceAvatarLastTrackingAt = new WeakMap();
const voiceMaskPoseJointNames = [
    'leftShoulder',
    'rightShoulder',
    'leftElbow',
    'rightElbow',
    'leftWrist',
    'rightWrist',
    'leftHip',
    'rightHip'
];
const authenticatedClientUsernames = new Map();
const authenticatedTtsClientUsernames = new Map();

function createDefaultVoiceMaskPose() {
    const point = () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 });
    return {
        active: false,
        joints: Object.fromEntries(voiceMaskPoseJointNames.map(name => [name, point()]))
    };
}

function createDefaultVoiceMaskState() {
    return {
        maskId: 'iron-man',
        level: 0,
        mouthOpen: 0,
        face: { yaw: 0, pitch: 0, roll: 0, x: 0, y: 0, scale: 1, blinkLeft: 0, blinkRight: 0, gazeX: 0, gazeY: 0, active: false },
        pose: createDefaultVoiceMaskPose()
    };
}

function getVoiceMaskSocketSet(socketMap, owner) {
    let sockets = socketMap.get(owner);
    if (!sockets) {
        sockets = new Set();
        socketMap.set(owner, sockets);
    }
    return sockets;
}

function sendVoiceMaskOverlayMessage(owner, message) {
    const encoded = JSON.stringify(message);
    for (const socket of voiceMaskOverlaySocketsByOwner.get(owner) || []) {
        if (socket.readyState === WebSocket.OPEN) socket.send(encoded);
    }
}

function sendVoiceMaskControllerStatus(owner) {
    const encoded = JSON.stringify({
        type: 'VOICE_MASK_STATUS',
        overlayCount: voiceMaskOverlaySocketsByOwner.get(owner)?.size || 0
    });
    for (const socket of voiceMaskControlSocketsByOwner.get(owner) || []) {
        if (socket.readyState === WebSocket.OPEN) socket.send(encoded);
    }
}

function removeVoiceMaskSocket(socket) {
    const connection = voiceMaskSockets.get(socket);
    if (!connection) return;
    voiceMaskSockets.delete(socket);
    const socketMap = connection.role === 'overlay'
        ? voiceMaskOverlaySocketsByOwner
        : voiceMaskControlSocketsByOwner;
    const sockets = socketMap.get(connection.owner);
    sockets?.delete(socket);
    if (sockets && !sockets.size) socketMap.delete(connection.owner);
    if (connection.role === 'overlay') {
        sendVoiceMaskControllerStatus(connection.owner);
    } else if (!sockets?.size) {
        const state = voiceMaskStates.get(connection.owner) || createDefaultVoiceMaskState();
        state.mouthOpen = 0;
        state.face = createDefaultVoiceMaskState().face;
        state.pose = createDefaultVoiceMaskPose();
        voiceMaskStates.set(connection.owner, state);
        sendVoiceMaskOverlayMessage(connection.owner, { type: 'VOICE_MASK_JAW', mouthOpen: 0 });
        sendVoiceMaskOverlayMessage(connection.owner, { type: 'VOICE_MASK_FACE', face: state.face });
        sendVoiceMaskOverlayMessage(connection.owner, { type: 'VOICE_MASK_POSE', pose: state.pose });
    }
}

function getFaceAvatarSocketSet(socketMap, token) {
    let sockets = socketMap.get(token);
    if (!sockets) {
        sockets = new Set();
        socketMap.set(token, sockets);
    }
    return sockets;
}

function sendFaceAvatarOverlayState(token, state) {
    const encoded = JSON.stringify(state);
    for (const socket of faceAvatarOverlaySocketsByToken.get(token) || []) {
        if (socket.readyState === WebSocket.OPEN) socket.send(encoded);
    }
}

function sendFaceAvatarControllerStatus(token) {
    const encoded = JSON.stringify({
        type: 'FACE_AVATAR_STATUS',
        overlayCount: faceAvatarOverlaySocketsByToken.get(token)?.size || 0
    });
    for (const socket of faceAvatarControlSocketsByToken.get(token) || []) {
        if (socket.readyState === WebSocket.OPEN) socket.send(encoded);
    }
}

function removeFaceAvatarSocket(socket) {
    const connection = faceAvatarSockets.get(socket);
    if (!connection) return;
    faceAvatarSockets.delete(socket);
    const socketMap = connection.role === 'overlay'
        ? faceAvatarOverlaySocketsByToken
        : faceAvatarControlSocketsByToken;
    const sockets = socketMap.get(connection.token);
    sockets?.delete(socket);
    if (sockets && !sockets.size) socketMap.delete(connection.token);

    if (connection.role === 'control' && !sockets?.size) {
        const state = faceAvatarRelay.createDefaultFaceAvatarTracking();
        faceAvatarTrackingStates.set(connection.token, state);
        sendFaceAvatarOverlayState(connection.token, state);
    }
    sendFaceAvatarControllerStatus(connection.token);
    if (!faceAvatarOverlaySocketsByToken.has(connection.token) &&
        !faceAvatarControlSocketsByToken.has(connection.token)) {
        faceAvatarTrackingStates.delete(connection.token);
    }
}

function closeFaceAvatarSockets(owner) {
    for (const [socket, connection] of faceAvatarSockets) {
        if (connection.owner === owner) socket.close(1008, 'Lien d’avatar révoqué');
    }
}

function handleFaceAvatarMessage(socket, connection, request) {
    if (request.type === 'PING') {
        socket.send(JSON.stringify({ type: 'PONG' }));
        return;
    }
    if (connection.role !== 'control' || request.type !== 'FACE_AVATAR_TRACKING') {
        socket.close(1008, 'Action non autorisée');
        return;
    }
    const state = faceAvatarRelay.normalizeFaceAvatarTracking(request);
    if (!state) {
        socket.send(JSON.stringify({
            type: 'FACE_AVATAR_ERROR',
            message: 'Données de suivi facial invalides.'
        }));
        socket.close(1008, 'Données faciales invalides');
        return;
    }
    const now = Date.now();
    if (now - (faceAvatarLastTrackingAt.get(socket) || 0) < 25) return;
    faceAvatarLastTrackingAt.set(socket, now);
    faceAvatarTrackingStates.set(connection.token, state);
    sendFaceAvatarOverlayState(connection.token, state);
}

function handleVoiceMaskMessage(socket, connection, request) {
    if (request.type === 'PING') {
        socket.send(JSON.stringify({ type: 'PONG' }));
        return;
    }
    if (connection.role !== 'control') {
        socket.close(1008, 'Action non autorisée');
        return;
    }
    if (request.type === 'VOICE_MASK_CONFIG') {
        if (typeof request.maskId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(request.maskId)) {
            socket.send(JSON.stringify({
                type: 'VOICE_MASK_ERROR',
                message: 'Identifiant de masque invalide.'
            }));
            socket.close(1008, 'Configuration invalide');
            return;
        }
        const state = voiceMaskStates.get(connection.owner) || createDefaultVoiceMaskState();
        state.maskId = request.maskId;
        voiceMaskStates.set(connection.owner, state);
        sendVoiceMaskOverlayMessage(connection.owner, {
            type: 'VOICE_MASK_STATE',
            maskId: state.maskId,
            level: state.level,
            mouthOpen: state.mouthOpen || 0,
            face: state.face,
            pose: state.pose
        });
        return;
    }
    if (request.type === 'VOICE_MASK_LEVEL') {
        if (typeof request.level !== 'number' || !Number.isFinite(request.level)) {
            socket.send(JSON.stringify({
                type: 'VOICE_MASK_ERROR',
                message: 'Niveau audio invalide.'
            }));
            socket.close(1008, 'Niveau invalide');
            return;
        }
        const now = Date.now();
        const lastSentAt = voiceMaskLastLevelAt.get(socket) || 0;
        if (now - lastSentAt < 25) return;
        voiceMaskLastLevelAt.set(socket, now);
        const level = Math.min(1, Math.max(0, request.level));
        const state = voiceMaskStates.get(connection.owner) || createDefaultVoiceMaskState();
        state.level = level;
        voiceMaskStates.set(connection.owner, state);
        sendVoiceMaskOverlayMessage(connection.owner, { type: 'VOICE_MASK_LEVEL', level });
        return;
    }
    if (request.type === 'VOICE_MASK_JAW') {
        if (typeof request.mouthOpen !== 'number' || !Number.isFinite(request.mouthOpen)) {
            socket.send(JSON.stringify({
                type: 'VOICE_MASK_ERROR',
                message: 'Ouverture de mâchoire invalide.'
            }));
            socket.close(1008, 'Ouverture invalide');
            return;
        }
        const now = Date.now();
        const lastSentAt = voiceMaskLastJawAt.get(socket) || 0;
        const state = voiceMaskStates.get(connection.owner) || createDefaultVoiceMaskState();
        const mouthOpen = Math.min(1, Math.max(0, request.mouthOpen));
        const closingJaw = mouthOpen === 0 && state.mouthOpen > 0;
        if (!closingJaw && now - lastSentAt < 30) return;
        voiceMaskLastJawAt.set(socket, now);
        state.mouthOpen = mouthOpen;
        voiceMaskStates.set(connection.owner, state);
        sendVoiceMaskOverlayMessage(connection.owner, { type: 'VOICE_MASK_JAW', mouthOpen });
        return;
    }
    if (request.type === 'VOICE_MASK_FACE') {
        const face = request.face;
        const keys = ['yaw', 'pitch', 'roll', 'x', 'y', 'scale', 'blinkLeft', 'blinkRight'];
        const gazeKeys = ['gazeX', 'gazeY'];
        if (!face || typeof face.active !== 'boolean' ||
            keys.some(key => typeof face[key] !== 'number' || !Number.isFinite(face[key])) ||
            gazeKeys.some(key => face[key] !== undefined &&
                (typeof face[key] !== 'number' || !Number.isFinite(face[key])))) {
            socket.send(JSON.stringify({
                type: 'VOICE_MASK_ERROR',
                message: 'Données de suivi facial invalides.'
            }));
            socket.close(1008, 'Données faciales invalides');
            return;
        }
        const now = Date.now();
        const lastSentAt = voiceMaskLastFaceAt.get(socket) || 0;
        if (now - lastSentAt < 25) return;
        voiceMaskLastFaceAt.set(socket, now);
        const faceState = {
            yaw: Math.min(1.65, Math.max(-1.65, face.yaw)),
            pitch: Math.min(1.2, Math.max(-1.2, face.pitch)),
            roll: Math.min(0.7, Math.max(-0.7, face.roll)),
            x: Math.min(0.9, Math.max(-0.9, face.x)),
            y: Math.min(0.75, Math.max(-0.75, face.y)),
            scale: Math.min(1.35, Math.max(0.72, face.scale)),
            blinkLeft: Math.min(1, Math.max(0, face.blinkLeft)),
            blinkRight: Math.min(1, Math.max(0, face.blinkRight)),
            gazeX: Math.min(1, Math.max(-1, face.gazeX ?? 0)),
            gazeY: Math.min(1, Math.max(-1, face.gazeY ?? 0)),
            active: face.active
        };
        const state = voiceMaskStates.get(connection.owner) || createDefaultVoiceMaskState();
        state.face = faceState;
        voiceMaskStates.set(connection.owner, state);
        sendVoiceMaskOverlayMessage(connection.owner, { type: 'VOICE_MASK_FACE', face: faceState });
        return;
    }
    if (request.type === 'VOICE_MASK_POSE') {
        const pose = request.pose;
        const sourceJoints = pose?.joints;
        const isInvalidPoint = name => {
            const point = sourceJoints?.[name];
            return !point || ['x', 'y', 'z', 'visibility'].some(key =>
                typeof point[key] !== 'number' || !Number.isFinite(point[key])
            );
        };
        if (!pose || typeof pose.active !== 'boolean' || voiceMaskPoseJointNames.some(isInvalidPoint)) {
            socket.send(JSON.stringify({
                type: 'VOICE_MASK_ERROR',
                message: 'Données de suivi du haut du corps invalides.'
            }));
            socket.close(1008, 'Données de pose invalides');
            return;
        }
        const now = Date.now();
        const lastSentAt = voiceMaskLastPoseAt.get(socket) || 0;
        if (now - lastSentAt < 30) return;
        voiceMaskLastPoseAt.set(socket, now);
        const joints = Object.fromEntries(voiceMaskPoseJointNames.map(name => {
            const point = sourceJoints[name];
            return [name, {
                x: Math.min(1, Math.max(0, point.x)),
                y: Math.min(1, Math.max(0, point.y)),
                z: Math.min(2, Math.max(-2, point.z)),
                visibility: Math.min(1, Math.max(0, point.visibility))
            }];
        }));
        const poseState = { active: pose.active, joints };
        const state = voiceMaskStates.get(connection.owner) || createDefaultVoiceMaskState();
        state.pose = poseState;
        voiceMaskStates.set(connection.owner, state);
        sendVoiceMaskOverlayMessage(connection.owner, { type: 'VOICE_MASK_POSE', pose: poseState });
        return;
    }
    socket.close(1008, 'Action non autorisée');
}

function closeLiveTtsSockets(username) {
    for (const socket of liveTtsSockets) {
        if (username && liveTtsClientUsernames.get(socket)?.toLocaleLowerCase() !== username.toLocaleLowerCase()) continue;
        socket.terminate();
    }
}

function closeAccountLiveTtsSockets(username) {
    const normalizedUsername = username.toLowerCase();
    for (const socket of liveTtsSockets) {
        if (liveTtsClientOwners.get(socket)?.toLowerCase() === normalizedUsername) socket.terminate();
    }
}

function closeTtsControlSockets(username) {
    const normalizedUsername = username.toLowerCase();
    for (const [socket, connectedUsername] of authenticatedTtsClientUsernames) {
        if (connectedUsername.toLowerCase() === normalizedUsername) socket.terminate();
    }
}

function closeAuthenticatedSockets(username) {
    const normalizedUsername = username.toLowerCase();
    for (const [socket, connectedUsername] of authenticatedClientUsernames) {
        if (connectedUsername.toLowerCase() === normalizedUsername) socket.terminate();
    }
}

function closeTreasureOverlaySockets(username) {
    const normalizedUsername = username.toLowerCase();
    for (const [socket, owner] of treasureOverlaySocketOwners) {
        if (owner.toLowerCase() === normalizedUsername) socket.terminate();
    }
}

function closeCreatorMediaOverlaySockets(username) {
    const normalizedUsername = username.toLowerCase();
    for (const [socket, owner] of overlaySockets) {
        if (owner.toLowerCase() === normalizedUsername) socket.terminate();
    }
    for (const [socket, connection] of voiceMaskSockets) {
        if (connection.owner.toLowerCase() === normalizedUsername) socket.terminate();
    }
}

function closeCreatorOverlaySockets(username) {
    const normalizedUsername = username.toLowerCase();
    closeCreatorMediaOverlaySockets(normalizedUsername);
    closeTreasureOverlaySockets(normalizedUsername);
    for (const [socket, connection] of faceAvatarSockets) {
        if (connection.owner.toLowerCase() === normalizedUsername) socket.terminate();
    }
}

function closeCreatorTikTokOverlaySockets(username) {
    const normalizedUsername = username.toLowerCase();
    closeAccountLiveTtsSockets(normalizedUsername);
    closeCreatorOverlaySockets(normalizedUsername);
}

function sendTreasureLiveState(session, socket) {
    if (!session || socket.readyState !== WebSocket.OPEN) return;
    const treasureSource = treasureOverlaySocketTikTokUsernames.get(socket);
    if (treasureSource && treasureSource !== session.username.toLocaleLowerCase()) return;
    socket.send(JSON.stringify({
        type: 'LIVE_STATE',
        sourceTikTokUsername: session.username,
        isLive: session.isLive === true,
        roomId: session.roomId || '',
        viewerCount: Number.isSafeInteger(session.viewerCount) ? session.viewerCount : null,
        lastEndedRoomId: session.lastEndedRoomId || ''
    }));
}

server.on('upgrade', (req, socket, head) => {
    const requestUrl = new URL(req.url, 'http://localhost');
    if (requestUrl.pathname === '/deepface-live-connector') {
        wss.handleUpgrade(req, socket, head, webSocket => deepFaceLiveRelay.attach(webSocket));
        return;
    }
    const isFreeGameRelay = requestUrl.pathname === '/free-game-live-relay';
    const freeGameRelayGameId = isFreeGameRelay ? requestUrl.searchParams.get('gameId') || '' : '';
    const freeGameRelayIdentity = isFreeGameRelay ? tiktokFreeGames.getIdentity(req) : null;
    const freeGameRelayStatus = freeGameRelayIdentity
        ? tiktokFreeGames.getPlayerStatus(req, store, getApplicationDate())
        : null;
    const freeGameRelayCreatorAccess = Boolean(
        isFreeGameRelay &&
        access.isAuthenticated(req) &&
        access.canAccessGames(req) &&
        access.canAccessGames(req, freeGameRelayGameId)
    );
    const freeGameRelayPlayerAccess = Boolean(
        freeGameRelayIdentity &&
        freeGameRelayStatus?.allowed &&
        !freeGameRelayStatus.banned &&
        freeGameRelayGameId
    );
    const canUseFreeGameRelay = Boolean(
        isFreeGameRelay &&
        tiktokFreeGames.FREE_GAME_IDS.includes(freeGameRelayGameId) &&
        (freeGameRelayCreatorAccess || freeGameRelayPlayerAccess)
    );
    if (isFreeGameRelay && !canUseFreeGameRelay) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
    }
    const publicPachinkoAdmission = requestUrl.pathname === PUBLIC_PACHINKO_RELAY_PATH
        ? publicPachinkoRelayGate.acquire(req, requestUrl)
        : null;
    if (publicPachinkoAdmission && !publicPachinkoAdmission.allowed) {
        const statusText = publicPachinkoAdmission.status === 429
            ? 'Too Many Requests'
            : 'Forbidden';
        socket.write(`HTTP/1.1 ${publicPachinkoAdmission.status} ${statusText}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
    }
    if (publicPachinkoAdmission) socket.once('close', publicPachinkoAdmission.release);
    const isLiveTtsRequest = requestUrl.pathname === '/live-tts-relay';
    const ttsSource = isLiveTtsRequest ? getLiveTtsSource(requestUrl.searchParams.get('token')) : null;
    const isTreasureOverlayRequest = requestUrl.pathname === '/arcade-treasure-overlay-relay';
    const treasureOverlayOwner = isTreasureOverlayRequest
        ? store.getCreatorTreasureOverlayOwner(requestUrl.searchParams.get('token') || '')
        : '';
    const isVoiceMaskRequest = requestUrl.pathname === '/voice-mask-relay';
    const voiceMaskRole = requestUrl.searchParams.get('role');
    const voiceMaskOverlay = isVoiceMaskRequest
        ? handleMedia.findOverlay(requestUrl.searchParams.get('token'))
        : null;
    const voiceMaskOwner = voiceMaskOverlay?.owner?.toLowerCase() || null;
    const canUseVoiceMask = Boolean(
        voiceMaskOwner &&
        canUseCreatorOverlay(voiceMaskOwner) &&
        (voiceMaskRole === 'control' || voiceMaskRole === 'overlay')
    );
    const isFaceAvatarRequest = requestUrl.pathname === '/face-avatar-relay';
    const faceAvatarRole = requestUrl.searchParams.get('role');
    const faceAvatarToken = requestUrl.searchParams.get('token') || '';
    const faceAvatarOwner = isFaceAvatarRequest
        ? store.getCreatorAvatarOverlayOwner(faceAvatarToken).toLowerCase()
        : '';
    const faceAvatarSettings = faceAvatarOwner
        ? store.getCreatorAvatarOverlaySettings(faceAvatarOwner)
        : null;
    const canUseFaceAvatar = Boolean(
        faceAvatarOwner &&
        canUseCreatorOverlay(faceAvatarOwner) &&
        faceAvatarSettings?.enabled === true &&
        faceAvatarSettings.token === faceAvatarToken &&
        faceAvatarSettings.modelId &&
        faceAvatarSettings.modelFormat &&
        fs.existsSync(getFaceAvatarOverlayModelPath(
            faceAvatarOwner,
            faceAvatarSettings.modelId,
            faceAvatarSettings.modelFormat
        )) &&
        (faceAvatarRole === 'control' || faceAvatarRole === 'overlay')
    );
    const treasureSettings = treasureOverlayOwner
        ? store.getCreatorSettings(treasureOverlayOwner)
        : null;
    const canUseTreasureOverlay = Boolean(treasureSettings &&
        hasTreasureOverlayAccess(treasureOverlayOwner) &&
        treasureSettings.arcadeTreasureChestEnabled === true &&
        getTreasureOverlayTikTokUsername(treasureOverlayOwner));
    const isTtsControlRequest = requestUrl.pathname === '/live-tts-control';
    const overlay = requestUrl.pathname === '/media-overlay-relay'
        ? handleMedia.findOverlay(requestUrl.searchParams.get('token'))
        : null;
    const overlayOwner = overlay?.owner || null;
    const isMediaAlertOverlay = ['alerts', 'fireworks'].includes(requestUrl.searchParams.get('mode'));
    const overlayUsername = overlay?.username || '';
    const authenticated = access.isAuthenticated(req);
    const accountUsername = authenticated ? access.usernameForRequest(req) : '';
    const canControlTts = isTtsControlRequest &&
        authenticated &&
        canUseCreatorTts(accountUsername) &&
        Boolean(store.getAccountLiveTts(accountUsername));
    if (isVoiceMaskRequest && !canUseVoiceMask) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
    }
    if (isFaceAvatarRequest && !canUseFaceAvatar) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
    }
    if ((isTtsControlRequest && !canControlTts) ||
        (isTreasureOverlayRequest && !canUseTreasureOverlay) ||
        ((!authenticated || !access.canAccessGames(req)) &&
            !canControlTts && !ttsSource && !overlayOwner && !canUseTreasureOverlay &&
            !canUseVoiceMask && !canUseFaceAvatar && !publicPachinkoAdmission && !canUseFreeGameRelay)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
    }
    wss.handleUpgrade(req, socket, head, webSocket => {
        if (publicPachinkoAdmission) {
            publicPachinkoSockets.add(webSocket);
            publicPachinkoAdmissions.set(webSocket, publicPachinkoAdmission);
            webSocket.once('close', publicPachinkoAdmission.release);
        }
        if (canUseFreeGameRelay) {
            freeGameRelaySockets.add(webSocket);
            freeGameRelayGameIds.set(webSocket, freeGameRelayGameId);
            if (freeGameRelayPlayerAccess) {
                freeGameRelayUsernames.set(webSocket, freeGameRelayStatus.username.toLocaleLowerCase());
            }
        }
        if (canUseVoiceMask) {
            const connection = {
                owner: voiceMaskOwner,
                role: voiceMaskRole,
                token: requestUrl.searchParams.get('token')
            };
            voiceMaskSockets.set(webSocket, connection);
            getVoiceMaskSocketSet(
                voiceMaskRole === 'overlay'
                    ? voiceMaskOverlaySocketsByOwner
                    : voiceMaskControlSocketsByOwner,
                voiceMaskOwner
            ).add(webSocket);
        }
        if (canUseFaceAvatar) {
            const connection = {
                owner: faceAvatarOwner,
                role: faceAvatarRole,
                token: faceAvatarToken
            };
            faceAvatarSockets.set(webSocket, connection);
            getFaceAvatarSocketSet(
                faceAvatarRole === 'overlay'
                    ? faceAvatarOverlaySocketsByToken
                    : faceAvatarControlSocketsByToken,
                faceAvatarToken
            ).add(webSocket);
        }
        if (ttsSource) {
            liveTtsClientUsernames.set(webSocket, ttsSource.username);
            if (ttsSource.accountUsername) liveTtsClientOwners.set(webSocket, ttsSource.accountUsername);
            liveTtsSockets.add(webSocket);
        } else if (overlayOwner) {
            overlaySockets.set(webSocket, overlayOwner);
            if (isMediaAlertOverlay) mediaAlertOverlaySockets.add(webSocket);
            if (overlayUsername) {
                liveTtsClientUsernames.set(webSocket, overlayUsername);
                liveTtsSockets.add(webSocket);
            }
        } else if (isTreasureOverlayRequest) {
            treasureOverlaySocketOwners.set(webSocket, treasureOverlayOwner);
            treasureOverlaySocketTikTokUsernames.set(
                webSocket,
                getTreasureOverlayTikTokUsername(treasureOverlayOwner).toLocaleLowerCase()
            );
        }
        wss.emit('connection', webSocket, req);
    });
});

setInterval(() => {
    deepFaceLiveRelay.pruneInactive();
    for (const [socket, owner] of overlaySockets) {
        if (!canUseCreatorOverlay(owner)) socket.terminate();
    }
    for (const [socket, connection] of voiceMaskSockets) {
        const activeOverlay = handleMedia.findOverlay(connection.token);
        if (!canUseCreatorOverlay(connection.owner) ||
            activeOverlay?.owner?.toLowerCase() !== connection.owner) socket.terminate();
    }
    for (const [socket, owner] of treasureOverlaySocketOwners) {
        const settings = store.getCreatorSettings(owner);
        if (settings.arcadeTreasureChestEnabled !== true ||
            !getTreasureOverlayTikTokUsername(owner) ||
            !hasTreasureOverlayAccess(owner)) socket.terminate();
    }
}, 30_000).unref();

const sessions = new Map();
const clientSessions = new Map();
const balloonShotRates = new WeakMap();
const MAX_BALLOON_GAME_PLAYERS = 30;
function getPublicPachinkoSessionCount() {
    let count = 0;
    for (const session of sessions.values()) {
        if ([...session.clients].some(client => publicPachinkoSockets.has(client))) count++;
    }
    return count;
}
const centralTikTokSessionKey = /^[a-zA-Z0-9._]{1,32}$/.test(liveAlertTikTokUsername)
    ? liveAlertTikTokUsername.toLocaleLowerCase()
    : '';
let centralTikTokDisconnect = null;
let centralTikTokStatusMessage = `Connexion TikTok en cours · @${liveAlertTikTokUsername}`;
let centralTikTokRoomId = null;
let centralTikTokAvatarUrl = null;
let centralTikTokConnected = false;

function getMessageProfile(messageData) {
    if (messageData.type === 'gift') return messageData.gift || {};
    if (messageData.type === 'comment') return messageData.commentData || {};
    if (messageData.type === 'like') return messageData.likeData || {};
    if (messageData.type === 'viewer') return messageData.viewer || {};
    return null;
}

function updateSessionWalletProfile(session, messageData) {
    const profileData = getMessageProfile(messageData);
    if (!profileData) return null;
    const userId = String(profileData.userId || '');
    const username = String(profileData.username || '').trim().replace(/^@/, '').slice(0, 32);
    const uniqueId = String(profileData.uniqueId || username).trim().replace(/^@/, '').slice(0, 32);
    if ((userId && !/^[a-zA-Z0-9._:-]{1,128}$/.test(userId)) ||
        !/^[a-zA-Z0-9._]{1,32}$/.test(uniqueId)) return null;

    const identityKey = userId ? `id:${userId}` : `handle:${uniqueId.toLowerCase()}`;
    const playerId = userId ? `id:${userId}` : `handle:${uniqueId.toLowerCase()}`;
    const cached = session.walletProfiles.get(playerId);
    let avatarKey = cached?.avatarKey || '';
    let avatarType = cached?.avatarType || '';
    let avatarSavedAt = cached?.avatarSavedAt || 0;
    const avatarDataUri = typeof profileData.avatarDataUri === 'string'
        ? profileData.avatarDataUri
        : '';
    if (avatarDataUri && Date.now() - avatarSavedAt >= 24 * 60 * 60 * 1000) {
        const match = avatarDataUri.match(/^data:(image\/(?:jpeg|png|webp));base64,([a-zA-Z0-9+/]+=*)$/);
        if (match && match[2].length <= 700000) {
            const image = Buffer.from(match[2], 'base64');
            if (image.length <= 512 * 1024) {
                const saved = store.saveTikTokAvatar(identityKey, image, match[1]);
                uploadAvatarToCloudinary(saved.avatarKey, image, match[1])
                    .catch(error => console.warn('Envoi avatar vers Cloudinary impossible :', error.message));
                avatarKey = saved.avatarKey;
                avatarType = saved.avatarType;
                avatarSavedAt = Date.now();
            }
        }
    }
    const changed = !cached || cached.username !== username ||
        cached.nickname !== String(profileData.nickname || '').slice(0, 80) ||
        cached.uniqueId !== uniqueId ||
        cached.avatarKey !== avatarKey;
    let player = cached?.player || null;
    if (changed) {
        player = store.upsertTikTokPlayer({
            userId,
            uniqueId,
            username,
            nickname: String(profileData.nickname || '').slice(0, 80),
            avatarKey,
            avatarType
        });
    }
    player ||= store.resolveTikTokPlayer(playerId);
    if (!player) return null;
    session.walletProfiles.set(player.id, {
        player,
        username,
        nickname: player.nickname,
        uniqueId,
        avatarKey: player.avatarKey,
        avatarType: player.avatarType,
        avatarSavedAt
    });
    session.seenPlayerIds.add(player.id);
    messageData.walletPlayer = getPublicTikTokProfile(player);
    if (messageData.type === 'viewer' && messageData.viewer) {
        messageData.viewer.avatarUrl = messageData.walletPlayer.avatarUrl;
    }
    if (messageData.type === 'like' && messageData.likeData) {
        messageData.likeData.avatarUrl = messageData.walletPlayer.avatarUrl;
        delete messageData.likeData.avatarDataUri;
    }
    if (messageData.type === 'gift' && messageData.gift) {
        messageData.gift.avatarUrl = messageData.walletPlayer.avatarUrl;
    }
    if (messageData.type === 'comment' && messageData.commentData) {
        messageData.commentData.avatarUrl = messageData.walletPlayer.avatarUrl;
    }
    return player;
}

function broadcastSessionMessage(session, messageData) {
    const encoded = JSON.stringify(messageData);
    for (const client of session.clients) {
        if (client.readyState === WebSocket.OPEN && !publicPachinkoSockets.has(client)) {
            client.send(encoded);
        }
    }
}

function getSessionWalletOwners(session) {
    const owners = new Set();
    for (const client of session.clients) {
        if (client.readyState !== WebSocket.OPEN ||
            overlaySockets.has(client) ||
            treasureOverlaySocketOwners.has(client)) continue;
        const owner = authenticatedClientUsernames.get(client);
        if (typeof owner === 'string' && owner.trim()) owners.add(owner.trim().toLowerCase());
    }
    return [...owners];
}

function sendWalletMessage(session, owner, messageData) {
    const ownerKey = owner.toLowerCase();
    const encoded = JSON.stringify(messageData);
    for (const client of session.clients) {
        if (client.readyState === WebSocket.OPEN &&
            !overlaySockets.has(client) &&
            !treasureOverlaySocketOwners.has(client) &&
            authenticatedClientUsernames.get(client)?.toLowerCase() === ownerKey) {
            client.send(encoded);
        }
    }
}

const MIN_RUN_STARS = 1;
const MAX_RUN_STARS = 44_000;

function processTikTokWalletCommand(session, messageData, player) {
    if (messageData.type !== 'comment' || !player) return;
    player = store.resolveTikTokPlayer(player.id) || player;
    const walletOwners = getSessionWalletOwners(session);
    const commentData = messageData.commentData || {};
    const comment = String(commentData.comment || '').trim();
    if (/^!?\s*(?:étoile|etoile|star)s?$/iu.test(comment) || comment === '*') {
        for (const walletOwner of walletOwners) {
            sendWalletMessage(session, walletOwner, {
                type: 'WALLET_BALANCE',
                source: 'chat',
                player: getPublicTikTokPlayer(player, walletOwner),
                messageId: commentData.messageId || ''
            });
        }
    }
    const runMatch = /^!?\s*run(?:\s+((?:\d{1,3}(?:[ .,\u00a0\u202f]\d{3})+)|\d+))?$/iu.exec(comment);
    if (!runMatch) return;
    const requested = runMatch[1] ? Number(runMatch[1].replace(/[ .,\u00a0\u202f]/g, '')) : 0;
    const sourceId = commentData.messageId || crypto.randomUUID();
    const transactionId = crypto.createHash('sha256')
        .update(`${session.username.toLowerCase()}:${sourceId}`)
        .digest('hex');
    for (const walletOwner of walletOwners) {
        if (!Number.isSafeInteger(requested)) {
            sendWalletMessage(session, walletOwner, {
                type: 'WALLET_RUN_REJECTED',
                player: getPublicTikTokPlayer(player, walletOwner),
                message: `@${player.username}, le nombre d’étoiles demandé est invalide.`
            });
            continue;
        }
        const balance = store.getWalletBalance(player, walletOwner);
        const requestedAmount = requested > 0 ? Math.max(requested, MIN_RUN_STARS) : balance;
        const amount = Math.min(requestedAmount, MAX_RUN_STARS, balance);
        if (amount < MIN_RUN_STARS) {
            sendWalletMessage(session, walletOwner, {
                type: 'WALLET_RUN_REJECTED',
                player: getPublicTikTokPlayer(player, walletOwner),
                message: `@${player.username}, il faut au moins ${MIN_RUN_STARS} étoiles pour un RUN : aucune étoile n’a été débitée.`
            });
            continue;
        }
        const result = store.applyTikTokStarTransaction({
            transactionId,
            playerId: player.id,
            delta: -amount,
            gameId: 'all-games',
            reason: 'run',
            owner: walletOwner
        });
        if (!result.applied) continue;
        const updatedPlayer = store.resolveTikTokPlayer(player.id);
        sendWalletMessage(session, walletOwner, {
            type: 'WALLET_RUN',
            player: getPublicTikTokPlayer(updatedPlayer, walletOwner),
            spent: amount,
            messageId: sourceId
        });
    }
}

function sendBalloonGameRole(session, socket) {
    socket.send(JSON.stringify({
        type: 'BALLOON_GAME_ROLE',
        owner: session.balloonOwner === socket,
        players: session.balloonClients.size,
        maxPlayers: MAX_BALLOON_GAME_PLAYERS,
        state: session.balloonLastState
    }));
}

function removeBalloonGameClient(session, socket) {
    if (!session.balloonClients.delete(socket)) return;
    if (session.balloonOwner === socket) {
        session.balloonOwner = session.balloonClients.values().next().value || null;
        if (session.balloonOwner) sendBalloonGameRole(session, session.balloonOwner);
    }
    const status = JSON.stringify({
        type: 'BALLOON_GAME_PLAYERS',
        players: session.balloonClients.size,
        maxPlayers: MAX_BALLOON_GAME_PLAYERS
    });
    for (const client of session.balloonClients) {
        if (client.readyState === WebSocket.OPEN) client.send(status);
    }
}

function detachClient(socket) {
    const sessionKey = clientSessions.get(socket);
    if (!sessionKey) return;
    clientSessions.delete(socket);
    const session = sessions.get(sessionKey);
    if (!session) return;
    removeBalloonGameClient(session, socket);
    session.clients.delete(socket);
    session.walletCommandsEnabled = [...session.clients].some(client =>
        !treasureOverlaySocketOwners.has(client) &&
        !publicPachinkoSockets.has(client) &&
        !freeGameRelaySockets.has(client));
    if (!session.clients.size && sessionKey !== centralTikTokSessionKey) {
        sessions.delete(sessionKey);
        void session.disconnect();
    }
}

function disconnectLiveSession(sessionKey) {
    if (sessionKey === centralTikTokSessionKey) return false;
    const session = sessions.get(sessionKey);
    if (!session) return false;
    sessions.delete(sessionKey);
    for (const client of session.clients) {
        clientSessions.delete(client);
        client.terminate();
    }
    session.clients.clear();
    void session.disconnect();
    return true;
}

function startTikTokSession(session) {
    if (centralTikTokSessionKey && session.username.toLocaleLowerCase() === centralTikTokSessionKey) {
        session.statusMessage = centralTikTokStatusMessage;
        session.roomId = centralTikTokRoomId;
        session.avatarUrl = centralTikTokAvatarUrl;
        session.isLive = centralTikTokConnected;
        session.disconnect = async () => {};
        return;
    }
    session.statusMessage = '';
    session.roomId = null;
    session.isLive = false;
    session.disconnect = createTikTokSession(messageData => {
        deliverTikTokMessage(session, messageData);
    }, session.username, ({ connected, roomId, avatarUrl }) => {
        session.isLive = connected;
        session.roomId = roomId;
        session.avatarUrl = connected ? avatarUrl : null;
        if (!connected) session.viewerCount = null;
        deliverTikTokMessage(session, {
            type: 'LIVE_STATE',
            isLive: connected,
            roomId: roomId || '',
            viewerCount: Number.isSafeInteger(session.viewerCount) ? session.viewerCount : null,
            lastEndedRoomId: session.lastEndedRoomId || ''
        });
    }, { diagnostics: true });
}

function persistTikTokGiftData(messageData) {
    let write;
    if (messageData.type === 'gift' && messageData.gift) {
        write = dbSync.recordTikTokGift(messageData.gift);
    } else if (messageData.type === 'AVAILABLE_GIFTS' && Array.isArray(messageData.gifts)) {
        write = dbSync.upsertTikTokGiftCatalog(messageData.gifts);
    }
    if (write) {
        void write.then(result => {
            if (result.status === 'invalid') {
                console.warn('Cadeau TikTok ignoré dans le catalogue : identifiant ou nom invalide.');
            }
        }).catch(error => {
            console.error('Impossible d’enregistrer le catalogue des cadeaux TikTok :', error.message);
        });
    }
}

function deliverTikTokMessage(session, messageData) {
    persistTikTokGiftData(messageData);
    if (messageData.type === 'STATUS') session.statusMessage = messageData.message;
    if (messageData.type === 'AVAILABLE_GIFTS') session.availableGifts = messageData.gifts;
    if (messageData.type === 'viewerCount' &&
        Number.isSafeInteger(messageData.viewerCount) &&
        messageData.viewerCount >= 0) {
        session.viewerCount = messageData.viewerCount;
    }
    if (messageData.type === 'LIVE_END') {
        session.lastEndedRoomId = session.roomId || session.lastEndedRoomId || '';
        session.isLive = false;
        session.roomId = null;
        session.avatarUrl = null;
        session.viewerCount = null;
    }
    if (session.walletCommandsEnabled) {
        let player = null;
        try {
            player = updateSessionWalletProfile(session, messageData);
        } catch (error) {
            console.warn('Impossible d’enregistrer le profil TikTok pour le portefeuille :', error.message);
        }
        try {
            processTikTokWalletCommand(session, messageData, player);
        } catch (error) {
            console.error('Impossible de traiter une commande du portefeuille TikTok :', error);
        }
    }
    const clientMessage = ['STATUS', 'gift'].includes(messageData.type)
        ? { ...messageData, liveSessionId: String(session.roomId || '') }
        : messageData;
    const sourceMessage = ['gift', 'comment', 'LIVE_END', 'LIVE_STATE'].includes(clientMessage.type)
        ? { ...clientMessage, sourceTikTokUsername: session.username }
        : clientMessage;
    const encoded = JSON.stringify(sourceMessage);
    const overlayEncoded = sourceMessage.type === 'gift'
        ? JSON.stringify({
            ...sourceMessage,
            matchLive: session.isLive && sourceMessage.gift?.liveMatchActive === true
        })
        : encoded;
    const gameEncoded = ['comment', 'level-up'].includes(sourceMessage.type) &&
        Array.from(session.clients).some(client =>
            client.readyState === WebSocket.OPEN && mediaAlertOverlaySockets.has(client)
        )
        ? JSON.stringify({ ...sourceMessage, suppressInGameMediaAlert: true })
        : encoded;
    let recipients = 0;
    for (const client of session.clients) {
        const treasureSource = treasureOverlaySocketTikTokUsernames.get(client);
        if (treasureSource && treasureSource !== session.username.toLocaleLowerCase()) continue;
        if (session.balloonClients.has(client) &&
            client !== session.balloonOwner &&
            messageData.type !== 'STATUS' &&
            messageData.type !== 'viewer') continue;
        if (client.readyState === WebSocket.OPEN) {
            client.send(overlaySockets.has(client) || treasureOverlaySocketOwners.has(client)
                ? overlayEncoded
                : gameEncoded);
            recipients++;
        }
    }
    if (liveTikTokDiagnostics &&
        ['gift', 'comment', 'like', 'share', 'follow', 'subscribe', 'viewerCount'].includes(messageData.type)) {
        console.info(`[TikTok diagnostic] routage ${JSON.stringify({
            account: session.username,
            type: messageData.type,
            connected: session.isLive,
            roomId: session.roomId,
            clients: session.clients.size,
            recipients,
            timestamp: new Date().toISOString()
        })}`);
    }
}

function updateCentralTikTokRoomState({ connected, roomId, avatarUrl }) {
    centralTikTokConnected = connected;
    centralTikTokRoomId = connected ? roomId : null;
    centralTikTokAvatarUrl = connected ? avatarUrl : null;
    centralTikTokStatusMessage = connected
        ? `Direct TikTok connecté · @${liveAlertTikTokUsername}`
        : `Connexion TikTok interrompue · @${liveAlertTikTokUsername}`;
    const session = sessions.get(centralTikTokSessionKey);
    if (session) {
        session.isLive = connected;
        session.roomId = centralTikTokRoomId;
        session.avatarUrl = centralTikTokAvatarUrl;
        if (!connected) session.viewerCount = null;
        deliverTikTokMessage(session, { type: 'STATUS', message: centralTikTokStatusMessage });
        deliverTikTokMessage(session, {
            type: 'LIVE_STATE',
            isLive: connected,
            roomId: centralTikTokRoomId || '',
            viewerCount: Number.isSafeInteger(session.viewerCount) ? session.viewerCount : null,
            lastEndedRoomId: session.lastEndedRoomId || ''
        });
    }
    if (connected) {
        sendLiveStartAlert({
            username: liveAlertTikTokUsername,
            roomId: String(roomId || '')
        }).then(result => {
            if (!result.duplicate) {
                console.info(
                    `Début de live détecté pour @${liveAlertTikTokUsername}; ` +
                    `${result.sent} notification(s) push envoyée(s).`
                );
            }
        }).catch(error => {
            console.error('Échec de l’alerte de début de live TikTok :', error);
        });
    }
}

function startCentralTikTokListener() {
    if (liveTikTokDiagnostics) {
        console.info(`[TikTok diagnostic] surveillance activée pour @${liveAlertTikTokUsername}`);
    }
    centralTikTokDisconnect = createTikTokSession(messageData => {
        if (messageData.type === 'STATUS') centralTikTokStatusMessage = messageData.message;
        const session = sessions.get(centralTikTokSessionKey);
        if (liveTikTokDiagnostics && messageData.type === 'gift') {
            console.info(`[TikTok diagnostic] routage cadeau ${JSON.stringify({
                giftId: messageData.gift?.giftId ?? null,
                giftName: messageData.gift?.giftName || '',
                connected: centralTikTokConnected,
                roomId: centralTikTokRoomId,
                clients: session?.clients.size || 0,
                timestamp: new Date().toISOString()
            })}`);
        }
        if (session) deliverTikTokMessage(session, messageData);
        else persistTikTokGiftData(messageData);
        if (messageData.type !== 'STATUS') {
            sendTikTokEventAlert(messageData).catch(error => {
                console.error('Échec de l’alerte push TikTok :', error);
            });
        }
    }, liveAlertTikTokUsername, updateCentralTikTokRoomState, { diagnostics: true });
}

const TIKTOK_GIFT_CATALOG_FIRST_SYNC_AT = Date.parse('2026-12-12T21:00:00+01:00');
const TIKTOK_GIFT_CATALOG_SYNC_INTERVAL_MS = 14 * 24 * 60 * 60 * 1000;

async function fetchTikTokGiftCatalogSnapshot() {
    const refreshers = [];
    if (centralTikTokConnected && centralTikTokDisconnect?.refreshAvailableGifts) {
        refreshers.push([liveAlertTikTokUsername, centralTikTokDisconnect.refreshAvailableGifts]);
    }
    for (const session of sessions.values()) {
        if (session.isLive && session.disconnect?.refreshAvailableGifts) {
            refreshers.push([session.username, session.disconnect.refreshAvailableGifts]);
        }
    }
    for (const [username, refresh] of refreshers) {
        try {
            const gifts = await refresh();
            if (Array.isArray(gifts) && gifts.length) return gifts;
        } catch (error) {
            console.warn(`Synchronisation du catalogue impossible via @${username} :`, error.message);
        }
    }
    return null;
}

function startTikTokGiftCatalogScheduler() {
    if (!dbSync.enabled) {
        console.error('Synchronisation du catalogue TikTok désactivée : DATABASE_URL est absent.');
        return;
    }
    let running = false;
    let retryAfter = 0;
    const runIfDue = async () => {
        if (running || Date.now() < retryAfter) return;
        running = true;
        try {
            const result = await dbSync.runTikTokGiftCatalogSyncIfDue({
                firstSyncAt: TIKTOK_GIFT_CATALOG_FIRST_SYNC_AT,
                intervalMs: TIKTOK_GIFT_CATALOG_SYNC_INTERVAL_MS,
                fetchSnapshot: fetchTikTokGiftCatalogSnapshot
            });
            if (result.status === 'synced') {
                retryAfter = 0;
                console.info(`Catalogue TikTok global synchronisé : ${result.total} cadeaux.`);
            } else if (result.status === 'source-unavailable') {
                retryAfter = Date.now() + 5 * 60 * 1000;
                console.warn('Synchronisation TikTok due, mais aucun direct actif ne fournit un catalogue complet; le catalogue existant est conservé.');
            } else if (result.status === 'busy') {
                retryAfter = Date.now() + 60 * 1000;
            }
        } catch (error) {
            retryAfter = Date.now() + 5 * 60 * 1000;
            console.error('Échec de la synchronisation du catalogue TikTok :', error.message);
        } finally {
            running = false;
        }
    };
    const timer = setInterval(() => { void runIfDue(); }, 60 * 1000);
    timer.unref();
    void runIfDue();
}

wss.on('connection', (socket, req) => {
    const isPublicPachinkoSocket = publicPachinkoSockets.has(socket);
    const isFreeGameRelaySocket = freeGameRelaySockets.has(socket);
    if (isPublicPachinkoSocket) {
        const connectTimeout = setTimeout(() => {
            if (!publicPachinkoConnectedSockets.has(socket)) socket.terminate();
        }, 15_000);
        connectTimeout.unref();
        publicPachinkoConnectTimeouts.set(socket, connectTimeout);
    }
    if (isFreeGameRelaySocket) {
        const connectTimeout = setTimeout(() => {
            if (!freeGameRelayConnectedSockets.has(socket)) socket.terminate();
        }, 15_000);
        connectTimeout.unref();
        freeGameRelayConnectTimeouts.set(socket, connectTimeout);
    }
    const liveTtsUsername = liveTtsClientUsernames.get(socket);
    const treasureOverlayOwner = treasureOverlaySocketOwners.get(socket) || '';
    const voiceMaskConnection = voiceMaskSockets.get(socket);
    const faceAvatarConnection = faceAvatarSockets.get(socket);
    const ttsControlAccount = new URL(req.url, 'http://localhost').pathname === '/live-tts-control'
        ? access.usernameForRequest(req)
        : '';
    if (!liveTtsUsername && access.isAuthenticated(req)) {
        authenticatedClientUsernames.set(socket, access.usernameForRequest(req));
    }
    if (ttsControlAccount) authenticatedTtsClientUsernames.set(socket, ttsControlAccount);
    if (voiceMaskConnection?.role === 'overlay') {
        const state = voiceMaskStates.get(voiceMaskConnection.owner) || createDefaultVoiceMaskState();
        socket.send(JSON.stringify({
            type: 'VOICE_MASK_STATE',
            maskId: state.maskId,
            level: state.level,
            mouthOpen: state.mouthOpen || 0,
            face: state.face,
            pose: state.pose
        }));
        sendVoiceMaskControllerStatus(voiceMaskConnection.owner);
    } else if (voiceMaskConnection?.role === 'control') {
        sendVoiceMaskControllerStatus(voiceMaskConnection.owner);
    } else if (faceAvatarConnection?.role === 'overlay') {
        socket.send(JSON.stringify(
            faceAvatarTrackingStates.get(faceAvatarConnection.token) ||
            faceAvatarRelay.createDefaultFaceAvatarTracking()
        ));
        sendFaceAvatarControllerStatus(faceAvatarConnection.token);
    } else if (faceAvatarConnection?.role === 'control') {
        sendFaceAvatarControllerStatus(faceAvatarConnection.token);
    } else if (liveTtsUsername) {
        socket.send(JSON.stringify({ type: 'TTS_CONFIG', username: liveTtsUsername }));
    } else if (treasureOverlayOwner) {
        const settings = store.getCreatorSettings(treasureOverlayOwner);
        socket.send(JSON.stringify({
            type: 'STATUS',
            message: settings.arcadeTreasureTikTokUsername
                ? `Connexion à @${settings.arcadeTreasureTikTokUsername}`
                : 'Pseudo TikTok manquant dans les réglages du coffre.'
        }));
    } else if (overlaySockets.has(socket)) {
        socket.send(JSON.stringify({
            type: 'STATUS',
            message: 'Aucun pseudo TikTok enregistré : renseigne-le dans ton espace Griffon Arcade.'
        }));
    } else if (ttsControlAccount) {
        const source = store.getAccountLiveTts(ttsControlAccount);
        if (!source || !canUseCreatorTts(ttsControlAccount)) {
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: 'Aucun lien TTS actif ou accès révoqué pour ce compte.'
            }));
            socket.terminate();
            return;
        }
        socket.send(JSON.stringify({
            type: 'TTS_CONFIG',
            username: source.username
        }));
    }
    socket.on('message', message => {
        let request;
        try {
            request = JSON.parse(message.toString());
        } catch (error) {
            console.warn('Message reçu du jeu invalide :', error.message);
            if (isPublicPachinkoSocket || isFreeGameRelaySocket || voiceMaskSockets.has(socket)) socket.close(1008, 'Message invalide');
            return;
        }
        if (!request || typeof request !== 'object' || Array.isArray(request)) {
            console.warn('Message reçu du jeu invalide : un objet JSON est requis.');
            if (isPublicPachinkoSocket || isFreeGameRelaySocket || voiceMaskSockets.has(socket)) socket.close(1008, 'Message invalide');
            return;
        }
        if (isPublicPachinkoSocket &&
            (request.action !== 'CONNECT_TIKTOK' ||
                request.gameId !== PUBLIC_PACHINKO_GAME_ID ||
                publicPachinkoConnectedSockets.has(socket))) {
            socket.close(1008, 'Action non autorisée');
            return;
        }
        if (isFreeGameRelaySocket &&
            (request.action !== 'CONNECT_TIKTOK' ||
                request.gameId !== freeGameRelayGameIds.get(socket) ||
                freeGameRelayConnectedSockets.has(socket))) {
            socket.close(1008, 'Action non autorisée');
            return;
        }
        const voiceMaskConnection = voiceMaskSockets.get(socket);
        if (voiceMaskConnection) {
            handleVoiceMaskMessage(socket, voiceMaskConnection, request);
            return;
        }
        const faceAvatarConnection = faceAvatarSockets.get(socket);
        if (faceAvatarConnection) {
            handleFaceAvatarMessage(socket, faceAvatarConnection, request);
            return;
        }
        if (request.action === 'PING' && liveTtsUsername) {
            socket.send(JSON.stringify({ type: 'PONG' }));
            return;
        }
        if (request.action === 'BALLOON_GAME_SYNC') {
            const session = sessions.get(clientSessions.get(socket));
            if (!session || session.balloonOwner !== socket ||
                !request.state || typeof request.state !== 'object' || Array.isArray(request.state)) return;
            const encoded = JSON.stringify({
                type: 'BALLOON_GAME_STATE',
                state: request.state,
                players: session.balloonClients.size,
                maxPlayers: MAX_BALLOON_GAME_PLAYERS
            });
            if (Buffer.byteLength(encoded, 'utf8') > 256 * 1024) {
                socket.send(JSON.stringify({
                    type: 'BALLOON_GAME_ERROR',
                    message: 'La sauvegarde synchronisée dépasse la taille autorisée.'
                }));
                return;
            }
            session.balloonLastState = request.state;
            for (const client of session.balloonClients) {
                if (client !== socket && client.readyState === WebSocket.OPEN) client.send(encoded);
            }
            return;
        }
        if (request.action === 'BALLOON_GAME_SHOOT') {
            const session = sessions.get(clientSessions.get(socket));
            if (!session?.balloonClients.has(socket) || !session.balloonOwner ||
                session.balloonOwner === socket) return;
            const now = Date.now();
            let rate = balloonShotRates.get(socket);
            if (!rate || now - rate.startedAt >= 1000) {
                rate = { startedAt: now, count: 0, notified: false };
                balloonShotRates.set(socket, rate);
            }
            if (rate.count >= 50) {
                if (!rate.notified) {
                    rate.notified = true;
                    socket.send(JSON.stringify({
                        type: 'BALLOON_GAME_ERROR',
                        message: 'Limite de tirs atteinte : réessaie dans un instant.'
                    }));
                }
                return;
            }
            rate.count++;
            if (session.balloonOwner.readyState === WebSocket.OPEN) {
                session.balloonOwner.send(JSON.stringify({
                    type: 'BALLOON_GAME_SHOOT',
                    balloonId: Number.isSafeInteger(request.balloonId) ? request.balloonId : null,
                    username: String(request.username || 'Spectateur').replace(/^@/, '').slice(0, 32)
                }));
            }
            return;
        }
        if (request.action !== 'CONNECT_TIKTOK') return;

        const treasureSettings = treasureOverlayOwner
            ? store.getCreatorSettings(treasureOverlayOwner)
            : null;
        const requestedUsername = treasureOverlayOwner
            ? getTreasureOverlayTikTokUsername(treasureOverlayOwner)
            : String(request.username || '').trim().replace(/^@/, '');
        if (treasureOverlayOwner &&
            (treasureSettings?.arcadeTreasureChestEnabled !== true || !requestedUsername)) {
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: 'Le coffre est désactivé ou son pseudo TikTok est manquant.'
            }));
            socket.terminate();
            return;
        }
        const creatorTtsSource = ttsControlAccount
            ? store.getAccountLiveTts(ttsControlAccount)
            : null;
        if (ttsControlAccount &&
            (!canUseCreatorTts(ttsControlAccount) ||
                !creatorTtsSource ||
                requestedUsername.toLocaleLowerCase() !== creatorTtsSource.username.toLocaleLowerCase())) {
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: 'Cette connexion TTS n’est plus autorisée pour ton compte.'
            }));
            socket.terminate();
            return;
        }
        if (liveTtsUsername &&
            requestedUsername.toLocaleLowerCase() !== liveTtsUsername.toLocaleLowerCase()) {
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: 'Le pseudo demandé ne correspond pas à cette source audio privée.'
            }));
            return;
        }
        const username = liveTtsUsername || requestedUsername;
        if (!/^[a-zA-Z0-9._]{1,32}$/.test(username)) {
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: 'Pseudo TikTok invalide : saisis un pseudo de 1 à 32 caractères.'
            }));
            if (isPublicPachinkoSocket) socket.close(1008, 'Pseudo invalide');
            return;
        }
        const freeGameRelayUsername = freeGameRelayUsernames.get(socket);
        if (freeGameRelayUsername && username.toLocaleLowerCase() !== freeGameRelayUsername) {
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: 'Le pseudo doit correspondre au compte TikTok authentifié pour les jeux gratuits.'
            }));
            socket.close(1008, 'Pseudo non autorisé');
            return;
        }
        if (isPublicPachinkoSocket) {
            publicPachinkoConnectedSockets.add(socket);
            clearTimeout(publicPachinkoConnectTimeouts.get(socket));
        }
        if (isFreeGameRelaySocket) {
            freeGameRelayConnectedSockets.add(socket);
            clearTimeout(freeGameRelayConnectTimeouts.get(socket));
        }

        const sessionKey = username.toLocaleLowerCase();
        const wantsBalloonGame = !isPublicPachinkoSocket &&
            !isFreeGameRelaySocket &&
            request.gameMode === 'balloon';
        const currentSessionKey = clientSessions.get(socket);
        if (isPublicPachinkoSocket &&
            !sessions.has(sessionKey) &&
            getPublicPachinkoSessionCount() >= MAX_PUBLIC_PACHINKO_SESSIONS) {
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: 'Le nombre de lives publics Pachinko est momentanément atteint.'
            }));
            socket.close(1013, 'Lives publics complets');
            return;
        }
        if (currentSessionKey === sessionKey) {
            const currentSession = sessions.get(sessionKey);
            if (!treasureOverlayOwner && !isPublicPachinkoSocket && !isFreeGameRelaySocket) {
                currentSession.walletCommandsEnabled = true;
            }
            if (wantsBalloonGame && !currentSession.balloonClients.has(socket)) {
                if (currentSession.balloonClients.size >= MAX_BALLOON_GAME_PLAYERS) {
                    socket.send(JSON.stringify({
                        type: 'BALLOON_GAME_ERROR',
                        message: 'La partie est complète : 30 joueurs peuvent jouer en même temps.'
                    }));
                    return;
                }
                currentSession.balloonClients.add(socket);
                if (!currentSession.balloonOwner) currentSession.balloonOwner = socket;
                sendBalloonGameRole(currentSession, socket);
            }
            if (currentSession && !currentSession.isLive &&
                /erreur de connexion tiktok|connexion tiktok interrompue/i.test(currentSession.statusMessage)) {
                void currentSession.disconnect();
                startTikTokSession(currentSession);
            }
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: currentSession.statusMessage ||
                    `Connexion TikTok en cours · @${currentSession.username}`
            }));
            if (currentSession.availableGifts) {
                socket.send(JSON.stringify({
                    type: 'AVAILABLE_GIFTS',
                    gifts: currentSession.availableGifts
                }));
            }
            sendTreasureLiveState(currentSession, socket);
            return;
        }
        const currentSession = sessions.get(currentSessionKey);
        const freesCurrentSlot = currentSession?.clients.size === 1;
        if (!sessions.has(sessionKey) && sessions.size >= maxTikTokSessions && !freesCurrentSlot) {
            socket.send(JSON.stringify({
                type: 'STATUS',
                message: 'Le nombre de lives simultanés est momentanément atteint.'
            }));
            if (isPublicPachinkoSocket) socket.close(1013, 'Lives complets');
            return;
        }

        detachClient(socket);
        let session = sessions.get(sessionKey);
        if (!session) {
            session = {
                username,
                clients: new Set(),
                balloonClients: new Set(),
                balloonOwner: null,
                balloonLastState: null,
                seenPlayerIds: new Set(),
                walletProfiles: new Map(),
                walletCommandsEnabled: false,
                disconnect: null,
                statusMessage: '',
                roomId: null,
                avatarUrl: null,
                lastEndedRoomId: '',
                isLive: false,
                availableGifts: null
            };
            sessions.set(sessionKey, session);
            startTikTokSession(session);
        }
        if (!treasureOverlayOwner && !isPublicPachinkoSocket && !isFreeGameRelaySocket) {
            session.walletCommandsEnabled = true;
        }
        if (wantsBalloonGame && !session.balloonClients.has(socket) &&
            session.balloonClients.size >= MAX_BALLOON_GAME_PLAYERS) {
            socket.send(JSON.stringify({
                type: 'BALLOON_GAME_ERROR',
                message: 'La partie est complète : 30 joueurs peuvent jouer en même temps.'
            }));
            return;
        }
        session.clients.add(socket);
        clientSessions.set(socket, sessionKey);
        if (wantsBalloonGame) {
            session.balloonClients.add(socket);
            if (!session.balloonOwner) session.balloonOwner = socket;
            sendBalloonGameRole(session, socket);
            for (const client of session.balloonClients) {
                if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({
                    type: 'BALLOON_GAME_PLAYERS',
                    players: session.balloonClients.size,
                    maxPlayers: MAX_BALLOON_GAME_PLAYERS
                }));
            }
        }
        socket.send(JSON.stringify({
            type: 'STATUS',
            message: session.statusMessage || `Connexion TikTok en cours · @${username}`
        }));
        sendTreasureLiveState(session, socket);
    });
    socket.on('close', () => {
        clearTimeout(publicPachinkoConnectTimeouts.get(socket));
        clearTimeout(freeGameRelayConnectTimeouts.get(socket));
        publicPachinkoAdmissions.get(socket)?.release();
        liveTtsSockets.delete(socket);
        removeVoiceMaskSocket(socket);
        removeFaceAvatarSocket(socket);
        overlaySockets.delete(socket);
        treasureOverlaySocketOwners.delete(socket);
        treasureOverlaySocketTikTokUsernames.delete(socket);
        authenticatedClientUsernames.delete(socket);
        authenticatedTtsClientUsernames.delete(socket);
        detachClient(socket);
    });
    socket.on('error', error => {
        console.warn('Erreur WebSocket client :', error.message);
    });
});

server.requestTimeout = 15 * 60 * 1000;

server.listen(port, '0.0.0.0', () => {
    restoreStarsFromSeed();
    dbSync.startBackups();
    void dbSync.loadTikTokGiftCatalog()
        .then(catalog => {
            if (catalog !== null) console.info(`Catalogue TikTok global chargé : ${catalog.length} cadeaux.`);
        })
        .catch(error => {
            console.error('Impossible de charger le catalogue TikTok global depuis PostgreSQL :', error.message);
        });
    sweepExpiredAccess();
    if (!centralTikTokSessionKey) {
        console.error('Surveillance TikTok centrale désactivée : LIVE_ALERT_TIKTOK_USERNAME est invalide.');
    } else {
        startCentralTikTokListener();
    }
    startTikTokGiftCatalogScheduler();
    setInterval(() => {
        try {
            sweepExpiredAccess();
        } catch (error) {
            console.error('Échec de la suspension des comptes expirés :', error);
        }
    }, 1_000).unref();
    console.log(`Serveur lancé sur le port ${port}`);
    if (!access.hasUsers) {
        console.warn('Accès aux jeux fermé : configure au moins un compte dans GAME_USERS_JSON.');
    }
});

// Au démarrage, si le portefeuille est vide (serveur sans disque, redéployé), on le recharge depuis etoiles-sauvegarde.json.
// Ce fichier n'est servi par aucune route : il reste interne au serveur.
function restoreStarsFromSeed() {
    try {
        const seedFile = path.join(__dirname, 'etoiles-sauvegarde.json');
        if (!fs.existsSync(seedFile)) return;
        if (store.listTikTokPlayers().some(player => player.stars > 0)) return;
        const snapshot = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
        const result = store.importTikTokStarLeaderboard(snapshot);
        console.log(`Portefeuille d'étoiles rechargé depuis etoiles-sauvegarde.json (${snapshot.players.length} joueurs, ${result.updatedPlayers} ajustements).`);
    } catch (error) {
        console.warn('Rechargement du portefeuille d’étoiles impossible :', error.message);
    }
}

function sweepExpiredManualAccounts(now = Date.now()) {
    for (const [username, account] of store.listAccounts()) {
        if (!isManualAccountExpired(account, now)) {
            expiredManualAccountsHandled.delete(username);
            continue;
        }
        if (expiredManualAccountsHandled.has(username)) continue;
        expiredManualAccountsHandled.add(username);
        access.revokeUserSessions(username);
        for (const [clientId, session] of applicationPresence) {
            if (session.username.toLowerCase() === username) applicationPresence.delete(clientId);
        }
        closeAuthenticatedSockets(username);
        closeTtsControlSockets(username);
        closeTreasureOverlaySockets(username);
        closeCreatorTikTokOverlaySockets(username);
        const ttsSource = store.getAccountLiveTts(username);
        if (ttsSource) closeLiveTtsSockets(ttsSource.username);
        console.info(`Accès du compte manuel ${username} suspendu après expiration; ses réglages et liens sont conservés.`);
    }
}

function sweepExpiredSubscriptionAccounts(now = Date.now()) {
    for (const [username, account] of store.listAccounts()) {
        if (!account.subscriptionId || access.hasActiveSubscription(account, now) ||
            account.accessMode === 'MANUAL') {
            expiredSubscriptionAccountsHandled.delete(username);
            continue;
        }
        if (expiredSubscriptionAccountsHandled.has(username)) continue;
        expiredSubscriptionAccountsHandled.add(username);
        access.revokeUserSessions(username);
        for (const [clientId, session] of applicationPresence) {
            if (session.username.toLowerCase() === username) applicationPresence.delete(clientId);
        }
        closeAuthenticatedSockets(username);
        closeCreatorTikTokOverlaySockets(username);
        closeTtsControlSockets(username);
        const source = store.getAccountLiveTts(username);
        if (source) closeLiveTtsSockets(source.username);
    }
}

function sweepExpiredAccess(now = Date.now()) {
    sweepExpiredManualAccounts(now);
    sweepExpiredSubscriptionAccounts(now);
}