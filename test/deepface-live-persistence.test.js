const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { File } = require('node:buffer');
const test = require('node:test');

const page = fs.readFileSync(path.join(__dirname, '..', 'deepface-live.html'), 'utf8');

function createIndexedDb() {
    const records = new Map();
    const stores = new Set();
    const database = {
        objectStoreNames: { contains: name => stores.has(name) },
        createObjectStore: name => stores.add(name),
        transaction(name) {
            assert.ok(stores.has(name));
            const transaction = {};
            transaction.objectStore = () => ({
                put(record, key) {
                    queueMicrotask(() => {
                        records.set(key, structuredClone(record));
                        transaction.oncomplete?.();
                    });
                },
                get(key) {
                    const request = {};
                    queueMicrotask(() => {
                        request.result = records.has(key) ? structuredClone(records.get(key)) : undefined;
                        request.onsuccess?.();
                        queueMicrotask(() => transaction.oncomplete?.());
                    });
                    return request;
                },
                delete(key) {
                    queueMicrotask(() => {
                        records.delete(key);
                        transaction.oncomplete?.();
                    });
                }
            });
            return transaction;
        },
        close() {}
    };

    return {
        records,
        open() {
            const request = {};
            queueMicrotask(() => {
                request.result = database;
                request.onupgradeneeded?.();
                request.onsuccess?.();
            });
            return request;
        }
    };
}

function loadStorageHelpers(indexedDB) {
    const start = page.indexOf('    function openBackgroundDatabase()');
    const end = page.indexOf('    async function refreshConnector()', start);
    assert.ok(start >= 0 && end > start, 'background storage helpers should exist');
    const context = { window: { indexedDB } };
    vm.runInNewContext(`
        const backgroundDatabaseName = 'griffon-deepface-live';
        const backgroundObjectStoreName = 'settings';
        const backgroundStorageKey = 'selected-background';
        ${page.slice(start, end)}
        globalThis.storage = { saveBackgroundRecord, readBackgroundRecord, deleteBackgroundRecord };
    `, context);
    return context.storage;
}

function loadPreferenceHelpers(localStorage) {
    const start = page.indexOf('    function readLocalPreference(key)');
    const end = page.indexOf('    function showConnectorPreferencesError()', start);
    assert.ok(start >= 0 && end > start, 'connector preference helpers should exist');
    const context = { localStorage };
    vm.runInNewContext(`
        let connectorPreferencesError = '';
        const connectorDeviceStorageKey = 'griffon-deepface-live-device';
        const connectorModelStoragePrefix = 'griffon-deepface-live-model:';
        ${page.slice(start, end)}
        globalThis.preferences = {
            readLocalPreference,
            saveConnectorPreferences,
            getError: () => connectorPreferencesError
        };
    `, context);
    return context.preferences;
}

test('local background media survives reload and can be replaced or removed', async () => {
    const storage = loadStorageHelpers(createIndexedDb());
    const original = new File(['first video'], 'first.webm', { type: 'video/webm', lastModified: 10 });
    const replacement = new File(['second video'], 'second.mp4', { type: 'video/mp4', lastModified: 20 });

    await storage.saveBackgroundRecord(original);
    let record = await storage.readBackgroundRecord();
    assert.equal(record.name, 'first.webm');
    assert.equal(record.blob.type, 'video/webm');
    assert.equal(await record.blob.text(), 'first video');

    await storage.saveBackgroundRecord(replacement);
    record = await storage.readBackgroundRecord();
    assert.equal(record.name, 'second.mp4');
    assert.equal(await record.blob.text(), 'second video');

    await storage.deleteBackgroundRecord();
    assert.equal(await storage.readBackgroundRecord(), null);
});

test('reports when browser storage is unavailable', async () => {
    const storage = loadStorageHelpers(undefined);
    await assert.rejects(storage.readBackgroundRecord(), /stockage local du navigateur n’est pas disponible/);
});

test('remembers the last DeepFaceLive device and model selection', () => {
    const values = new Map();
    const preferences = loadPreferenceHelpers({
        getItem: key => values.get(key) || null,
        setItem: (key, value) => values.set(key, value)
    });

    assert.equal(preferences.saveConnectorPreferences('device-1', 'model-1'), true);
    assert.equal(preferences.readLocalPreference('griffon-deepface-live-device'), 'device-1');
    assert.equal(preferences.readLocalPreference('griffon-deepface-live-model:device-1'), 'model-1');
});

test('reports when connector preferences cannot be saved', () => {
    const preferences = loadPreferenceHelpers({
        getItem: () => null,
        setItem: () => { throw new Error('storage denied'); }
    });

    assert.equal(preferences.saveConnectorPreferences('device-1', 'model-1'), false);
    assert.match(preferences.getError(), /storage denied/);
});
