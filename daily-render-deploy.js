const MINUTE_MS = 60_000;
const SEARCH_WINDOW_MS = 48 * 60 * 60 * 1000;
const parisTimeFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
});

function getNextParisTenAm(now = Date.now()) {
    const nowMs = now instanceof Date ? now.getTime() : Number(now);
    if (!Number.isFinite(nowMs)) throw new TypeError('Une date valide est requise.');

    const firstMinute = Math.floor(nowMs / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
    for (let candidate = firstMinute; candidate <= nowMs + SEARCH_WINDOW_MS; candidate += MINUTE_MS) {
        const parts = Object.fromEntries(
            parisTimeFormatter.formatToParts(candidate)
                .filter(part => part.type !== 'literal')
                .map(part => [part.type, part.value])
        );
        if (parts.hour === '10' && parts.minute === '00') return candidate;
    }
    throw new Error('Impossible de calculer le prochain déploiement quotidien.');
}

function isRenderDeployHook(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' &&
            url.hostname === 'api.render.com' &&
            /^\/deploy\/srv-[a-zA-Z0-9]+$/.test(url.pathname) &&
            Boolean(url.searchParams.get('key'));
    } catch {
        return false;
    }
}

function startDailyRenderDeploy({
    hookUrl = process.env.RENDER_DAILY_DEPLOY_HOOK,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    logger = console
} = {}) {
    if (!hookUrl) {
        logger.info('[Render auto-déploiement] Inactif : RENDER_DAILY_DEPLOY_HOOK n’est pas configuré.');
        return () => {};
    }
    if (!isRenderDeployHook(hookUrl)) {
        logger.error('[Render auto-déploiement] Hook invalide : vérifier RENDER_DAILY_DEPLOY_HOOK dans Render.');
        return () => {};
    }
    if (typeof fetchImpl !== 'function') {
        logger.error('[Render auto-déploiement] Indisponible : fetch n’est pas pris en charge par cette version de Node.');
        return () => {};
    }

    let stopped = false;
    let timer = null;

    const scheduleNext = () => {
        if (stopped) return;
        const runAt = getNextParisTenAm(now());
        const delay = Math.max(0, runAt - now());
        logger.info(`[Render auto-déploiement] Prochain déclenchement à ${new Date(runAt).toISOString()} (10 h Europe/Paris).`);
        timer = setTimer(async () => {
            timer = null;
            try {
                const response = await fetchImpl(hookUrl, {
                    method: 'POST',
                    signal: AbortSignal.timeout(30_000)
                });
                if (response.status !== 200 && response.status !== 202) {
                    throw new Error(`Le hook Render a répondu HTTP ${response.status}.`);
                }
                logger.info(`[Render auto-déploiement] Déploiement du dernier commit déclenché (HTTP ${response.status}).`);
            } catch (error) {
                logger.error('[Render auto-déploiement] Échec du déclenchement quotidien :', error.message);
            }
            scheduleNext();
        }, delay);
        timer?.unref?.();
    };

    scheduleNext();
    return () => {
        stopped = true;
        if (timer !== null) clearTimer(timer);
    };
}

module.exports = { getNextParisTenAm, startDailyRenderDeploy };
