'use strict';

const MAX_TIKTOK_GIFTS = 2000;
const LOCK_KEYS = [721940, 14];

function giftNameKey(name) {
    return String(name)
        .normalize('NFKC')
        .trim()
        .replace(/\s+/g, ' ')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLocaleLowerCase('fr-FR');
}

function compareGifts(left, right) {
    const leftValue = Number.isSafeInteger(left.coinValue) && left.coinValue >= 1
        ? left.coinValue
        : Number.MAX_SAFE_INTEGER;
    const rightValue = Number.isSafeInteger(right.coinValue) && right.coinValue >= 1
        ? right.coinValue
        : Number.MAX_SAFE_INTEGER;
    return leftValue - rightValue ||
        left.name.localeCompare(right.name, 'fr-FR', { sensitivity: 'base' }) ||
        Number(Boolean(right.imageUrl)) - Number(Boolean(left.imageUrl)) ||
        left.id - right.id;
}

function deduplicateAndSortGifts(gifts) {
    const byId = new Map();
    for (const gift of gifts) {
        const previous = byId.get(gift.id);
        byId.set(gift.id, {
            ...previous,
            ...gift,
            coinValue: gift.coinValue ?? previous?.coinValue ?? null,
            imageUrl: gift.imageUrl || previous?.imageUrl || ''
        });
    }

    const seenNames = new Set();
    return [...byId.values()].sort(compareGifts).filter(gift => {
        const key = giftNameKey(gift.name);
        if (seenNames.has(key)) return false;
        seenNames.add(key);
        return true;
    });
}

function normalizeTikTokGift(gift) {
    const rawId = gift?.id ?? gift?.giftId;
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    const name = String(gift?.name ?? gift?.giftName ?? '').trim();
    const rawCoinValue = gift?.coinValue ?? gift?.diamondCount;
    const coinValue = rawCoinValue === null || rawCoinValue === undefined || rawCoinValue === ''
        ? null
        : Number(rawCoinValue);
    const imageUrl = String(
        gift?.imageUrl ?? gift?.giftImageUrl ?? gift?.giftImageUrls?.[0] ?? ''
    ).trim();

    if (!Number.isSafeInteger(id) || id < 1 || !name || name.length > 100 ||
        (coinValue !== null && (!Number.isSafeInteger(coinValue) || coinValue < 0)) ||
        imageUrl.length > 2048) return null;

    if (imageUrl && !/^\/images-vitrine\/petit-trot-cadeaux\/[a-z0-9_.-]+\.png$/i.test(imageUrl)) {
        try {
            const parsed = new URL(imageUrl);
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
        } catch {
            return null;
        }
    }

    return { id, name, coinValue, imageUrl };
}

function normalizeCatalog(gifts, { allowEmpty = false } = {}) {
    if (!Array.isArray(gifts) || gifts.length > MAX_TIKTOK_GIFTS) {
        throw new Error('Le catalogue TikTok est invalide.');
    }
    const normalized = [];
    for (const gift of gifts) {
        const item = normalizeTikTokGift(gift);
        if (!item) throw new Error('Les informations d’un cadeau TikTok sont invalides.');
        normalized.push(item);
    }
    const deduplicated = deduplicateAndSortGifts(normalized);
    if (!allowEmpty && !deduplicated.length) {
        throw new Error('Le catalogue TikTok est vide; les données existantes sont conservées.');
    }
    return deduplicated;
}

function createTikTokGiftCatalogStore({ enabled, getPool }) {
    let schemaPromise = null;
    let cache = null;

    async function ensureTables(client) {
        if (!schemaPromise) {
            schemaPromise = (async () => {
                await client.query(`
                    CREATE TABLE IF NOT EXISTS tiktok_gift_catalog (
                        gift_id BIGINT PRIMARY KEY CHECK (gift_id > 0),
                        gift_name TEXT NOT NULL,
                        coin_value BIGINT CHECK (coin_value IS NULL OR coin_value >= 0),
                        image_url TEXT NOT NULL DEFAULT '',
                        first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
                    )
                `);
                await client.query(`
                    CREATE TABLE IF NOT EXISTS tiktok_gift_catalog_sync_state (
                        catalog_key TEXT PRIMARY KEY,
                        last_synced_at TIMESTAMPTZ NOT NULL
                    )
                `);
            })();
        }
        try {
            await schemaPromise;
        } catch (error) {
            schemaPromise = null;
            throw error;
        }
    }

    async function withLock(callback, { tryOnly = false } = {}) {
        const client = await getPool().connect();
        let acquired = false;
        try {
            await ensureTables(client);
            const lockFunction = tryOnly ? 'pg_try_advisory_lock' : 'pg_advisory_lock';
            const result = await client.query(
                `SELECT ${lockFunction}($1, $2) AS locked`,
                LOCK_KEYS
            );
            acquired = tryOnly ? result.rows[0]?.locked === true : true;
            if (!acquired) return { status: 'busy' };
            return await callback(client);
        } finally {
            try {
                if (acquired) {
                    await client.query('SELECT pg_advisory_unlock($1, $2)', LOCK_KEYS);
                }
            } finally {
                client.release();
            }
        }
    }

    async function upsertRows(client, gifts) {
        await client.query(`
            INSERT INTO tiktok_gift_catalog
                (gift_id, gift_name, coin_value, image_url, updated_at)
            SELECT id, name, coin_value, image_url, now()
            FROM jsonb_to_recordset($1::jsonb) AS gift(
                id BIGINT,
                name TEXT,
                coin_value BIGINT,
                image_url TEXT
            )
            ON CONFLICT (gift_id) DO UPDATE SET
                gift_name = EXCLUDED.gift_name,
                coin_value = COALESCE(EXCLUDED.coin_value, tiktok_gift_catalog.coin_value),
                image_url = CASE
                    WHEN EXCLUDED.image_url = '' THEN tiktok_gift_catalog.image_url
                    ELSE EXCLUDED.image_url
                END,
                updated_at = now()
        `, [JSON.stringify(gifts.map(gift => ({
            id: gift.id,
            name: gift.name,
            coin_value: gift.coinValue,
            image_url: gift.imageUrl
        })))]);
    }

    async function readRows(client) {
        const result = await client.query(`
            SELECT gift_id, gift_name, coin_value, image_url
            FROM tiktok_gift_catalog
            ORDER BY gift_id
        `);
        return deduplicateAndSortGifts(result.rows.map(row => ({
            id: Number(row.gift_id),
            name: row.gift_name,
            coinValue: row.coin_value === null ? null : Number(row.coin_value),
            imageUrl: row.image_url || ''
        })));
    }

    function setCache(gifts) {
        cache = deduplicateAndSortGifts(gifts);
    }

    function mergeCache(gifts) {
        if (cache === null) return;
        const merged = new Map(cache.map(gift => [gift.id, gift]));
        for (const gift of gifts) {
            const previous = merged.get(gift.id);
            merged.set(gift.id, {
                ...gift,
                coinValue: gift.coinValue ?? previous?.coinValue ?? null,
                imageUrl: gift.imageUrl || previous?.imageUrl || ''
            });
        }
        setCache([...merged.values()]);
    }

    async function loadCatalog() {
        if (!enabled) return null;
        const client = await getPool().connect();
        try {
            await ensureTables(client);
            const gifts = await readRows(client);
            setCache(gifts);
            return gifts.map(gift => ({ ...gift }));
        } finally {
            client.release();
        }
    }

    function getCachedCatalog() {
        return cache === null ? null : cache.map(gift => ({ ...gift }));
    }

    async function upsertCatalog(gifts) {
        if (!enabled) return { status: 'database-disabled' };
        const normalized = normalizeCatalog(gifts, { allowEmpty: true });
        if (!normalized.length) return { status: 'empty' };
        return withLock(async client => {
            await client.query('BEGIN');
            try {
                await upsertRows(client, normalized);
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            }
            mergeCache(normalized);
            return { status: 'updated', count: normalized.length };
        });
    }

    async function recordGift(gift) {
        const normalized = normalizeTikTokGift(gift);
        if (!normalized) return { status: 'invalid' };
        return upsertCatalog([normalized]);
    }

    async function runSyncIfDue({ firstSyncAt, intervalMs, fetchSnapshot, now = Date.now }) {
        if (!enabled) return { status: 'database-disabled' };
        return withLock(async client => {
            const result = await client.query(
                'SELECT last_synced_at FROM tiktok_gift_catalog_sync_state WHERE catalog_key = $1',
                ['global']
            );
            const lastSyncedAt = result.rows[0]?.last_synced_at
                ? new Date(result.rows[0].last_synced_at).getTime()
                : null;
            const dueAt = lastSyncedAt === null ? firstSyncAt : lastSyncedAt + intervalMs;
            if (now() < dueAt) return { status: 'not-due', dueAt };

            const snapshot = await fetchSnapshot();
            if (!Array.isArray(snapshot) || !snapshot.length) {
                return { status: 'source-unavailable' };
            }
            const gifts = normalizeCatalog(snapshot);

            await client.query('BEGIN');
            try {
                await upsertRows(client, gifts);
                await client.query(
                    'DELETE FROM tiktok_gift_catalog WHERE NOT (gift_id = ANY($1::bigint[]))',
                    [gifts.map(gift => gift.id)]
                );
                await client.query(`
                    INSERT INTO tiktok_gift_catalog_sync_state (catalog_key, last_synced_at)
                    VALUES ($1, now())
                    ON CONFLICT (catalog_key) DO UPDATE SET last_synced_at = now()
                `, ['global']);
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            }

            setCache(await readRows(client));
            return { status: 'synced', total: gifts.length };
        }, { tryOnly: true });
    }

    return {
        loadTikTokGiftCatalog: loadCatalog,
        getCachedTikTokGiftCatalog: getCachedCatalog,
        upsertTikTokGiftCatalog: upsertCatalog,
        recordTikTokGift: recordGift,
        runTikTokGiftCatalogSyncIfDue: runSyncIfDue
    };
}

module.exports = { createTikTokGiftCatalogStore, normalizeTikTokGift };
