const { TikTokLiveConnection } = require('tiktok-live-connector');
const getCachedAvatar = require('./tiktok-avatar-cache');

const MAX_AVATAR_BYTES = 512 * 1024;
const FAN_CLUB_LEVEL_UP_BARRAGE_TYPE = 10;
const WEBSOCKET_IDLE_TIMEOUT_MS = 90_000;
const WEBSOCKET_WATCHDOG_INTERVAL_MS = 30_000;

function getAvatarUrls(user) {
    const candidates = [
        user?.avatarLarge,
        user?.avatarMedium,
        user?.avatarThumb,
        user?.avatar_large,
        user?.avatar_medium,
        user?.avatar_thumb,
        user?.profilePictureUrl,
        user?.profilePictureUrls,
        user?.profile_pic_url,
        user?.profilePicture,
        user?.userDetails?.profilePictureUrls
    ];
    const urls = candidates.flatMap(avatar => {
        if (typeof avatar === 'string') return [avatar];
        if (Array.isArray(avatar)) return avatar;
        if (!avatar || typeof avatar !== 'object') return [];
        const list = avatar.urlList ?? avatar.url_list;
        return [...(Array.isArray(list) ? list : []), avatar.url, avatar.profilePictureUrl];
    });
    return [...new Set(urls.filter(url =>
        typeof url === 'string' && /^https?:\/\//i.test(url)
    ))];
}

function getTikTokProfileAvatarUrl(roomInfo) {
    const owner = roomInfo?.owner || roomInfo?.data?.owner;
    return getAvatarUrls(owner).find(value => {
        try {
            const url = new URL(value);
            return url.protocol === 'https:' &&
                /(^|\.)tiktokcdn(?:-[a-z0-9-]+)?\.com$/i.test(url.hostname);
        } catch {
            return false;
        }
    }) || null;
}

function getTikTokIdentity(user) {
    const username = String(user?.displayId || user?.nickname || '');
    const uniqueId = String(user?.uniqueId || user?.displayId || '');
    const rawUserId = user?.userId ?? user?.uid ?? user?.id;
    return {
        userId: rawUserId === undefined || rawUserId === null ? '' : String(rawUserId),
        uniqueId,
        username,
        nickname: String(user?.nickname || ''),
        avatarUrls: getAvatarUrls(user)
    };
}

function getTeamMemberLevel(user) {
    const badgeLevel = Array.isArray(user?.userBadges)
        ? user.userBadges.find(badge => Number(badge?.badgeSceneType) === 10)?.level
        : undefined;
    const level = Number(user?.teamMemberLevel ?? user?.userAttributes?.teamMemberLevel ?? badgeLevel);
    return Number.isSafeInteger(level) && level > 0 ? level : null;
}

function getTikTokGiftImageUrl(gift) {
    const candidates = [
        gift.giftImageUrl,
        gift.giftPictureUrl,
        gift.imageUrl,
        gift.giftDetails?.giftPictureUrl,
        gift.giftDetails?.giftImageUrl,
        gift.giftDetails?.giftImage?.urlList,
        gift.giftDetails?.giftImage?.url_list,
        gift.giftDetails?.image?.urlList,
        gift.giftDetails?.image?.url_list,
        gift.gift?.giftPictureUrl,
        gift.gift?.giftImageUrl,
        gift.gift?.giftImage?.urlList,
        gift.gift?.giftImage?.url_list,
        gift.gift?.imageUrl,
        gift.gift?.image?.urlList,
        gift.gift?.image?.url_list,
        gift.giftDetails?.giftImage?.url_list,
        gift.giftImage?.urlList,
        gift.giftImage?.url_list,
        gift.image?.urlList,
        gift.image?.url_list
    ];
    for (const value of candidates.flat(Infinity)) {
        if (typeof value !== 'string' || value.length > 2048) continue;
        try {
            const url = new URL(value);
            if (url.protocol === 'https:') return url.href;
        } catch {
            continue;
        }
    }
    return '';
}

async function fetchAvailableGifts(connection, roomId) {
    const webClient = connection.webClient;
    // The public gift-list endpoint works unsigned, avoiding EulerStream's paid signer.
    const response = await webClient.getJsonObjectFromWebcastApi('gift/list/', {
        ...webClient.clientParams,
        room_id: roomId
    }, false);
    const statusCode = Number(response?.statusCode);
    if (Number.isFinite(statusCode) && statusCode !== 0) {
        throw new Error(`L’API des cadeaux TikTok a répondu avec le code ${statusCode}.`);
    }
    if (!Array.isArray(response?.data?.gifts)) {
        throw new Error('Réponse invalide de l’API des cadeaux TikTok.');
    }
    return response.data.gifts;
}

async function getAvatarData(user, cache) {
    const avatarUrls = getAvatarUrls(user);
    try {
        const avatarDataUri = await Promise.any(avatarUrls.map(async url => {
            const imageRequest = getCachedAvatar(cache, url, async () => {
                const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
                if (!response.ok || !(response.headers.get('content-type') || '')
                    .toLowerCase().startsWith('image/')) return null;
                const contentType = response.headers.get('content-type');
                const length = Number(response.headers.get('content-length'));
                if (Number.isFinite(length) && length > MAX_AVATAR_BYTES) return null;
                const image = Buffer.from(await response.arrayBuffer());
                if (!image.length || image.length > MAX_AVATAR_BYTES) return null;
                return `data:${contentType.split(';', 1)[0]};base64,${image.toString('base64')}`;
            }, 2);
            if (cache.size > 32) cache.delete(cache.keys().next().value);
            return imageRequest;
        }));
        return { avatarDataUri, avatarUrls };
    } catch (error) {
        console.warn('Impossible de récupérer une photo de profil TikTok :', error.message);
        return { avatarDataUri: null, avatarUrls };
    }
}

function createTikTokSession(sendToClients, username, onRoomState = () => {}, { diagnostics = false } = {}) {
    const connection = new TikTokLiveConnection(username, {});
    const accountKey = String(username || '').trim().replace(/^@/, '').toLocaleLowerCase();
    const monitoredAccountKey = String(
        process.env.LIVE_TIKTOK_MONITOR_USERNAME || 'cityhunter698'
    ).trim().replace(/^@/, '').toLocaleLowerCase();
    const accountDiagnosticsEnabled = diagnostics && (
        process.env.LIVE_TIKTOK_DIAGNOSTICS === 'true' ||
        accountKey === monitoredAccountKey
    );
    const processedGiftMessageIds = new Set();
    const processedFollowMessageIds = new Set();
    const processedShareMessageIds = new Set();
    const teamMemberLevels = new Map();
    const notifiedTeamMemberLevels = new Map();
    const avatarLookupTimes = new Map();
    const avatarCache = new Map();
    const logDiagnostic = (event, details) => {
        if (accountDiagnosticsEnabled) {
            console.info(`[TikTok diagnostic] ${event} ${JSON.stringify(details)}`);
        }
    };
    let active = true;
    let connecting = false;
    let retryTimer = null;
    let watchdogTimer = null;
    let lastWebSocketDataAt = 0;
    let streamEnded = false;
    let recoveryInProgress = false;
    let liveMatchActive = false;
    let currentRoomId = '';

    const send = message => {
        if (active) sendToClients(message);
    };

    connection.on('websocketConnected', () => {
        streamEnded = false;
        lastWebSocketDataAt = Date.now();
    });

    connection.on('websocketData', () => {
        lastWebSocketDataAt = Date.now();
    });

    connection.on('error', error => {
        logDiagnostic('erreur-transport', {
            account: username,
            errorType: String(error?.exception?.name || error?.name || 'Error'),
            timestamp: new Date().toISOString()
        });
        if (error?.info === 'WebSocket Error after connecting') {
            disconnectAndReconnect(
                `Connexion TikTok interrompue · reconnexion automatique en cours · @${username}`
            );
        }
    });

    const emitTeamMemberLevelUp = (user, teamMemberKey, teamMemberLevel, messageId, sentAt) => {
        const notifiedLevel = notifiedTeamMemberLevels.get(teamMemberKey) || 0;
        if (teamMemberLevel <= notifiedLevel) return false;
        notifiedTeamMemberLevels.set(teamMemberKey, teamMemberLevel);
        const identity = getTikTokIdentity(user);
        const levelMessageId = messageId
            ? `${messageId}:level:${teamMemberLevel}`
            : `${teamMemberKey}:level:${teamMemberLevel}:${sentAt}`;
        send({
            type: 'level-up',
            sourceTikTokUsername: username,
            levelUp: {
                messageId: levelMessageId,
                ...identity,
                teamMemberLevel
            }
        });
        logDiagnostic('niveau-fan-club', {
            account: username,
            level: teamMemberLevel,
            result: 'transmis',
            timestamp: new Date().toISOString()
        });
        if (notifiedTeamMemberLevels.size > 10000) {
            notifiedTeamMemberLevels.delete(notifiedTeamMemberLevels.keys().next().value);
        }
        return true;
    };

    const trackTeamMemberLevel = (user, messageId, sentAt, reportedLevel, explicitUpgrade = false) => {
        const reported = Number(reportedLevel);
        const teamMemberLevel = Number.isSafeInteger(reported) && reported > 0
            ? reported
            : getTeamMemberLevel(user);
        const identity = getTikTokIdentity(user);
        const teamMemberKey = String(identity.userId || identity.uniqueId || identity.username)
            .trim().toLocaleLowerCase();
        if (!teamMemberKey) return 'identite-absente';
        if (teamMemberLevel === null) return 'niveau-absent';
        const previousLevel = teamMemberLevels.get(teamMemberKey);
        if (previousLevel === undefined || teamMemberLevel > previousLevel) {
            teamMemberLevels.set(teamMemberKey, teamMemberLevel);
        }
        if (explicitUpgrade || (previousLevel !== undefined && teamMemberLevel > previousLevel)) {
            return emitTeamMemberLevelUp(user, teamMemberKey, teamMemberLevel, messageId, sentAt)
                ? 'transmis'
                : 'deja-signale';
        }
        if (teamMemberLevels.size > 10000) {
            teamMemberLevels.delete(teamMemberLevels.keys().next().value);
        }
        return 'reference';
    };

    const scheduleReconnect = () => {
        if (!active || retryTimer) return;
        retryTimer = setTimeout(() => {
            retryTimer = null;
            connect();
        }, 30_000);
        retryTimer.unref?.();
    };

    const disconnectAndReconnect = statusMessage => {
        if (!active || recoveryInProgress) return;
        recoveryInProgress = true;
        lastWebSocketDataAt = 0;
        send({ type: 'STATUS', message: statusMessage });
        connection.disconnect()
            .catch(error => {
                console.warn(`Reconnexion du flux TikTok impossible pour @${username} :`, error.message);
            })
            .finally(() => {
                recoveryInProgress = false;
                scheduleReconnect();
            });
    };

    watchdogTimer = setInterval(() => {
        if (!active || connecting || streamEnded || recoveryInProgress || !lastWebSocketDataAt) return;
        const inactiveMs = Date.now() - lastWebSocketDataAt;
        if (inactiveMs < WEBSOCKET_IDLE_TIMEOUT_MS) return;

        logDiagnostic('connexion', {
            account: username,
            state: 'flux-inactif',
            inactiveMs,
            timestamp: new Date().toISOString()
        });
        disconnectAndReconnect(`Flux TikTok silencieux · reconnexion en cours · @${username}`);
    }, WEBSOCKET_WATCHDOG_INTERVAL_MS);
    watchdogTimer.unref?.();

    connection.on('linkMicBattle', battle => {
        const action = Number(battle.action);
        if (action === 4 || action === 7) liveMatchActive = true;
        else if ([3, 5, 6, 11].includes(action)) liveMatchActive = false;
    });

    connection.on('streamEnd', event => {
        if (!active || streamEnded) return;
        liveMatchActive = false;
        streamEnded = true;
        lastWebSocketDataAt = 0;
        teamMemberLevels.clear();
        notifiedTeamMemberLevels.clear();
        currentRoomId = '';
        send({ type: 'STATUS', message: `Direct TikTok terminé · @${username}` });
        send({
            type: 'LIVE_END',
            action: Number(event?.action) || null
        });
        onRoomState({ connected: false, roomId: null, avatarUrl: null });
        connection.disconnect()
            .catch(error => {
                console.warn(`Impossible de fermer l’ancien flux TikTok pour @${username} :`, error.message);
            })
            .finally(scheduleReconnect);
    });

    connection.on('gift', async gift => {
        const receivedAt = Date.now();
        const providerTimestamp = Number(gift.common?.createTime);
        const sentAt = Number.isSafeInteger(providerTimestamp)
            ? providerTimestamp < 1_000_000_000_000 ? providerTimestamp * 1000 : providerTimestamp
            : receivedAt;
        const rawGiftId = gift.giftId ?? gift.gift?.id;
        const parsedGiftId = Number(rawGiftId);
        const giftId = Number.isSafeInteger(parsedGiftId) ? parsedGiftId : null;
        const giftName = String(
            gift.gift?.name ||
            gift.extendedGiftInfo?.name ||
            gift.giftDetails?.name ||
            ''
        );
        const giftType = Number(
            gift.giftDetails?.giftType ??
            gift.giftType ??
            gift.gift?.gift_type ??
            gift.gift?.giftType ??
            gift.gift?.type
        );
        const repeatEnd = gift.repeatEnd === true ||
            Number(gift.repeatEnd ?? gift.gift?.repeat_end ?? gift.gift?.repeatEnd) === 1;
        const messageId = String(gift.common?.msgId ?? '');

        const coinValue = Number(
            gift.coinValue ??
            gift.diamondCount ??
            gift.giftDetails?.diamondCount ??
            gift.gift?.diamondCount ??
            gift.extendedGiftInfo?.diamondCount
        );
        const repeatCount = Math.max(
            1,
            Math.floor(Number(gift.repeatCount ?? gift.gift?.repeat_count ?? gift.gift?.repeatCount) || 1)
        );
        const appliedRepeatCount = giftType === 1 ? repeatCount : 1;
        const coinCount = Math.floor(coinValue * appliedRepeatCount);
        const diagnosticDetails = {
            account: username,
            giftId,
            giftName,
            giftType,
            repeatEnd,
            repeatCount,
            coinCount,
            timestamp: new Date().toISOString()
        };
        if (giftType === 1 && !repeatEnd) {
            trackTeamMemberLevel(gift.user, messageId, sentAt);
            logDiagnostic('cadeau', { ...diagnosticDetails, result: 'combo-incomplet' });
            return;
        }
        if (!Number.isSafeInteger(coinCount) || coinCount < 1) {
            logDiagnostic('cadeau', { ...diagnosticDetails, result: 'valeur-invalide' });
            return;
        }

        if (messageId && processedGiftMessageIds.has(messageId)) {
            logDiagnostic('cadeau', { ...diagnosticDetails, result: 'doublon' });
            return;
        }
        if (messageId) {
            processedGiftMessageIds.add(messageId);
            if (processedGiftMessageIds.size > 5000) {
                processedGiftMessageIds.delete(processedGiftMessageIds.values().next().value);
            }
        }

        const identity = getTikTokIdentity(gift.user);
        const { avatarDataUri } = await getAvatarData(gift.user, avatarCache);
        logDiagnostic('cadeau', {
            ...diagnosticDetails,
            result: avatarDataUri ? 'transmis-avec-avatar' : 'transmis-sans-avatar'
        });
        send({
            type: 'gift',
            gift: {
                messageId,
                sentAt,
                giftId: Number.isSafeInteger(giftId) ? giftId : null,
                ...identity,
                avatarDataUri,
                coinValue,
                giftType,
                repeatCount: appliedRepeatCount,
                coinCount,
                liveMatchActive,
                giftName,
                giftImageUrl: getTikTokGiftImageUrl(gift)
            }
        });
        trackTeamMemberLevel(gift.user, messageId, sentAt);
    });

    connection.on('member', message => {
        const providerTimestamp = Number(message?.common?.createTime ?? message?.createTime);
        const sentAt = Number.isSafeInteger(providerTimestamp)
            ? providerTimestamp < 1_000_000_000_000 ? providerTimestamp * 1000 : providerTimestamp
            : Date.now();
        const messageId = String(message?.common?.msgId ?? message?.msgId ?? '');
        trackTeamMemberLevel(message?.user || message, messageId, sentAt);
    });

    connection.on('barrage', message => {
        const msgType = Number(message?.msgType);
        const fansLevel = message?.fansLevelParam;
        const reportedLevel = Number(fansLevel?.currentGrade);
        const hasReportedLevel = Number.isSafeInteger(reportedLevel) && reportedLevel > 0;
        if (msgType !== FAN_CLUB_LEVEL_UP_BARRAGE_TYPE && !fansLevel && !hasReportedLevel) return;
        const providerTimestamp = Number(message?.common?.createTime ?? message?.createTime);
        const sentAt = Number.isSafeInteger(providerTimestamp)
            ? providerTimestamp < 1_000_000_000_000 ? providerTimestamp * 1000 : providerTimestamp
            : Date.now();
        const messageId = String(message?.common?.msgId ?? message?.msgId ?? '');
        const user = fansLevel?.user || message?.user || message;
        const result = trackTeamMemberLevel(
            user,
            messageId,
            sentAt,
            reportedLevel,
            true
        );
        logDiagnostic('barrage-niveau-fan', {
            account: username,
            msgType: Number.isFinite(msgType) ? msgType : null,
            level: hasReportedLevel ? reportedLevel : null,
            hasUser: Boolean(fansLevel?.user || message?.user),
            result,
            timestamp: new Date().toISOString()
        });
    });

    connection.on('chat', message => {
        const identity = getTikTokIdentity(message.user);
        const username = identity.username;
        send({
            type: 'comment',
            commentData: {
                ...identity,
                messageId: String(message.common?.msgId || ''),
                comment: message.comment || message.content || ''
            }
        });
        logDiagnostic('commentaire', {
            account: username,
            result: 'transmis',
            timestamp: new Date().toISOString()
        });

        const viewerKey = String(identity.userId || identity.uniqueId || username).toLocaleLowerCase();
        const lastLookup = avatarLookupTimes.get(viewerKey) || 0;
        if (!viewerKey || Date.now() - lastLookup < 60000) return;
        avatarLookupTimes.set(viewerKey, Date.now());
        if (avatarLookupTimes.size > 500) {
            avatarLookupTimes.delete(avatarLookupTimes.keys().next().value);
        }

        getAvatarData(message.user, avatarCache).then(({ avatarDataUri }) => {
            if (avatarDataUri) send({ type: 'viewer', viewer: { ...identity, avatarDataUri } });
        }).catch(error => {
            console.warn(`Impossible de charger l’avatar TikTok de ${username || 'un spectateur'} :`, error);
        });
    });

    const rememberSocialMessage = (seen, message) => {
        const messageId = String(message.common?.msgId || '');
        if (!messageId) return true;
        if (seen.has(messageId)) return false;
        seen.add(messageId);
        if (seen.size > 5000) seen.delete(seen.values().next().value);
        return true;
    };

    const handleShare = message => {
        if (!rememberSocialMessage(processedShareMessageIds, message)) return;
        const identity = getTikTokIdentity(message.user);
        send({
            type: 'share',
            shareData: {
                messageId: String(message.common?.msgId || ''),
                username: identity.uniqueId || identity.username,
                nickname: identity.nickname
            }
        });
    };

    connection.on('share', handleShare);

    const handleFollow = message => {
        if (!rememberSocialMessage(processedFollowMessageIds, message)) return;
        const identity = getTikTokIdentity(message.user);
        send({
            type: 'follow',
            followData: {
                messageId: String(message.common?.msgId || ''),
                username: identity.uniqueId || identity.username,
                nickname: identity.nickname
            }
        });
    };

    connection.on('follow', handleFollow);
    connection.on('social', message => {
        const socialText = [
            message.common?.displayText?.key,
            message.displayType,
            message.action
        ].filter(value => typeof value === 'string').join(' ').toLocaleLowerCase();
        const hasShareMetadata = Number(message.shareType) > 0 ||
            Boolean(String(message.shareTarget || '').trim());
        if (socialText.includes('share') || hasShareMetadata) handleShare(message);
        else handleFollow(message);
    });

    connection.on('subNotify', message => {
        const identity = getTikTokIdentity(message.user);
        send({
            type: 'subscribe',
            subscribeData: { username: identity.uniqueId || identity.username, nickname: identity.nickname }
        });
    });

    connection.on('roomUser', message => {
        const viewerCount = Number(message.viewerCount);
        if (!Number.isSafeInteger(viewerCount) || viewerCount < 0) return;
        send({ type: 'viewerCount', viewerCount });
        logDiagnostic('spectateurs', {
            account: username,
            viewerCount,
            result: 'transmis',
            timestamp: new Date().toISOString()
        });
    });

    connection.on('like', async message => {
        const likeCount = Math.floor(Number(message.likeCount ?? message.count) || 0);
        if (likeCount < 1) {
            logDiagnostic('like', {
                account: username,
                result: 'valeur-invalide',
                timestamp: new Date().toISOString()
            });
            return;
        }
        const identity = getTikTokIdentity(message.user);
        let avatarDataUri = null;
        try {
            ({ avatarDataUri } = await getAvatarData(message.user, avatarCache));
        } catch (error) {
            console.warn(`Impossible de charger l’avatar TikTok de ${identity.username || 'un spectateur'} :`, error);
        }
        send({
            type: 'like',
            likeData: {
                messageId: String(message.common?.msgId || ''),
                userId: identity.userId,
                username: identity.uniqueId || identity.username,
                uniqueId: identity.uniqueId || identity.username,
                nickname: identity.nickname,
                likeCount,
                avatarDataUri,
                avatarUrls: identity.avatarUrls
            }
        });
        logDiagnostic('like', {
            account: username,
            likeCount,
            result: 'transmis',
            timestamp: new Date().toISOString()
        });
    });

    connection.on('disconnected', () => {
        liveMatchActive = false;
        lastWebSocketDataAt = 0;
        currentRoomId = '';
        logDiagnostic('connexion', {
            account: username,
            state: 'interrompue',
            timestamp: new Date().toISOString()
        });
        onRoomState({ connected: false, roomId: null, avatarUrl: null });
        send({ type: 'STATUS', message: `Connexion TikTok interrompue · @${username}` });
        scheduleReconnect();
    });

    async function refreshAvailableGifts(roomId = currentRoomId) {
        if (!active || !roomId) return null;
        const availableGifts = await fetchAvailableGifts(connection, roomId);
        if (!active) return null;
        const gifts = availableGifts.slice(0, 2000).flatMap(gift => {
            const id = Number(gift?.id);
            const name = String(gift?.name || '').trim().slice(0, 100);
            if (!Number.isSafeInteger(id) || id < 1 || !name) return [];
            const coinValue = Number(gift?.diamond_count ?? gift?.diamondCount);
            return [{
                id,
                name,
                coinValue: Number.isSafeInteger(coinValue) && coinValue >= 0 ? coinValue : null,
                imageUrl: getTikTokGiftImageUrl(gift)
            }];
        });
        send({ type: 'AVAILABLE_GIFTS', gifts });
        return gifts;
    }

    function connect() {
        if (!active || connecting) return;
        connecting = true;
        connection.connect()
            .then(state => {
                if (!active) return;
                streamEnded = false;
                lastWebSocketDataAt = Date.now();
                currentRoomId = String(state.roomId || '');
                onRoomState({
                    connected: true,
                    roomId: currentRoomId,
                    avatarUrl: getTikTokProfileAvatarUrl(state.roomInfo || connection.roomInfo)
                });
                logDiagnostic('connexion', {
                    account: username,
                    state: 'connectee',
                    roomId: currentRoomId,
                    timestamp: new Date().toISOString()
                });
                console.info(`Connecté au live TikTok @${username}. Room ID : ${state.roomId}`);
                send({ type: 'STATUS', message: `Direct TikTok connecté · @${username}` });
                refreshAvailableGifts().catch(error => {
                    if (!active) return;
                    console.warn(`Impossible de charger les cadeaux TikTok pour @${username} :`, error.message);
                    send({
                        type: 'AVAILABLE_GIFTS_ERROR',
                        message: 'Catalogue indisponible. Vérifie que le direct TikTok est en cours, puis réessaie.'
                    });
                });
            })
            .catch(error => {
                if (!active) return;
                currentRoomId = '';
                onRoomState({ connected: false, roomId: null, avatarUrl: null });
                const detail = error instanceof Error
                    ? error.message.replace(/https?:\/\/\S+/gi, '[adresse masquée]').slice(0, 180)
                    : 'Cause inconnue.';
                logDiagnostic('connexion', {
                    account: username,
                    state: 'echec',
                    error: detail || 'Cause inconnue.',
                    timestamp: new Date().toISOString()
                });
                console.error(`Erreur de connexion TikTok @${username} :`, error);
                send({ type: 'STATUS', message: `Erreur de connexion TikTok · @${username} : ${detail || 'Cause inconnue.'}` });
                scheduleReconnect();
            })
            .finally(() => {
                connecting = false;
            });
    }

    connect();

    const disconnect = async () => {
        active = false;
        currentRoomId = '';
        if (retryTimer) clearTimeout(retryTimer);
        if (watchdogTimer) clearInterval(watchdogTimer);
        try {
            await connection.disconnect();
        } catch (error) {
            console.warn(`Déconnexion TikTok impossible pour @${username} :`, error.message);
        }
    };
    disconnect.refreshAvailableGifts = () => refreshAvailableGifts();
    return disconnect;
}

module.exports = { createTikTokSession };
