const assert = require('node:assert/strict');
const test = require('node:test');
const {
    createTikTokGiftCatalogStore,
    normalizeTikTokGift
} = require('../tiktok-gift-catalog-store');

function createMemoryPool() {
    const catalog = new Map();
    const state = { lastSyncedAt: null, lockHeld: false, now: () => new Date() };
    const query = async (sql, params = []) => {
        const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
        if (statement.startsWith('create table')) return { rows: [] };
        if (statement.includes('pg_try_advisory_lock')) {
            const locked = !state.lockHeld;
            if (locked) state.lockHeld = true;
            return { rows: [{ locked }] };
        }
        if (statement.includes('pg_advisory_lock')) {
            state.lockHeld = true;
            return { rows: [{ locked: true }] };
        }
        if (statement.includes('pg_advisory_unlock')) {
            state.lockHeld = false;
            return { rows: [{ unlocked: true }] };
        }
        if (statement === 'begin' || statement === 'commit' || statement === 'rollback') {
            return { rows: [] };
        }
        if (statement.startsWith('select last_synced_at')) {
            return { rows: state.lastSyncedAt ? [{ last_synced_at: state.lastSyncedAt }] : [] };
        }
        if (statement.startsWith('insert into tiktok_gift_catalog_sync_state')) {
            state.lastSyncedAt = state.now();
            return { rows: [] };
        }
        if (statement.startsWith('insert into tiktok_gift_catalog ')) {
            for (const gift of JSON.parse(params[0])) {
                const previous = catalog.get(gift.id);
                catalog.set(gift.id, {
                    id: gift.id,
                    name: gift.name,
                    coin_value: gift.coin_value ?? previous?.coin_value ?? null,
                    image_url: gift.image_url || previous?.image_url || ''
                });
            }
            return { rows: [] };
        }
        if (statement.startsWith('delete from tiktok_gift_catalog where not')) {
            const keep = new Set(params[0].map(Number));
            for (const id of catalog.keys()) {
                if (!keep.has(id)) catalog.delete(id);
            }
            return { rows: [] };
        }
        if (statement.startsWith('select gift_id, gift_name')) {
            return {
                rows: [...catalog.values()].sort((a, b) => a.id - b.id).map(gift => ({
                    gift_id: gift.id,
                    gift_name: gift.name,
                    coin_value: gift.coin_value,
                    image_url: gift.image_url
                }))
            };
        }
        throw new Error(`Unexpected SQL in test: ${statement}`);
    };
    return {
        state,
        connect: async () => ({ query, release() {} })
    };
}

test('normalizes TikTok gift metadata and rejects unsafe catalog records', () => {
    assert.deepEqual(normalizeTikTokGift({
        giftId: 12,
        giftName: 'Rose',
        coinValue: 1,
        giftImageUrl: 'https://p16-sign-va.tiktokcdn.com/rose.png'
    }), {
        id: 12,
        name: 'Rose',
        coinValue: 1,
        imageUrl: 'https://p16-sign-va.tiktokcdn.com/rose.png'
    });
    assert.equal(normalizeTikTokGift({
        giftId: 12,
        giftName: 'Rose',
        giftImageUrl: 'http://example.test/rose.png'
    }), null);
});

test('full sync replaces missing gifts, preserves the catalog on empty snapshots, and repeats after 14 days', async () => {
    const pool = createMemoryPool();
    const store = createTikTokGiftCatalogStore({
        enabled: true,
        getPool: () => pool
    });
    let now = Date.parse('2026-12-12T20:00:00Z');
    pool.state.now = () => new Date(now);
    const options = {
        firstSyncAt: now,
        intervalMs: 14 * 24 * 60 * 60 * 1000,
        now: () => now,
        fetchSnapshot: async () => [
            { id: 1, name: 'Rose', coinValue: 1, imageUrl: '' },
            { id: 2, name: 'Heart', coinValue: 5, imageUrl: '' },
            { id: 3, name: ' rose ', coinValue: 2, imageUrl: '' },
            { id: 4, name: 'Plane', coinValue: 20, imageUrl: '' }
        ]
    };

    assert.deepEqual(await store.runTikTokGiftCatalogSyncIfDue(options), {
        status: 'synced',
        total: 3
    });
    assert.deepEqual(store.getCachedTikTokGiftCatalog().map(gift => gift.id), [1, 2, 4]);
    assert.deepEqual(store.getCachedTikTokGiftCatalog().map(gift => gift.coinValue), [1, 5, 20]);

    now += options.intervalMs - 1;
    const notDue = await store.runTikTokGiftCatalogSyncIfDue({
        ...options,
        fetchSnapshot: async () => { throw new Error('must not fetch before due'); }
    });
    assert.equal(notDue.status, 'not-due');

    now += 1;
    pool.state.now = () => new Date(now);
    const emptySnapshot = await store.runTikTokGiftCatalogSyncIfDue({
        ...options,
        fetchSnapshot: async () => []
    });
    assert.equal(emptySnapshot.status, 'source-unavailable');
    assert.deepEqual(store.getCachedTikTokGiftCatalog().map(gift => gift.id), [1, 2, 4]);

    const replaced = await store.runTikTokGiftCatalogSyncIfDue({
        ...options,
        fetchSnapshot: async () => [
            { id: 2, name: 'Heart', coinValue: 6, imageUrl: '' },
            { id: 3, name: 'New gift', coinValue: null, imageUrl: '' }
        ]
    });
    assert.deepEqual(replaced, { status: 'synced', total: 2 });
    assert.deepEqual(store.getCachedTikTokGiftCatalog().map(gift => gift.id), [2, 3]);
    assert.equal(store.getCachedTikTokGiftCatalog()[0].coinValue, 6);

    const recorded = await store.recordTikTokGift({
        giftId: 4,
        giftName: 'Observed gift',
        coinValue: 10,
        giftImageUrl: 'https://p16-sign-va.tiktokcdn.com/observed.png'
    });
    assert.equal(recorded.status, 'updated');
    assert.deepEqual(store.getCachedTikTokGiftCatalog().map(gift => gift.id), [2, 4, 3]);

    await store.recordTikTokGift({ giftId: 2, giftName: 'Heart' });
    assert.equal(store.getCachedTikTokGiftCatalog()[0].coinValue, 6);

    await store.recordTikTokGift({ giftId: 5, giftName: 'observed gift', coinValue: 2 });
    assert.deepEqual(store.getCachedTikTokGiftCatalog().map(gift => gift.id), [5, 2, 3]);
});
