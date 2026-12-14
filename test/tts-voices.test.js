const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');
const { Readable } = require('node:stream');

const ttsVoices = require('../tts-voices');

test('TTS voice catalog exposes safe options and a valid default', () => {
    assert.equal(ttsVoices.catalog.voices.length, 20);
    assert.equal(new Set(ttsVoices.catalog.voices.map(voice => voice.id)).size, 20);
    assert.ok(ttsVoices.catalog.voices.some(voice => voice.id === ttsVoices.catalog.defaultVoice));
    assert.ok(ttsVoices.catalog.voices.every(voice => !Object.hasOwn(voice, 'edge')));
});

test('primary admin receives only its dedicated voice while other accounts keep the full catalog', () => {
    const primaryAdminCatalog = ttsVoices.getCatalog(true);
    assert.equal(primaryAdminCatalog.voices.length, 1);
    assert.equal(primaryAdminCatalog.defaultVoice, 'vivienne');
    assert.equal(primaryAdminCatalog.voices[0].id, 'vivienne');
    assert.equal(ttsVoices.getCatalog(false).voices.length, 20);
    assert.equal(ttsVoices.hasVoice('vivienne', true), true);
    assert.equal(ttsVoices.hasVoice('denise', true), false);
    assert.equal(ttsVoices.hasVoice('denise', false), true);
    assert.equal(ttsVoices.hasVoice(ttsVoices.CLONED_VOICE_ID, false), false);

    const previousUrl = process.env.XTTS_SERVICE_URL;
    const previousToken = process.env.XTTS_SERVICE_TOKEN;
    process.env.XTTS_SERVICE_URL = 'http://gryphon-xtts:10000';
    process.env.XTTS_SERVICE_TOKEN = 'test-token';
    try {
        const configuredCatalog = ttsVoices.getCatalog(true);
        assert.equal(configuredCatalog.voices.length, 2);
        assert.equal(configuredCatalog.voices[1].id, ttsVoices.CLONED_VOICE_ID);
        assert.equal(ttsVoices.hasVoice(ttsVoices.CLONED_VOICE_ID, true), true);
        assert.equal(ttsVoices.hasVoice(ttsVoices.CLONED_VOICE_ID, false), false);
    } finally {
        if (previousUrl === undefined) delete process.env.XTTS_SERVICE_URL;
        else process.env.XTTS_SERVICE_URL = previousUrl;
        if (previousToken === undefined) delete process.env.XTTS_SERVICE_TOKEN;
        else process.env.XTTS_SERVICE_TOKEN = previousToken;
    }
});

test('cloned voice upload and synthesis use the authenticated private XTTS service', async () => {
    const previousUrl = process.env.XTTS_SERVICE_URL;
    const previousToken = process.env.XTTS_SERVICE_TOKEN;
    const previousFetch = global.fetch;
    const requests = [];
    process.env.XTTS_SERVICE_URL = 'http://gryphon-xtts:10000/';
    process.env.XTTS_SERVICE_TOKEN = 'test-token';
    global.fetch = async (url, options) => {
        requests.push({ url, options });
        if (url.endsWith('/speaker')) {
            return new Response(JSON.stringify({ available: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            });
        }
        return new Response(Buffer.from('RIFF-test-wave'), {
            status: 200,
            headers: { 'Content-Type': 'audio/wav' }
        });
    };

    try {
        const referenceResult = await ttsVoices.uploadVoiceReference(Buffer.from('reference'));
        assert.deepEqual(referenceResult, { available: true });
        const audio = await ttsVoices.synthesizeSpeech(ttsVoices.CLONED_VOICE_ID, 'Bonjour le live.');
        assert.equal(audio.toString(), 'RIFF-test-wave');
        assert.deepEqual(requests.map(request => request.url), [
            'http://gryphon-xtts:10000/speaker',
            'http://gryphon-xtts:10000/synthesize'
        ]);
        assert.ok(requests.every(request => request.options.headers.Authorization === 'Bearer test-token'));
    } finally {
        global.fetch = previousFetch;
        if (previousUrl === undefined) delete process.env.XTTS_SERVICE_URL;
        else process.env.XTTS_SERVICE_URL = previousUrl;
        if (previousToken === undefined) delete process.env.XTTS_SERVICE_TOKEN;
        else process.env.XTTS_SERVICE_TOKEN = previousToken;
    }
});

test('Edge TTS collects the readable stream returned by msedge-tts', async () => {
    const originalLoad = Module._load;
    let receivedInput;
    Module._load = function (request, parent, isMain) {
        if (request === 'msedge-tts') {
            return {
                MsEdgeTTS: class {
                    async setMetadata() {}
                    toStream(input) {
                        receivedInput = input;
                        return Readable.from([Buffer.from('edge-audio')]);
                    }
                },
                OUTPUT_FORMAT: { AUDIO_24KHZ_48KBITRATE_MONO_MP3: 'mp3' }
            };
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        const audio = await ttsVoices.synthesizeSpeech('vivienne', 'Bonjour & bienvenue.');
        assert.equal(receivedInput, 'Bonjour &amp; bienvenue.');
        assert.equal(audio.toString(), 'edge-audio');
    } finally {
        Module._load = originalLoad;
    }
});

test('mock TTS returns audio and rejects unknown voices or oversized messages', async () => {
    const previousMockMode = process.env.TTS_MOCK;
    process.env.TTS_MOCK = '1';
    try {
        const audio = await ttsVoices.synthesizeSpeech('vivienne', 'Bonjour le live.');
        assert.equal(audio.subarray(0, 2).toString('hex'), 'fffb');
        await assert.rejects(
            ttsVoices.synthesizeSpeech('voice-inconnue', 'Bonjour.'),
            error => error.statusCode === 400
        );
        await assert.rejects(
            ttsVoices.synthesizeSpeech('vivienne', 'a'.repeat(ttsVoices.MAX_TEXT_LENGTH + 1)),
            error => error.statusCode === 400
        );
    } finally {
        if (previousMockMode === undefined) delete process.env.TTS_MOCK;
        else process.env.TTS_MOCK = previousMockMode;
    }
});
