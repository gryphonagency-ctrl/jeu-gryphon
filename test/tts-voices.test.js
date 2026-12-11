const assert = require('node:assert/strict');
const test = require('node:test');

const ttsVoices = require('../tts-voices');

test('TTS voice catalog exposes safe options and a valid default', () => {
    assert.equal(ttsVoices.catalog.voices.length, 20);
    assert.equal(new Set(ttsVoices.catalog.voices.map(voice => voice.id)).size, 20);
    assert.ok(ttsVoices.catalog.voices.some(voice => voice.id === ttsVoices.catalog.defaultVoice));
    assert.ok(ttsVoices.catalog.voices.every(voice => !Object.hasOwn(voice, 'edge')));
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
