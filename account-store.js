const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const dbSync = require('./db-sync');

const renderEnvironment = process.env.RENDER === 'true';
const persistentDataDirectory = '/var/data';
let defaultStoreDirectory = path.join(__dirname, 'data');
if (renderEnvironment) {
    try {
        fs.accessSync(persistentDataDirectory, fs.constants.W_OK);
        defaultStoreDirectory = persistentDataDirectory;
    } catch (error) {
        if (!['EACCES', 'ENOENT', 'ENOTDIR', 'EROFS'].includes(error.code)) throw error;
        defaultStoreDirectory = path.join(os.tmpdir(), 'gryphon-arcade');
        console.warn(`Persistent disk unavailable at ${persistentDataDirectory}; using temporary storage at ${defaultStoreDirectory}. Data may be lost on restart. Attach a Persistent Disk to preserve it.`);
    }
}
const storeFile = process.env.GAME_DATA_FILE || path.join(defaultStoreDirectory, 'gryphon-accounts.json');
const gameFilesDirectory = path.join(path.dirname(storeFile), 'game-files');
let cachedStore = null;
let cachedStoreSignature = null;

function getStoreSignature() {
    try {
        const stats = fs.statSync(storeFile);
        return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

function readStore() {
    let signature;
    try {
        signature = getStoreSignature();
    } catch (error) {
        throw new Error(`Could not read game account store at ${storeFile}.`, { cause: error });
    }
    if (cachedStore && signature === cachedStoreSignature) return cachedStore;
    try {
        const parsed = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Game account store must contain a JSON object.');
        }
        parsed.users ||= {};
        parsed.checkouts ||= {};
        parsed.plans ||= {};
        parsed.games ||= {};
        parsed.hiddenGames ||= {};
        parsed.homepageNotice ??= null;
        parsed.paypalLink ??= null;
        parsed.liveTtsSource ??= null;
        parsed.liveTtsSources ||= {};
        parsed.revokedTtsLinks ||= {};
        parsed.revokedUsers ||= {};
        parsed.removedUsers ||= {};
        parsed.creatorSettings ||= {};
        parsed.dailyUsage ||= {};
        parsed.serviceAccess ||= {};
        parsed.serviceRevocations ||= {};
        parsed.gameAccess ||= {};
        parsed.gameAccessMigrations ||= {};
        parsed.adminDashboardLayouts ||= {};
        parsed.gameFavorites ||= {};
        parsed.tiktokPlayers ||= {};
        parsed.tiktokPlayerAliases ||= {};
        parsed.tiktokStarTransactions ||= {};
        parsed.tiktokFreeGamePlayers ||= {};
        parsed.tiktokFreeGameUsage ||= {};
        parsed.freeGameDefaultLimitMinutes ??= 60;
        parsed.liveAlertPushSubscriptions ||= {};
        parsed.liveAlertRooms ||= {};
        if (typeof parsed.users !== 'object' || Array.isArray(parsed.users) ||
            typeof parsed.checkouts !== 'object' || Array.isArray(parsed.checkouts) ||
            typeof parsed.plans !== 'object' || Array.isArray(parsed.plans) ||
            typeof parsed.games !== 'object' || Array.isArray(parsed.games) ||
            typeof parsed.hiddenGames !== 'object' || Array.isArray(parsed.hiddenGames) ||
            typeof parsed.liveTtsSources !== 'object' || Array.isArray(parsed.liveTtsSources) ||
            typeof parsed.revokedTtsLinks !== 'object' || Array.isArray(parsed.revokedTtsLinks) ||
            typeof parsed.revokedUsers !== 'object' || Array.isArray(parsed.revokedUsers) ||
            typeof parsed.removedUsers !== 'object' || Array.isArray(parsed.removedUsers) ||
            typeof parsed.creatorSettings !== 'object' || Array.isArray(parsed.creatorSettings) ||
            typeof parsed.dailyUsage !== 'object' || Array.isArray(parsed.dailyUsage) ||
            typeof parsed.serviceAccess !== 'object' || Array.isArray(parsed.serviceAccess) ||
            typeof parsed.serviceRevocations !== 'object' || Array.isArray(parsed.serviceRevocations) ||
            Object.entries(parsed.serviceRevocations).some(([username, services]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
                !services || typeof services !== 'object' || Array.isArray(services) ||
                Object.entries(services).some(([service, revoked]) =>
                    !['games', 'tts'].includes(service) || revoked !== true)) ||
            typeof parsed.gameAccess !== 'object' || Array.isArray(parsed.gameAccess) ||
            typeof parsed.gameAccessMigrations !== 'object' || Array.isArray(parsed.gameAccessMigrations) ||
            Object.entries(parsed.gameAccessMigrations).some(([gameId, migrated]) =>
                !/^\/[a-zA-Z0-9._/-]{1,79}$/.test(gameId) || migrated !== true) ||
            typeof parsed.adminDashboardLayouts !== 'object' || Array.isArray(parsed.adminDashboardLayouts) ||
            typeof parsed.gameFavorites !== 'object' || Array.isArray(parsed.gameFavorites) ||
            Object.entries(parsed.gameFavorites).some(([username, gameIds]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
                !Array.isArray(gameIds) || gameIds.length > 500 ||
                gameIds.some(gameId => typeof gameId !== 'string' ||
                    !/^\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(gameId))) ||
            typeof parsed.tiktokPlayers !== 'object' || Array.isArray(parsed.tiktokPlayers) ||
            typeof parsed.tiktokPlayerAliases !== 'object' || Array.isArray(parsed.tiktokPlayerAliases) ||
            typeof parsed.tiktokStarTransactions !== 'object' || Array.isArray(parsed.tiktokStarTransactions) ||
            typeof parsed.tiktokFreeGamePlayers !== 'object' || Array.isArray(parsed.tiktokFreeGamePlayers) ||
            Object.entries(parsed.tiktokFreeGamePlayers).some(([playerId, player]) =>
                !/^[a-f0-9]{64}$/.test(playerId) ||
                !player || typeof player !== 'object' || Array.isArray(player) ||
                player.id !== playerId ||
                typeof player.username !== 'string' || !/^[a-zA-Z0-9._]{1,32}$/.test(player.username) ||
                typeof player.displayName !== 'string' || !player.displayName.trim() || player.displayName.length > 80 ||
                typeof player.banned !== 'boolean' ||
                (player.limitMinutes !== null &&
                    (!Number.isSafeInteger(player.limitMinutes) || player.limitMinutes < 1 || player.limitMinutes > 1440)) ||
                typeof player.updatedAt !== 'string') ||
            typeof parsed.tiktokFreeGameUsage !== 'object' || Array.isArray(parsed.tiktokFreeGameUsage) ||
            Object.entries(parsed.tiktokFreeGameUsage).some(([date, players]) =>
                !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
                !players || typeof players !== 'object' || Array.isArray(players) ||
                Object.entries(players).some(([playerId, usage]) =>
                    !/^[a-f0-9]{64}$/.test(playerId) ||
                    !usage || typeof usage !== 'object' || Array.isArray(usage) ||
                    !Number.isSafeInteger(usage.milliseconds) ||
                    usage.milliseconds < 0 || usage.milliseconds > 86400000 ||
                    (usage.lastHeartbeatAt !== null &&
                        (!Number.isSafeInteger(usage.lastHeartbeatAt) || usage.lastHeartbeatAt < 0)))) ||
            !Number.isSafeInteger(parsed.freeGameDefaultLimitMinutes) ||
            parsed.freeGameDefaultLimitMinutes < 1 || parsed.freeGameDefaultLimitMinutes > 1440 ||
            typeof parsed.liveAlertPushSubscriptions !== 'object' || Array.isArray(parsed.liveAlertPushSubscriptions) ||
            Object.entries(parsed.liveAlertPushSubscriptions).some(([username, subscriptions]) =>
                !/^[a-zA-Z0-9._]{1,32}$/.test(username) ||
                !Array.isArray(subscriptions) || subscriptions.length > 50 ||
                subscriptions.some(subscription =>
                    !subscription || typeof subscription !== 'object' || Array.isArray(subscription) ||
                    typeof subscription.id !== 'string' || !/^[a-f0-9]{64}$/.test(subscription.id) ||
                    typeof subscription.endpoint !== 'string' || subscription.endpoint.length > 2048 ||
                    typeof subscription.p256dh !== 'string' || subscription.p256dh.length > 256 ||
                    typeof subscription.auth !== 'string' || subscription.auth.length > 128 ||
                    typeof subscription.createdAt !== 'string')) ||
            typeof parsed.liveAlertRooms !== 'object' || Array.isArray(parsed.liveAlertRooms) ||
            Object.entries(parsed.liveAlertRooms).some(([username, roomId]) =>
                !/^[a-zA-Z0-9._]{1,32}$/.test(username) ||
                typeof roomId !== 'string' || roomId.length > 128) ||
            Object.entries(parsed.tiktokPlayers).some(([playerKey, player]) =>
                !/^(?:id:[A-Za-z0-9._:-]{1,128}|handle:[a-z0-9._]{1,32})$/.test(playerKey) ||
                !player || typeof player !== 'object' || Array.isArray(player) ||
                player.id !== playerKey ||
                !Number.isSafeInteger(player.stars) || player.stars < 0 ||
                ['username', 'nickname', 'userId', 'uniqueId', 'avatarKey', 'avatarType', 'updatedAt']
                    .some(field => typeof player[field] !== 'string') ||
                (player.avatarKey !== '' && !/^[a-f0-9]{64}$/.test(player.avatarKey)) ||
                !['', 'image/jpeg', 'image/png', 'image/webp'].includes(player.avatarType)) ||
            Object.entries(parsed.tiktokPlayerAliases).some(([alias, playerKey]) =>
                !/^[a-z0-9._]{1,32}$/.test(alias) ||
                typeof playerKey !== 'string' || !Object.hasOwn(parsed.tiktokPlayers, playerKey)) ||
            Object.entries(parsed.tiktokStarTransactions).some(([transactionId, transaction]) =>
                !/^[a-zA-Z0-9._:-]{1,128}$/.test(transactionId) ||
                !transaction || typeof transaction !== 'object' || Array.isArray(transaction) ||
                typeof transaction.playerId !== 'string' ||
                !Object.hasOwn(parsed.tiktokPlayers, transaction.playerId) ||
                !Number.isSafeInteger(transaction.delta) || transaction.delta === 0 ||
                ['gameId', 'reason', 'createdAt'].some(field => typeof transaction[field] !== 'string')) ||
            Object.entries(parsed.adminDashboardLayouts).some(([username, layout]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
                !layout || typeof layout !== 'object' || Array.isArray(layout) ||
                ['order', 'pinned', 'hidden'].some(key =>
                    !Array.isArray(layout[key]) ||
                    layout[key].length > 100 ||
                    layout[key].some(widgetId =>
                        typeof widgetId !== 'string' ||
                        !/^[a-z][a-z0-9-]{1,63}$/.test(widgetId)))) ||
            Object.entries(parsed.gameAccess).some(([username, gameIds]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
                (gameIds !== null &&
                    (!Array.isArray(gameIds) ||
                        gameIds.some(gameId => typeof gameId !== 'string' ||
                            !/^(?:\/[a-zA-Z0-9._/-]{1,79}|[a-f0-9-]{36})$/.test(gameId))))) ||
            Object.entries(parsed.liveTtsSources).some(([owner, source]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(owner) ||
                !source || typeof source !== 'object' || Array.isArray(source) ||
                typeof source.username !== 'string' ||
                !/^[a-zA-Z0-9._]{1,32}$/.test(source.username) ||
                typeof source.tokenHash !== 'string' ||
                !/^[a-f0-9]{64}$/.test(source.tokenHash)) ||
            Object.entries(parsed.revokedUsers).some(([username, revoked]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) || revoked !== true) ||
            Object.entries(parsed.revokedTtsLinks).some(([username, revoked]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) || revoked !== true) ||
            Object.entries(parsed.removedUsers).some(([username, removed]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) || removed !== true) ||
            Object.entries(parsed.creatorSettings).some(([username, settings]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
                !settings || typeof settings !== 'object' || Array.isArray(settings) ||
                (settings.roomNumber !== undefined &&
                    (!Number.isInteger(settings.roomNumber) ||
                        settings.roomNumber < 1 || settings.roomNumber > 9999)) ||
                (settings.roomRevoked !== undefined && typeof settings.roomRevoked !== 'boolean') ||
                (settings.tiktokUsername !== undefined &&
                    (typeof settings.tiktokUsername !== 'string' ||
                        !/^[a-zA-Z0-9._]{1,32}$/.test(settings.tiktokUsername))) ||
                (settings.arcadeBigGiftOverlayEnabled !== undefined &&
                    typeof settings.arcadeBigGiftOverlayEnabled !== 'boolean') ||
                (settings.arcadeTreasureChestEnabled !== undefined &&
                    typeof settings.arcadeTreasureChestEnabled !== 'boolean') ||
                (settings.arcadeTreasureLayoutEditing !== undefined &&
                    typeof settings.arcadeTreasureLayoutEditing !== 'boolean') ||
                (settings.arcadeTreasureTikTokUsername !== undefined &&
                    (typeof settings.arcadeTreasureTikTokUsername !== 'string' ||
                        !/^[a-zA-Z0-9._]{1,32}$/.test(settings.arcadeTreasureTikTokUsername))) ||
                (settings.arcadeTreasureOverlayToken !== undefined &&
                    (typeof settings.arcadeTreasureOverlayToken !== 'string' ||
                        !/^[a-f0-9]{64}$/.test(settings.arcadeTreasureOverlayToken))) ||
                (settings.arcadeTreasureGiftResetAt !== undefined &&
                    (!Number.isSafeInteger(settings.arcadeTreasureGiftResetAt) ||
                        settings.arcadeTreasureGiftResetAt < 0)) ||
                (settings.arcadeTreasureLayout !== undefined &&
                    (!settings.arcadeTreasureLayout ||
                        typeof settings.arcadeTreasureLayout !== 'object' ||
                        Array.isArray(settings.arcadeTreasureLayout) ||
                        !Number.isFinite(settings.arcadeTreasureLayout.x) ||
                        settings.arcadeTreasureLayout.x < 0 || settings.arcadeTreasureLayout.x > 100 ||
                        !Number.isFinite(settings.arcadeTreasureLayout.y) ||
                        settings.arcadeTreasureLayout.y < 0 || settings.arcadeTreasureLayout.y > 100 ||
                        !Number.isFinite(settings.arcadeTreasureLayout.width) ||
                        settings.arcadeTreasureLayout.width < 12 || settings.arcadeTreasureLayout.width > 90)) ||
                (settings.arcadeTreasureLayout?.giftSize !== undefined &&
                    (!Number.isFinite(settings.arcadeTreasureLayout.giftSize) ||
                        settings.arcadeTreasureLayout.giftSize < 24 ||
                        settings.arcadeTreasureLayout.giftSize > 144)) ||
                (settings.progressOverlay !== undefined &&
                    !isValidProgressOverlaySettings(settings.progressOverlay)) ||
                (settings.locked !== undefined && typeof settings.locked !== 'boolean')) ||
            Object.entries(parsed.dailyUsage).some(([date, users]) =>
                !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
                !users || typeof users !== 'object' || Array.isArray(users) ||
                Object.entries(users).some(([username, used]) =>
                    !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) || used !== true)) ||
            Object.entries(parsed.serviceAccess).some(([username, services]) =>
                !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
                !services || typeof services !== 'object' || Array.isArray(services) ||
                Object.entries(services).some(([service, enabled]) =>
                    !['games', 'tts'].includes(service) || typeof enabled !== 'boolean')) ||
            (parsed.liveTtsSource !== null &&
                (typeof parsed.liveTtsSource !== 'object' ||
                    Array.isArray(parsed.liveTtsSource) ||
                    typeof parsed.liveTtsSource.username !== 'string' ||
                    !/^[a-zA-Z0-9._]{1,32}$/.test(parsed.liveTtsSource.username) ||
                    typeof parsed.liveTtsSource.tokenHash !== 'string' ||
                    !/^[a-f0-9]{64}$/.test(parsed.liveTtsSource.tokenHash) ||
                    (parsed.liveTtsSource.accountUsername !== undefined &&
                        (typeof parsed.liveTtsSource.accountUsername !== 'string' ||
                            !/^[a-zA-Z0-9._@-]{1,64}$/.test(parsed.liveTtsSource.accountUsername))))) ||
            (parsed.homepageNotice !== null &&
                (typeof parsed.homepageNotice !== 'object' ||
                    Array.isArray(parsed.homepageNotice) ||
                    typeof parsed.homepageNotice.label !== 'string' ||
                    parsed.homepageNotice.label.length < 1 ||
                    parsed.homepageNotice.label.length > 50 ||
                    typeof parsed.homepageNotice.text !== 'string' ||
                    parsed.homepageNotice.text.length < 1 ||
                    parsed.homepageNotice.text.length > 800 ||
                    !Number.isInteger(parsed.homepageNotice.fontSize) ||
                    parsed.homepageNotice.fontSize < 11 ||
                    parsed.homepageNotice.fontSize > 26 ||
                    (parsed.homepageNotice.fontSizeDoubled !== undefined &&
                        typeof parsed.homepageNotice.fontSizeDoubled !== 'boolean') ||
                    (parsed.homepageNotice.widthPercent !== undefined &&
                        (!Number.isInteger(parsed.homepageNotice.widthPercent) ||
                            parsed.homepageNotice.widthPercent < 40 ||
                            parsed.homepageNotice.widthPercent > 120)) ||
                    !['hero', 'games-before', 'games-after'].includes(parsed.homepageNotice.placement))) ||
            (parsed.paypalLink !== null &&
                (typeof parsed.paypalLink !== 'string' ||
                    parsed.paypalLink.length > 2048 ||
                    !/^https:\/\/(?:www\.)?paypal\.(?:com|me)\/[^\s]*$/i.test(parsed.paypalLink)))) {
            throw new Error('Game account store has an invalid data shape.');
        }
        cachedStore = parsed;
        cachedStoreSignature = signature;
        return cachedStore;
    } catch (error) {
        if (error.code === 'ENOENT') {
            cachedStore = {
                users: {},
                checkouts: {},
                plans: {},
                games: {},
                hiddenGames: {},
                homepageNotice: null,
                paypalLink: null,
                liveTtsSource: null,
                liveTtsSources: {},
                revokedTtsLinks: {},
                revokedUsers: {},
                removedUsers: {},
                creatorSettings: {},
                dailyUsage: {},
                serviceAccess: {},
                serviceRevocations: {},
                gameAccess: {},
                gameAccessMigrations: {},
                adminDashboardLayouts: {},
                gameFavorites: {},
                tiktokPlayers: {},
                tiktokPlayerAliases: {},
                tiktokStarTransactions: {},
                tiktokFreeGamePlayers: {},
                tiktokFreeGameUsage: {},
                freeGameDefaultLimitMinutes: 60,
                liveAlertPushSubscriptions: {},
                liveAlertRooms: {}
            };
            cachedStoreSignature = null;
            return cachedStore;
        }
        throw new Error(`Could not read game account store at ${storeFile}.`, { cause: error });
    }
}

function writeStore(store) {
    const directory = path.dirname(storeFile);
    fs.mkdirSync(directory, { recursive: true });
    const temporaryFile = `${storeFile}.${process.pid}.tmp`;
    const serialized = JSON.stringify(store);
    fs.writeFileSync(temporaryFile, serialized, { mode: 0o600 });
    fs.renameSync(temporaryFile, storeFile);
    cachedStore = store;
    cachedStoreSignature = getStoreSignature();
    dbSync.push('accounts', serialized);
}

function updateStore(mutator) {
    const store = structuredClone(readStore());
    const result = mutator(store);
    writeStore(store);
    return result;
}

function isValidProgressOverlaySettings(settings) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
        typeof settings.enabledLike !== 'boolean' || typeof settings.enabledSub !== 'boolean' ||
        (settings.likeAvatarsEnabled !== undefined &&
            typeof settings.likeAvatarsEnabled !== 'boolean') ||
        (settings.likeAvatarSize !== undefined &&
            (!Number.isSafeInteger(settings.likeAvatarSize) ||
                settings.likeAvatarSize < 24 || settings.likeAvatarSize > 160)) ||
        !Number.isSafeInteger(settings.likeGoal) || settings.likeGoal < 1 || settings.likeGoal > 1000000000 ||
        !Number.isSafeInteger(settings.subGoal) || settings.subGoal < 1 || settings.subGoal > 1000000 ||
        !settings.layout || typeof settings.layout !== 'object' || Array.isArray(settings.layout)) return false;
    return ['like', 'sub'].every(key => {
        const layout = settings.layout[key];
        return layout && Number.isFinite(layout.x) && layout.x >= 0 && layout.x <= 100 &&
            Number.isFinite(layout.y) && layout.y >= 0 && layout.y <= 100 &&
            Number.isFinite(layout.width) && layout.width >= 12 && layout.width <= 90 &&
            Number.isFinite(layout.height) && layout.height >= 5 && layout.height <= 40;
    });
}

function getAccount(username) {
    const store = readStore();
    return store.users[username.toLowerCase()] || null;
}

function getSessionData(username) {
    const store = readStore();
    const key = username.toLowerCase();
    return {
        account: store.users[key] || null,
        creatorSettings: store.creatorSettings[key] || {},
        creatorTts: store.liveTtsSources[key] || null,
        creatorRemoved: store.removedUsers[key] === true,
        userRevoked: store.revokedUsers[key] === true,
        serviceAccess: store.serviceAccess[key] || {},
        serviceRevocations: store.serviceRevocations[key] || {},
        hasAccounts: Object.keys(store.users).length > 0
    };
}

function upsertTikTokPlayer(profile) {
    return updateStore(store => {
        const playerKey = profile.userId
            ? `id:${profile.userId}`
            : `handle:${profile.uniqueId.toLowerCase()}`;
        // Un joueur créé par pseudo (étoiles récupérées des jeux) est fusionné quand son vrai profil TikTok apparaît.
        const handleKey = profile.uniqueId ? `handle:${profile.uniqueId.toLowerCase()}` : '';
        if (profile.userId && handleKey && store.tiktokPlayers[handleKey]) {
            const legacy = store.tiktokPlayers[handleKey];
            const target = store.tiktokPlayers[playerKey] || { ...legacy, id: playerKey, stars: 0 };
            target.stars = (Number(target.stars) || 0) + (Number(legacy.stars) || 0);
            for (const [owner, value] of Object.entries(legacy.wallets || {})) {
                target.wallets = { ...(target.wallets || {}) };
                target.wallets[owner] = (Number(target.wallets[owner]) || 0) + (Number(value) || 0);
            }
            if (!target.avatarKey && legacy.avatarKey) {
                target.avatarKey = legacy.avatarKey;
                target.avatarType = legacy.avatarType;
            }
            store.tiktokPlayers[playerKey] = target;
            for (const transaction of Object.values(store.tiktokStarTransactions || {})) {
                if (transaction.playerId === handleKey) transaction.playerId = playerKey;
            }
            delete store.tiktokPlayers[handleKey];
            for (const [alias, key] of Object.entries(store.tiktokPlayerAliases || {})) {
                if (key === handleKey) store.tiktokPlayerAliases[alias] = playerKey;
            }
        }
        const existing = store.tiktokPlayers[playerKey] || {
            id: playerKey,
            stars: 0,
            avatarKey: '',
            avatarType: ''
        };
        const player = {
            ...existing,
            userId: profile.userId || existing.userId || '',
            uniqueId: profile.uniqueId || existing.uniqueId || '',
            username: profile.username || existing.username || '',
            nickname: profile.nickname || existing.nickname || '',
            updatedAt: new Date().toISOString()
        };
        if (profile.avatarKey) {
            player.avatarKey = profile.avatarKey;
            player.avatarType = profile.avatarType;
        }
        store.tiktokPlayers[playerKey] = player;
        for (const alias of new Set([profile.username, profile.uniqueId]
            .filter(Boolean)
            .map(value => value.toLowerCase()))) {
            store.tiktokPlayerAliases[alias] = playerKey;
        }
        return player;
    });
}

function resolveTikTokPlayer(identifier) {
    const value = String(identifier || '').trim().replace(/^@/, '');
    if (!value) return null;
    const store = readStore();
    const normalized = value.toLowerCase();
    const playerKey = store.tiktokPlayers[value]
        ? value
        : store.tiktokPlayers[`id:${value}`]
            ? `id:${value}`
            : store.tiktokPlayerAliases[normalized];
    return playerKey ? store.tiktokPlayers[playerKey] || null : null;
}

function listTikTokPlayers() {
    return Object.values(readStore().tiktokPlayers);
}

// Chaque compte (gryphon.agency, gryphon.games…) a son propre portefeuille par spectateur.
// Le solde historique `player.stars` appartient à l'administrateur ; les autres comptes sont dans `player.wallets`.
const ADMIN_WALLET_OWNER = 'gryphon.agency';

function normalizeWalletOwner(owner) {
    return String(owner || '').trim().toLowerCase() || ADMIN_WALLET_OWNER;
}

function getWalletBalance(player, owner = ADMIN_WALLET_OWNER) {
    if (!player) return 0;
    const key = normalizeWalletOwner(owner);
    if (key === ADMIN_WALLET_OWNER) return Number(player.stars) || 0;
    return Number(player.wallets?.[key]) || 0;
}

function setWalletBalance(player, owner, value) {
    const key = normalizeWalletOwner(owner);
    if (key === ADMIN_WALLET_OWNER) {
        player.stars = value;
        return;
    }
    player.wallets = { ...(player.wallets || {}), [key]: value };
}

function getTikTokStarTotals(store, owner = ADMIN_WALLET_OWNER) {
    const totals = new Map();
    const ownerKey = normalizeWalletOwner(owner);
    for (const transaction of Object.values(store.tiktokStarTransactions)) {
        if (normalizeWalletOwner(transaction.owner) !== ownerKey) continue;
        const playerTotals = totals.get(transaction.playerId) || { totalEarned: 0, totalSpent: 0 };
        if (transaction.reason === 'game-reward' || transaction.reason === 'leaderboard-import-earned') {
            playerTotals.totalEarned += transaction.delta;
        } else if (transaction.reason === 'run' && transaction.delta < 0) {
            playerTotals.totalSpent -= transaction.delta;
        } else if (transaction.reason === 'leaderboard-import-spent') {
            playerTotals.totalSpent += transaction.delta;
        }
        if (!Number.isSafeInteger(playerTotals.totalEarned) ||
            !Number.isSafeInteger(playerTotals.totalSpent) ||
            playerTotals.totalEarned < 0 || playerTotals.totalSpent < 0) {
            throw new RangeError('Les totaux d’étoiles sont invalides.');
        }
        totals.set(transaction.playerId, playerTotals);
    }
    return totals;
}

function getTikTokPlayerStarTotals(totals, playerId) {
    return totals.get(playerId) || { totalEarned: 0, totalSpent: 0 };
}

function getTikTokStarSummaryForAccount(username) {
    const store = readStore();
    const tiktokUsername = store.creatorSettings[username.toLowerCase()]?.tiktokUsername;
    const playerId = tiktokUsername
        ? store.tiktokPlayerAliases[tiktokUsername.toLowerCase()]
        : null;
    const player = playerId ? store.tiktokPlayers[playerId] : null;
    if (!player) return null;
    return {
        username: player.username || player.uniqueId || tiktokUsername,
        nickname: player.nickname || '',
        ...getTikTokPlayerStarTotals(getTikTokStarTotals(store, username), player.id),
        balance: getWalletBalance(player, username)
    };
}

function listTikTokStarLeaderboard(owner = ADMIN_WALLET_OWNER) {
    const store = readStore();
    const totals = getTikTokStarTotals(store, owner);
    return Object.values(store.tiktokPlayers)
        .map(player => ({
            playerId: player.id,
            username: player.username || player.uniqueId || 'Joueur',
            nickname: player.nickname || '',
            avatarUrl: player.avatarKey ? `/api/tiktok-avatars/${player.avatarKey}` : '',
            ...getTikTokPlayerStarTotals(totals, player.id),
            balance: getWalletBalance(player, owner)
        }))
        .sort((left, right) =>
            right.totalEarned - left.totalEarned ||
            left.username.localeCompare(right.username, 'fr', { sensitivity: 'base' }));
}

function importTikTokStarLeaderboard(snapshot) {
    if (!snapshot || snapshot.format !== 'gryphon-stars-leaderboard' ||
        snapshot.version !== 1 || !Array.isArray(snapshot.players) ||
        snapshot.players.length > 2000) {
        throw new Error('Le fichier de classement est invalide ou incompatible.');
    }
    const seenPlayers = new Set();
    for (const player of snapshot.players) {
        if (!player || typeof player !== 'object' || Array.isArray(player) ||
            typeof player.playerId !== 'string' ||
            !/^(?:id:[A-Za-z0-9._:-]{1,128}|handle:[a-z0-9._]{1,32})$/.test(player.playerId) ||
            seenPlayers.has(player.playerId) ||
            ['totalEarned', 'totalSpent', 'balance'].some(field =>
                !Number.isSafeInteger(player[field]) || player[field] < 0)) {
            throw new Error('Le fichier contient des totaux invalides ou des joueurs en double.');
        }
        seenPlayers.add(player.playerId);
    }

    return updateStore(store => {
        // Serveur vidé : on recrée les profils connus par pseudo avant de restaurer leurs totaux.
        for (const imported of snapshot.players) {
            if (store.tiktokPlayers[imported.playerId]) continue;
            const handle = imported.playerId.startsWith('handle:')
                ? imported.playerId.slice(7)
                : String(imported.username || '').toLowerCase();
            if (!/^[a-z0-9._]{1,32}$/.test(handle)) continue;
            store.tiktokPlayers[imported.playerId] = {
                id: imported.playerId, stars: 0, avatarKey: '', avatarType: '',
                userId: imported.playerId.startsWith('id:') ? imported.playerId.slice(3) : '',
                uniqueId: handle, username: handle, nickname: String(imported.nickname || '').slice(0, 100),
                updatedAt: new Date().toISOString()
            };
            store.tiktokPlayerAliases[handle] = imported.playerId;
        }
        if (snapshot.players.some(player => !store.tiktokPlayers[player.playerId])) {
            throw new Error('Le fichier contient un profil TikTok absent de cette base de données.');
        }
        const totals = getTikTokStarTotals(store);
        const importId = crypto.randomUUID();
        let updatedPlayers = 0;
        for (const imported of snapshot.players) {
            const player = store.tiktokPlayers[imported.playerId];
            const currentTotals = getTikTokPlayerStarTotals(totals, player.id);
            const adjustments = [
                ['totalEarned', imported.totalEarned - currentTotals.totalEarned, 'leaderboard-import-earned'],
                ['totalSpent', imported.totalSpent - currentTotals.totalSpent, 'leaderboard-import-spent'],
                ['balance', imported.balance - player.stars, 'leaderboard-import-balance']
            ];
            for (const [kind, delta, reason] of adjustments) {
                if (!delta) continue;
                if (!Number.isSafeInteger(delta)) {
                    throw new Error('Un écart du fichier dépasse la plage numérique prise en charge.');
                }
                const transactionId = `import:${importId}:${crypto.createHash('sha256')
                    .update(player.id)
                    .digest('hex')
                    .slice(0, 16)}:${kind}`;
                store.tiktokStarTransactions[transactionId] = {
                    playerId: player.id,
                    delta,
                    gameId: 'leaderboard-import',
                    reason,
                    createdAt: new Date().toISOString()
                };
                if (kind === 'balance') {
                    const balance = player.stars + delta;
                    if (!Number.isSafeInteger(balance) || balance < 0) {
                        throw new Error('Le solde importé est invalide.');
                    }
                    player.stars = balance;
                } else {
                    currentTotals[kind] += delta;
                    totals.set(player.id, currentTotals);
                }
                updatedPlayers++;
            }
        }
        return { updatedPlayers };
    });
}

function applyTikTokStarTransaction({ transactionId, playerId, delta, gameId, reason, owner }) {
    const result = applyTikTokStarTransactionNow({ transactionId, playerId, delta, gameId, reason, owner });
    if (result.applied) scheduleStarBackup();
    return result;
}

function applyTikTokStarTransactionNow({ transactionId, playerId, delta, gameId, reason, owner }) {
    const ownerKey = normalizeWalletOwner(owner);
    // Les transactions de l'administrateur gardent leur identifiant d'origine ; les autres comptes ont un espace à part.
    const storedId = ownerKey === ADMIN_WALLET_OWNER ? transactionId : `${ownerKey}:${transactionId}`;
    return updateStore(store => {
        const existingTransaction = store.tiktokStarTransactions[storedId];
        if (existingTransaction) {
            const existingPlayer = store.tiktokPlayers[existingTransaction.playerId];
            return { applied: false, duplicate: true, balance: getWalletBalance(existingPlayer, ownerKey) };
        }
        const player = store.tiktokPlayers[playerId];
        if (!player) return { applied: false, duplicate: false, balance: 0 };
        const current = getWalletBalance(player, ownerKey);
        const balance = current + delta;
        if (!Number.isSafeInteger(balance) || balance < 0) {
            return { applied: false, duplicate: false, balance: current };
        }
        setWalletBalance(player, ownerKey, balance);
        player.updatedAt = new Date().toISOString();
        const transaction = {
            playerId,
            delta,
            gameId,
            reason,
            createdAt: player.updatedAt
        };
        if (ownerKey !== ADMIN_WALLET_OWNER) transaction.owner = ownerKey;
        store.tiktokStarTransactions[storedId] = transaction;
        return { applied: true, duplicate: false, balance };
    });
}

// Sauvegarde automatique des soldes d'étoiles : une copie à jour + une copie par jour (14 jours conservés)
let starBackupTimer = null;
function scheduleStarBackup() {
    if (starBackupTimer) return;
    starBackupTimer = setTimeout(() => {
        starBackupTimer = null;
        try {
            const store = readStore();
            const directory = path.join(path.dirname(storeFile), 'star-backups');
            fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
            const players = Object.values(store.tiktokPlayers).map(player => ({
                id: player.id, username: player.username, nickname: player.nickname, stars: player.stars,
                                ...(player.wallets && Object.keys(player.wallets).length ? { wallets: player.wallets } : {})
                            }));
            const content = JSON.stringify({ savedAt: new Date().toISOString(), players });
            const write = name => {
                const target = path.join(directory, name);
                fs.writeFileSync(`${target}.tmp`, content, { mode: 0o600 });
                fs.renameSync(`${target}.tmp`, target);
            };
            write('etoiles-latest.json');
            write(`etoiles-${new Date().toISOString().slice(0, 10)}.json`);
            fs.readdirSync(directory).filter(name => /^etoiles-\d{4}-\d{2}-\d{2}\.json$/.test(name))
                .sort().slice(0, -14).forEach(name => fs.rmSync(path.join(directory, name), { force: true }));
        } catch (error) {
            console.warn('Sauvegarde automatique des étoiles impossible :', error.message);
        }
    }, 1500);
    starBackupTimer.unref?.();
}

function saveTikTokAvatar(identity, content, contentType) {
    const extensions = {
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp'
    };
    const extension = extensions[contentType];
    if (!extension || !Buffer.isBuffer(content) || content.length < 1 || content.length > 512 * 1024) {
        throw new Error('Avatar TikTok invalide.');
    }
    const directory = path.join(path.dirname(storeFile), 'tiktok-avatars');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const avatarKey = crypto.createHash('sha256')
        .update(identity)
        .update('\0')
        .update(content)
        .digest('hex');
    const destination = path.join(directory, `${avatarKey}.${extension}`);
    if (fs.existsSync(destination)) return { avatarKey, avatarType: contentType };
    const temporaryFile = `${destination}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporaryFile, content, { mode: 0o600 });
    try {
        fs.renameSync(temporaryFile, destination);
    } catch (error) {
        fs.rmSync(temporaryFile, { force: true });
        throw error;
    }
    return { avatarKey, avatarType: contentType };
}

function getTikTokAvatarPath(avatarKey) {
    if (!/^[a-f0-9]{64}$/.test(avatarKey)) return null;
    const directory = path.join(path.dirname(storeFile), 'tiktok-avatars');
    for (const extension of ['jpg', 'png', 'webp']) {
        const filename = path.join(directory, `${avatarKey}.${extension}`);
        if (fs.existsSync(filename)) return filename;
    }
    return null;
}

function listAccounts() {
    return Object.entries(readStore().users);
}

function getGameFavorites(username) {
    if (typeof username !== 'string') return [];
    return [...(readStore().gameFavorites[username.toLowerCase()] || [])];
}

function setGameFavorite(username, gameId, favorite) {
    if (typeof username !== 'string' || !/^[a-zA-Z0-9._@-]{1,64}$/.test(username) ||
        typeof gameId !== 'string' ||
        !/^\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(gameId) ||
        typeof favorite !== 'boolean') {
        throw new Error('Données de favori invalides.');
    }
    return updateStore(store => {
        const key = username.toLowerCase();
        const favorites = new Set(store.gameFavorites[key] || []);
        if (favorite) favorites.add(gameId);
        else favorites.delete(gameId);
        const gameIds = [...favorites].sort();
        if (gameIds.length) store.gameFavorites[key] = gameIds;
        else delete store.gameFavorites[key];
        return gameIds;
    });
}

function listGameFavorites() {
    return Object.entries(readStore().gameFavorites)
        .filter(([, gameIds]) => gameIds.length > 0)
        .map(([username, gameIds]) => ({ username, gameIds: [...gameIds] }))
        .sort((left, right) => left.username.localeCompare(right.username));
}

function isUserRevoked(username) {
    return readStore().revokedUsers[username.toLowerCase()] === true;
}

function isCreatorRemoved(username) {
    return readStore().removedUsers[username.toLowerCase()] === true;
}

function setUserRevoked(username, revoked) {
    updateStore(store => {
        const key = username.toLowerCase();
        if (revoked) store.revokedUsers[key] = true;
        else delete store.revokedUsers[key];
    });
}

function restoreCreatorAccess(username) {
    updateStore(store => {
        const key = username.toLowerCase();
        delete store.removedUsers[key];
        delete store.revokedUsers[key];
        delete store.revokedTtsLinks[key];
    });
}

function removeCreator(username) {
    return updateStore(store => {
        const key = username.toLowerCase();
        const ttsSource = store.liveTtsSources[key] || null;
        const legacyTtsSource = store.liveTtsSource?.accountUsername?.toLowerCase() === key
            ? store.liveTtsSource
            : null;

        delete store.users[key];
        delete store.liveTtsSources[key];
        delete store.revokedTtsLinks[key];
        delete store.creatorSettings[key];
        delete store.serviceAccess[key];
        delete store.serviceRevocations[key];
        delete store.gameAccess[key];
        delete store.revokedUsers[key];
        delete store.adminDashboardLayouts[key];
        if (legacyTtsSource) store.liveTtsSource = null;
        for (const users of Object.values(store.dailyUsage)) delete users[key];
        store.removedUsers[key] = true;

        return { ttsSource, legacyTtsSource };
    });
}

function closeCreatorRoom(username) {
    return updateStore(store => {
        const key = username.toLowerCase();
        const ttsSource = store.liveTtsSources[key] || null;
        const legacyTtsSource = store.liveTtsSource?.accountUsername?.toLowerCase() === key
            ? store.liveTtsSource
            : null;
        store.revokedUsers[key] = true;
        delete store.liveTtsSources[key];
        if (legacyTtsSource) store.liveTtsSource = null;
        return { ttsSource, legacyTtsSource };
    });
}

function getCreatorSettings(username) {
    return readStore().creatorSettings[username.toLowerCase()] || {};
}

function getCreatorAvatarOverlaySettings(username) {
    const saved = getCreatorSettings(username).faceAvatarOverlay || {};
    const hasValidModel = /^[a-f0-9]{32}$/.test(saved.modelId || '') &&
        ['glb', 'vrm'].includes(saved.modelFormat);
    return {
        enabled: saved.enabled === true,
        token: /^[a-f0-9]{64}$/.test(saved.token || '') ? saved.token : null,
        modelId: hasValidModel ? saved.modelId : null,
        modelFormat: hasValidModel ? saved.modelFormat : null
    };
}

function setCreatorAvatarOverlaySettings(username, settings) {
    const validToken = settings?.token === null ||
        (typeof settings?.token === 'string' && /^[a-f0-9]{64}$/.test(settings.token));
    const validModel = settings?.modelId === null
        ? settings.modelFormat === null
        : typeof settings?.modelId === 'string' &&
            /^[a-f0-9]{32}$/.test(settings.modelId) &&
            ['glb', 'vrm'].includes(settings.modelFormat);
    if (!settings || typeof settings.enabled !== 'boolean' || !validToken || !validModel) {
        throw new TypeError('Face avatar overlay settings are invalid.');
    }

    updateStore(store => {
        const key = username.toLowerCase();
        const creatorSettings = store.creatorSettings[key] || {};
        creatorSettings.faceAvatarOverlay = {
            enabled: settings.enabled,
            token: settings.token,
            modelId: settings.modelId,
            modelFormat: settings.modelFormat
        };
        store.creatorSettings[key] = creatorSettings;
    });
}

function getCreatorAvatarOverlayOwner(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return '';
    const provided = crypto.createHash('sha256').update(token).digest();
    for (const [owner, settings] of Object.entries(readStore().creatorSettings)) {
        const candidate = crypto.createHash('sha256')
            .update(String(settings?.faceAvatarOverlay?.token || ''))
            .digest();
        if (crypto.timingSafeEqual(candidate, provided)) return owner;
    }
    return '';
}

function isCreatorServiceEnabled(username, service) {
    const store = readStore();
    const key = username.toLowerCase();
    return store.serviceRevocations[key]?.[service] !== true;
}

function getCreatorServiceAccess(username, service) {
    const key = username.toLowerCase();
    const store = readStore();
    if (store.serviceRevocations[key]?.[service] === true) return false;
    return store.serviceAccess[key]?.[service] ?? null;
}

function setCreatorServiceAccess(username, service, enabled) {
    if (!['games', 'tts'].includes(service)) throw new Error('Unknown creator service.');
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.serviceAccess[key] || {};
        settings[service] = enabled;
        if (Object.keys(settings).length) store.serviceAccess[key] = settings;
        else delete store.serviceAccess[key];
        const revocations = store.serviceRevocations[key] || {};
        if (enabled) delete revocations[service];
        else revocations[service] = true;
        if (Object.keys(revocations).length) store.serviceRevocations[key] = revocations;
        else delete store.serviceRevocations[key];
    });
}

function getCreatorGameAccess(username) {
    const gameIds = readStore().gameAccess[username.toLowerCase()];
    return Array.isArray(gameIds) ? gameIds : null;
}

function isCreatorGameAllowed(username, gameId) {
    const gameIds = getCreatorGameAccess(username);
    return gameIds === null || gameIds.includes(gameId);
}

function setCreatorGameAccess(username, gameIds) {
    updateStore(store => {
        store.gameAccess[username.toLowerCase()] = gameIds === null
            ? null
            : [...new Set(gameIds)];
    });
}

function grantGameAccessToExistingCreators(gameId) {
    return updateStore(store => {
        if (store.gameAccessMigrations[gameId]) return false;
        for (const [key, gameIds] of Object.entries(store.gameAccess)) {
            if (store.creatorSettings[key]?.locked === true) continue;
            if (Array.isArray(gameIds) && !gameIds.includes(gameId)) gameIds.push(gameId);
        }
        store.gameAccessMigrations[gameId] = true;
        return true;
    });
}

function lockCreatorGamesOnce(username, gameIds, migrationKey) {
    return updateStore(store => {
        const key = username.toLowerCase();
        if (store.gameAccessMigrations[migrationKey] || !store.users[key]) return false;
        store.gameAccess[key] = [...new Set(gameIds)];
        store.creatorSettings[key] = { ...(store.creatorSettings[key] || {}), locked: true };
        store.gameAccessMigrations[migrationKey] = true;
        return true;
    });
}

function setCreatorRoom(username, roomNumber) {
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        if (roomNumber === null) delete settings.roomNumber;
        else {
            if (settings.roomNumber !== roomNumber) delete settings.roomRevoked;
            settings.roomNumber = roomNumber;
        }
        if (Object.keys(settings).length) store.creatorSettings[key] = settings;
        else delete store.creatorSettings[key];
    });
}

function setCreatorRoomRevoked(username, revoked) {
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        if (revoked) settings.roomRevoked = true;
        else delete settings.roomRevoked;
        if (Object.keys(settings).length) store.creatorSettings[key] = settings;
        else delete store.creatorSettings[key];
    });
}

function setCreatorTiktokUsername(username, tiktokUsername) {
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        if (tiktokUsername === null) delete settings.tiktokUsername;
        else settings.tiktokUsername = tiktokUsername;
        if (Object.keys(settings).length) store.creatorSettings[key] = settings;
        else delete store.creatorSettings[key];
    });
}

function setCreatorSettingsLocked(username, locked) {
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        if (locked) settings.locked = true;
        else delete settings.locked;
        if (Object.keys(settings).length) store.creatorSettings[key] = settings;
        else delete store.creatorSettings[key];
    });
}

function setCreatorArcadeBigGiftOverlayEnabled(username, enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Arcade big-gift overlay setting must be a boolean.');
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        settings.arcadeBigGiftOverlayEnabled = enabled;
        store.creatorSettings[key] = settings;
    });
}

function setCreatorArcadeTreasureChestEnabled(username, enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Arcade treasure chest overlay setting must be a boolean.');
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        settings.arcadeTreasureChestEnabled = enabled;
        store.creatorSettings[key] = settings;
    });
}

function setCreatorTreasureLayoutEditing(username, enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Treasure layout editing setting must be a boolean.');
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        settings.arcadeTreasureLayoutEditing = enabled;
        store.creatorSettings[key] = settings;
    });
}

function setCreatorTreasureOverlaySettings(username, tiktokUsername, token) {
    if (typeof tiktokUsername !== 'string' || !/^[a-zA-Z0-9._]{1,32}$/.test(tiktokUsername)) {
        throw new TypeError('Treasure overlay TikTok username is invalid.');
    }
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
        throw new TypeError('Treasure overlay token is invalid.');
    }
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        settings.arcadeTreasureTikTokUsername = tiktokUsername;
        settings.arcadeTreasureOverlayToken = token;
        store.creatorSettings[key] = settings;
    });
}

function resetCreatorTreasureGifts(username) {
    let resetAt = Date.now();
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        resetAt = Math.max(resetAt, (settings.arcadeTreasureGiftResetAt || 0) + 1);
        settings.arcadeTreasureGiftResetAt = resetAt;
        store.creatorSettings[key] = settings;
    });
    return resetAt;
}

function getCreatorTreasureOverlayOwner(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return '';
    const settings = readStore().creatorSettings;
    return Object.entries(settings).find(([, value]) =>
        value.arcadeTreasureOverlayToken === token)?.[0] || '';
}

function setCreatorTreasureLayout(username, layout) {
    if (!layout || !Number.isFinite(layout.x) || layout.x < 0 || layout.x > 100 ||
        !Number.isFinite(layout.y) || layout.y < 0 || layout.y > 100 ||
        !Number.isFinite(layout.width) || layout.width < 12 || layout.width > 90 ||
        (layout.giftSize !== undefined &&
            (!Number.isFinite(layout.giftSize) || layout.giftSize < 24 || layout.giftSize > 144))) {
        throw new TypeError('Treasure overlay layout is invalid.');
    }
    updateStore(store => {
        const key = username.toLowerCase();
        const settings = store.creatorSettings[key] || {};
        settings.arcadeTreasureLayout = {
            x: layout.x,
            y: layout.y,
            width: layout.width,
            giftSize: Number.isFinite(layout.giftSize) ? layout.giftSize : 72
        };
        store.creatorSettings[key] = settings;
    });
}

function setCreatorProgressOverlaySettings(username, settings) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
        typeof settings.enabledLike !== 'boolean' || typeof settings.enabledSub !== 'boolean' ||
        !Number.isSafeInteger(settings.likeGoal) || settings.likeGoal < 1 || settings.likeGoal > 1000000000 ||
        !Number.isSafeInteger(settings.subGoal) || settings.subGoal < 1 || settings.subGoal > 1000000 ||
        !settings.layout || typeof settings.layout !== 'object' || Array.isArray(settings.layout)) {
        throw new TypeError('Progress overlay settings are invalid.');
    }
    const layout = {};
    for (const key of ['like', 'sub']) {
        const item = settings.layout[key];
        if (!item || !Number.isFinite(item.x) || item.x < 0 || item.x > 100 ||
            !Number.isFinite(item.y) || item.y < 0 || item.y > 100 ||
            !Number.isFinite(item.width) || item.width < 12 || item.width > 90 ||
            !Number.isFinite(item.height) || item.height < 5 || item.height > 40) {
            throw new TypeError('Progress overlay layout is invalid.');
        }
        layout[key] = {
            x: Math.round(item.x * 10) / 10,
            y: Math.round(item.y * 10) / 10,
            width: Math.round(item.width * 10) / 10,
            height: Math.round(item.height * 10) / 10
        };
    }
    updateStore(store => {
        const key = username.toLowerCase();
        const creatorSettings = store.creatorSettings[key] || {};
        creatorSettings.progressOverlay = {
            enabledLike: settings.enabledLike,
            enabledSub: settings.enabledSub,
            likeAvatarsEnabled: settings.likeAvatarsEnabled,
            likeAvatarSize: settings.likeAvatarSize,
            likeGoal: settings.likeGoal,
            subGoal: settings.subGoal,
            layout
        };
        store.creatorSettings[key] = creatorSettings;
    });
}

function getAdminDashboardLayout(username, fallbackUsername) {
    const layouts = readStore().adminDashboardLayouts;
    return layouts[username.toLowerCase()] ||
        (fallbackUsername ? layouts[fallbackUsername.toLowerCase()] : null) ||
        { order: [], pinned: [], hidden: [] };
}

function saveAdminDashboardLayout(username, layout) {
    updateStore(store => {
        store.adminDashboardLayouts[username.toLowerCase()] = {
            order: [...layout.order],
            pinned: [...layout.pinned],
            hidden: [...layout.hidden]
        };
    });
}

function getAccountLiveTts(username) {
    return readStore().liveTtsSources[username.toLowerCase()] || null;
}

function isAccountTtsLinkRevoked(username) {
    return readStore().revokedTtsLinks[username.toLowerCase()] === true;
}

function setAccountTtsLinkRevoked(username, revoked) {
    updateStore(store => {
        const key = username.toLowerCase();
        if (revoked) store.revokedTtsLinks[key] = true;
        else delete store.revokedTtsLinks[key];
    });
}

function listAccountLiveTtsSources() {
    return Object.entries(readStore().liveTtsSources);
}

function saveLiveAlertPushSubscription(username, subscription) {
    const key = String(username || '').trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9._]{1,32}$/.test(key)) throw new Error('Pseudo TikTok invalide pour l’abonnement aux alertes.');
    const id = crypto.createHash('sha256').update(subscription.endpoint).digest('hex');
    return updateStore(store => {
        const subscriptions = store.liveAlertPushSubscriptions[key] || [];
        const next = {
            id,
            endpoint: subscription.endpoint,
            p256dh: subscription.keys.p256dh,
            auth: subscription.keys.auth,
            createdAt: new Date().toISOString()
        };
        const existingIndex = subscriptions.findIndex(item => item.id === id);
        if (existingIndex >= 0) subscriptions[existingIndex] = next;
        else subscriptions.push(next);
        if (subscriptions.length > 50) subscriptions.shift();
        store.liveAlertPushSubscriptions[key] = subscriptions;
        return subscriptions.length;
    });
}

function removeLiveAlertPushSubscription(username, endpoint) {
    const key = String(username || '').trim().replace(/^@/, '').toLowerCase();
    const id = crypto.createHash('sha256').update(endpoint).digest('hex');
    return updateStore(store => {
        const subscriptions = store.liveAlertPushSubscriptions[key] || [];
        const filtered = subscriptions.filter(item => item.id !== id);
        if (filtered.length) store.liveAlertPushSubscriptions[key] = filtered;
        else delete store.liveAlertPushSubscriptions[key];
        return subscriptions.length - filtered.length;
    });
}

function listLiveAlertPushSubscriptions(username) {
    const key = String(username || '').trim().replace(/^@/, '').toLowerCase();
    return readStore().liveAlertPushSubscriptions[key] || [];
}

function markLiveAlertRoom(username, roomId) {
    const key = String(username || '').trim().replace(/^@/, '').toLowerCase();
    const normalizedRoomId = String(roomId || '').slice(0, 128);
    if (!/^[a-z0-9._]{1,32}$/.test(key) || !normalizedRoomId) return false;
    return updateStore(store => {
        if (store.liveAlertRooms[key] === normalizedRoomId) return false;
        store.liveAlertRooms[key] = normalizedRoomId;
        return true;
    });
}

function saveAccountLiveTts(username, source) {
    updateStore(store => {
        const key = username.toLowerCase();
        if (source) store.liveTtsSources[key] = source;
        else delete store.liveTtsSources[key];
    });
}

function recordDailyUsage(username, date) {
    const key = username.toLowerCase();
    if (readStore().dailyUsage[date]?.[key]) return false;
    return updateStore(store => {
        const users = store.dailyUsage[date] || {};
        if (users[key]) return false;
        users[key] = true;
        store.dailyUsage[date] = users;
        return true;
    });
}

function getDailyUsageCount(date) {
    return Object.keys(readStore().dailyUsage[date] || {}).length;
}

function getTikTokFreeGameStatus(playerId, date) {
    const current = readStore();
    const player = current.tiktokFreeGamePlayers[playerId];
    if (!player) return null;
    const usedMilliseconds = current.tiktokFreeGameUsage[date]?.[playerId]?.milliseconds || 0;
    const limitMinutes = player.limitMinutes ?? current.freeGameDefaultLimitMinutes;
    const limitSeconds = limitMinutes * 60;
    return {
        id: player.id,
        username: player.username,
        displayName: player.displayName,
        banned: player.banned,
        limitMinutes,
        usedSeconds: Math.floor(usedMilliseconds / 1000),
        remainingSeconds: Math.max(0, limitSeconds - Math.ceil(usedMilliseconds / 1000)),
        allowed: !player.banned && usedMilliseconds < limitMinutes * 60_000
    };
}

function listTikTokFreeGamePlayers(date) {
    const current = readStore();
    const usage = current.tiktokFreeGameUsage[date] || {};
    return Object.values(current.tiktokFreeGamePlayers).map(player => ({
        ...player,
        usedSeconds: Math.floor((usage[player.id]?.milliseconds || 0) / 1000)
    })).sort((first, second) =>
        first.username.localeCompare(second.username, 'fr', { sensitivity: 'base' })
    );
}

function upsertTikTokFreeGamePlayer(profile) {
    const { id, username, displayName } = profile;
    if (!/^[a-f0-9]{64}$/.test(id) ||
        typeof username !== 'string' || !/^[a-zA-Z0-9._]{1,32}$/.test(username) ||
        typeof displayName !== 'string' || !displayName.trim() || displayName.length > 80) {
        throw new Error('Profil TikTok de jeu gratuit invalide.');
    }
    return updateStore(current => {
        const existing = current.tiktokFreeGamePlayers[id];
        const player = {
            id,
            username,
            displayName: displayName.trim(),
            banned: existing?.banned === true,
            limitMinutes: existing?.limitMinutes ?? null,
            updatedAt: new Date().toISOString()
        };
        current.tiktokFreeGamePlayers[id] = player;
        return { ...player };
    });
}

function setTikTokFreeGamePlayerAccess(playerId, { banned, limitMinutes }) {
    if (!/^[a-f0-9]{64}$/.test(playerId) || typeof banned !== 'boolean' ||
        (limitMinutes !== null &&
            (!Number.isSafeInteger(limitMinutes) || limitMinutes < 1 || limitMinutes > 1440))) {
        throw new Error('Réglages d’accès TikTok aux jeux gratuits invalides.');
    }
    return updateStore(current => {
        const player = current.tiktokFreeGamePlayers[playerId];
        if (!player) return false;
        player.banned = banned;
        player.limitMinutes = limitMinutes;
        player.updatedAt = new Date().toISOString();
        return true;
    });
}

function getFreeGameDefaultLimitMinutes() {
    return readStore().freeGameDefaultLimitMinutes;
}

function setFreeGameDefaultLimitMinutes(limitMinutes) {
    if (!Number.isSafeInteger(limitMinutes) || limitMinutes < 1 || limitMinutes > 1440) {
        throw new Error('La limite quotidienne par défaut doit être comprise entre 1 et 1 440 minutes.');
    }
    updateStore(current => {
        current.freeGameDefaultLimitMinutes = limitMinutes;
    });
}

function recordTikTokFreeGameHeartbeat(playerId, date, now, active) {
    if (!/^[a-f0-9]{64}$/.test(playerId) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isSafeInteger(now) || now < 0 || typeof active !== 'boolean') {
        throw new Error('Signal de temps de jeu TikTok invalide.');
    }
    return updateStore(current => {
        const player = current.tiktokFreeGamePlayers[playerId];
        if (!player) return null;
        const players = current.tiktokFreeGameUsage[date] || {};
        const usage = players[playerId] || { milliseconds: 0, lastHeartbeatAt: null };
        const limitMilliseconds = (player.limitMinutes ?? current.freeGameDefaultLimitMinutes) * 60_000;
        if (!player.banned && active && usage.lastHeartbeatAt !== null) {
            const elapsed = now - usage.lastHeartbeatAt;
            if (elapsed >= 0 && elapsed <= 60_000) {
                usage.milliseconds = Math.min(
                    limitMilliseconds,
                    usage.milliseconds + Math.min(elapsed, 30_000)
                );
            }
        }
        usage.lastHeartbeatAt = active ? now : null;
        players[playerId] = usage;
        current.tiktokFreeGameUsage[date] = players;
        const cutoff = new Date(now - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        for (const oldDate of Object.keys(current.tiktokFreeGameUsage)) {
            if (oldDate < cutoff) delete current.tiktokFreeGameUsage[oldDate];
        }
        const usedSeconds = Math.floor(usage.milliseconds / 1000);
        const remainingSeconds = Math.max(0, Math.ceil((limitMilliseconds - usage.milliseconds) / 1000));
        return {
            id: player.id,
            username: player.username,
            displayName: player.displayName,
            banned: player.banned,
            limitMinutes: player.limitMinutes ?? current.freeGameDefaultLimitMinutes,
            usedSeconds,
            remainingSeconds,
            allowed: !player.banned && usage.milliseconds < limitMilliseconds
        };
    });
}

function getAccountBySubscription(subscriptionId) {
    const store = readStore();
    return Object.entries(store.users).find(([, account]) =>
        account.subscriptionId === subscriptionId
    ) || null;
}

function saveAccount(username, account) {
    updateStore(store => {
        store.users[username.toLowerCase()] = account;
    });
}

function createManualAccount(username, account) {
    return updateStore(store => {
        const key = username.toLowerCase();
        if (store.users[key]) return false;

        store.users[key] = account;
        store.gameAccess[key] = null;
        delete store.serviceAccess[key];
        delete store.serviceRevocations[key];
        delete store.revokedTtsLinks[key];
        delete store.revokedUsers[key];
        delete store.removedUsers[key];
        return true;
    });
}

function grantManualAccess(username, durationDays, now = new Date()) {
    if (!Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 3650 ||
        !(now instanceof Date) || !Number.isFinite(now.getTime())) return null;

    return updateStore(store => {
        const key = username.toLowerCase();
        const account = store.users[key];
        if (!account) return null;

        const currentExpiry = account.accessMode === 'MANUAL'
            ? Date.parse(account.accessExpiresAt || '')
            : NaN;
        const renewalStartsAt = Number.isFinite(currentExpiry) && currentExpiry > now.getTime()
            ? currentExpiry
            : now.getTime();
        const accessExpiresAt = new Date(
            renewalStartsAt + durationDays * 24 * 60 * 60 * 1000
        ).toISOString();
        account.accessMode = 'MANUAL';
        account.accessExpiresAt = accessExpiresAt;
        account.durationDays = durationDays;
        account.updatedAt = now.toISOString();
        delete store.removedUsers[key];
        delete store.revokedUsers[key];
        delete store.revokedTtsLinks[key];

        return { durationDays, accessExpiresAt };
    });
}

function hasAccounts() {
    return Object.keys(readStore().users).length > 0;
}

function listGames() {
    return Object.values(readStore().games);
}

function getGameCatalogData(staticGameIds, username = '') {
    const store = readStore();
    const games = Object.values(store.games);
    const gameImages = {};
    const metadata = {};
    for (const gameId of staticGameIds) {
        const game = store.games[gameId];
        const image = game?.imageUrl || game?.image;
        if (image) gameImages[gameId] = image;
        if (game && !game.uploaded && (game.title || game.description)) {
            metadata[gameId] = {
                title: game.title,
                description: game.description
            };
        }
    }
    const gameAccess = username
        ? store.gameAccess[username.toLowerCase()]
        : null;
    return {
        games,
        hiddenGames: Object.keys(store.hiddenGames),
        gameImages,
        metadata,
        homepageNotice: store.homepageNotice,
        paypalLink: store.paypalLink,
        creatorGameAccess: Array.isArray(gameAccess) ? gameAccess : null
    };
}

function saveGame(game) {
    updateStore(store => {
        store.games[game.id] = game;
    });
}

function getGameImage(gameId) {
    const game = readStore().games[gameId];
    return game?.imageUrl || game?.image || null;
}

function saveGameImage(gameId, image) {
    const previousImage = updateStore(store => {
        store.games[gameId] ||= { id: gameId, uploaded: false };
        const previous = store.games[gameId].image || null;
        store.games[gameId].image = image;
        delete store.games[gameId].imageUrl;
        delete store.games[gameId].cloudinaryPublicId;
        store.games[gameId].updatedAt = new Date().toISOString();
        return previous;
    });
    return previousImage;
}

function saveCloudinaryGameImage(gameId, image) {
    updateStore(store => {
        store.games[gameId] ||= { id: gameId, uploaded: false };
        store.games[gameId].imageUrl = image.url;
        store.games[gameId].cloudinaryPublicId = image.publicId;
        store.games[gameId].updatedAt = new Date().toISOString();
    });
}

function saveGameMetadata(gameId, metadata) {
    updateStore(store => {
        store.games[gameId] = {
            ...(store.games[gameId] || { id: gameId, uploaded: false }),
            ...metadata,
            updatedAt: new Date().toISOString()
        };
    });
}

function setGameHidden(gameId, hidden) {
    updateStore(store => {
        if (hidden) store.hiddenGames[gameId] = true;
        else delete store.hiddenGames[gameId];
    });
}

function getHiddenGames() {
    return Object.keys(readStore().hiddenGames);
}

function getHomepageNotice() {
    return readStore().homepageNotice;
}

function saveHomepageNotice(settings) {
    updateStore(store => {
        store.homepageNotice = settings;
    });
}

function getPaypalLink() {
    return readStore().paypalLink;
}

function savePaypalLink(url) {
    updateStore(store => {
        store.paypalLink = url;
    });
}

function getLiveTtsSource() {
    return readStore().liveTtsSource;
}

function saveLiveTtsSource(source) {
    updateStore(store => {
        store.liveTtsSource = source;
    });
}

function deleteGame(gameId) {
    return updateStore(store => {
        const game = store.games[gameId];
        if (!game || !game.uploaded) return null;
        delete store.games[gameId];
        delete store.hiddenGames[gameId];
        for (const [username, allowedGameIds] of Object.entries(store.gameAccess)) {
            store.gameAccess[username] = allowedGameIds.filter(id => id !== gameId);
        }
        for (const [username, favoriteGameIds] of Object.entries(store.gameFavorites)) {
            const remainingGameIds = favoriteGameIds.filter(id => id !== gameId);
            if (remainingGameIds.length) store.gameFavorites[username] = remainingGameIds;
            else delete store.gameFavorites[username];
        }
        return game;
    });
}

function getGameFilesDirectory() {
    return gameFilesDirectory;
}

function getDataDirectory() {
    return path.dirname(storeFile);
}

function getCheckout(checkoutId) {
    const store = readStore();
    return store.checkouts[checkoutId] || null;
}

function reserveCheckout(checkoutId, checkout) {
    return updateStore(store => {
        for (const [id, item] of Object.entries(store.checkouts)) {
            if (item.expiresAt <= Date.now()) delete store.checkouts[id];
        }
        const usernameAlreadyReserved = Object.values(store.checkouts).some(item =>
            item.username === checkout.username
        );
        if (store.users[checkout.username] || usernameAlreadyReserved) return false;
        store.checkouts[checkoutId] = checkout;
        return true;
    });
}

function deleteCheckout(checkoutId) {
    updateStore(store => {
        delete store.checkouts[checkoutId];
    });
}

function getPlans(mode) {
    const store = readStore();
    return store.plans.mode === mode ? store.plans : null;
}

function savePlans(plans) {
    updateStore(store => {
        store.plans = plans;
    });
}

function setSubscriptionStatus(subscriptionId, status, updates = {}) {
    return updateStore(store => {
        const entry = Object.entries(store.users).find(([, account]) =>
            account.subscriptionId === subscriptionId
        );
        if (!entry) return false;
        entry[1].status = status;
        if (updates.lastPaymentAt) entry[1].lastPaymentAt = updates.lastPaymentAt;
        entry[1].updatedAt = new Date().toISOString();
        return true;
    });
}

// Crédite des étoiles gagnées dans un jeu (récupérées dans le navigateur de l'admin), même si le joueur n'est pas en live.
// Avec `absolute`, amount est le total gagné dans ce jeu : seul l'écart avec ce que le serveur a déjà reçu est crédité.
function creditBrowserStars({ username, amount, gameId, transactionId, absolute = false, owner }) {
    const ownerKey = normalizeWalletOwner(owner);
    const handle = String(username || '').trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9._]{1,32}$/.test(handle)) return { applied: false, skipped: true };
    let player = resolveTikTokPlayer(handle);
    if (!player) player = upsertTikTokPlayer({ uniqueId: handle, username: handle });
    if (absolute) {
        const known = Object.values(readStore().tiktokStarTransactions).reduce((sum, transaction) =>
            normalizeWalletOwner(transaction.owner) === ownerKey &&
            transaction.playerId === player.id && transaction.gameId === gameId &&
            transaction.reason === 'game-reward' && transaction.delta > 0 ? sum + transaction.delta : sum, 0);
        amount -= known;
        if (amount < 1) return { applied: false, duplicate: true, skipped: false };
    }
    const result = applyTikTokStarTransaction({
        transactionId,
        playerId: player.id,
        delta: amount,
        gameId,
        reason: 'game-reward',
        owner: ownerKey
    });
    return { applied: result.applied, duplicate: result.duplicate, skipped: false };
}

module.exports = {
    ADMIN_WALLET_OWNER,
    getWalletBalance,
    storeFile,
    creditBrowserStars,
    deleteCheckout,
    deleteGame,
    getAccount,
    getSessionData,
    applyTikTokStarTransaction,
    getTikTokStarSummaryForAccount,
    importTikTokStarLeaderboard,
    listTikTokStarLeaderboard,
    getAccountLiveTts,
    isAccountTtsLinkRevoked,
    getAccountBySubscription,
    getCheckout,
    getCreatorGameAccess,
    grantGameAccessToExistingCreators,
    lockCreatorGamesOnce,
    getCreatorSettings,
    getAdminDashboardLayout,
    getCreatorServiceAccess,
    getDailyUsageCount,
    getFreeGameDefaultLimitMinutes,
    getGameFilesDirectory,
    getDataDirectory,
    listLiveAlertPushSubscriptions,
    getTikTokAvatarPath,
    getGameImage,
    getGameCatalogData,
    getGameFavorites,
    getHiddenGames,
    getHomepageNotice,
    getPaypalLink,
    getLiveTtsSource,
    isUserRevoked,
    isCreatorRemoved,
    restoreCreatorAccess,
    isCreatorServiceEnabled,
    isCreatorGameAllowed,
    listGames,
    listAccounts,
    listGameFavorites,
    listTikTokPlayers,
    listTikTokFreeGamePlayers,
    listAccountLiveTtsSources,
    getPlans,
    resolveTikTokPlayer,
    hasAccounts,
    saveGame,
    saveGameImage,
    saveCloudinaryGameImage,
    saveGameMetadata,
    saveLiveAlertPushSubscription,
    saveHomepageNotice,
    savePaypalLink,
    saveLiveTtsSource,
    saveAccountLiveTts,
    saveTikTokAvatar,
    setAccountTtsLinkRevoked,
    saveAdminDashboardLayout,
    recordDailyUsage,
    recordTikTokFreeGameHeartbeat,
    setGameFavorite,
    setGameHidden,
    setCreatorRoom,
    setCreatorRoomRevoked,
    setCreatorTiktokUsername,
    setCreatorSettingsLocked,
    getCreatorAvatarOverlaySettings,
    setCreatorAvatarOverlaySettings,
    getCreatorAvatarOverlayOwner,
    setCreatorArcadeBigGiftOverlayEnabled,
    setCreatorArcadeTreasureChestEnabled,
    setCreatorTreasureLayoutEditing,
    setCreatorTreasureOverlaySettings,
    resetCreatorTreasureGifts,
    getCreatorTreasureOverlayOwner,
    setCreatorTreasureLayout,
    setCreatorProgressOverlaySettings,
    markLiveAlertRoom,
    removeLiveAlertPushSubscription,
    setCreatorGameAccess,
    setCreatorServiceAccess,
    setUserRevoked,
    getTikTokFreeGameStatus,
    upsertTikTokFreeGamePlayer,
    closeCreatorRoom,
    removeCreator,
    saveAccount,
    setFreeGameDefaultLimitMinutes,
    setTikTokFreeGamePlayerAccess,
    createManualAccount,
    grantManualAccess,
    reserveCheckout,
    savePlans,
    setSubscriptionStatus,
    upsertTikTokPlayer
};
