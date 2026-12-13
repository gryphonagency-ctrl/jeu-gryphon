'use strict';

const fs = require('fs');
const path = require('path');

const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, 'voices-catalog.json'), 'utf8'));
const voices = new Map(catalog.voices.map(voice => [voice.id, voice]));
const primaryAdminVoice = catalog.primaryAdminVoice || catalog.defaultVoice;
const engines = new Map();
const audioCache = new Map();
const inFlight = new Map();
const MAX_CACHE_ENTRIES = 60;
const MAX_TEXT_LENGTH = 300;
const SILENT_MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(413)]);

const publicCatalog = Object.freeze({
    defaultVoice: catalog.defaultVoice,
    voices: catalog.voices.map(({ id, label, gender, lang, tags }) => ({
        id,
        label,
        gender,
        lang,
        tags
    }))
});

const primaryAdminCatalog = Object.freeze({
    defaultVoice: primaryAdminVoice,
    voices: publicCatalog.voices.filter(voice => voice.id === primaryAdminVoice)
});

function getVoice(voiceId) {
    const voice = voices.get(voiceId);
    if (!voice) {
        const error = new Error('La voix TTS sélectionnée n’existe pas.');
        error.statusCode = 400;
        throw error;
    }
    return voice;
}

function getCatalog(isPrimaryAdmin) {
    return isPrimaryAdmin ? primaryAdminCatalog : publicCatalog;
}

function hasVoice(voiceId, isPrimaryAdmin = false) {
    return isPrimaryAdmin
        ? voiceId === primaryAdminVoice && voices.has(voiceId)
        : voices.has(voiceId);
}

function escapeSsml(value) {
    return value.replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

async function getEngine(voice) {
    if (engines.has(voice.edge)) return engines.get(voice.edge);
    const enginePromise = (async () => {
        const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
        const engine = new MsEdgeTTS();
        await engine.setMetadata(voice.edge, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        return engine;
    })();
    engines.set(voice.edge, enginePromise);
    try {
        return await enginePromise;
    } catch (error) {
        engines.delete(voice.edge);
        throw error;
    }
}

function collectAudio(stream) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let settled = false;
        const finish = (error, buffer) => {
            if (settled) return;
            settled = true;
            if (error) reject(error);
            else resolve(buffer);
        };
        stream.on('data', chunk => chunks.push(chunk));
        stream.once('error', finish);
        stream.once('end', () => {
            if (!chunks.length) return finish(new Error('Le service TTS n’a renvoyé aucun son.'));
            finish(null, Buffer.concat(chunks));
        });
        stream.once('close', () => {
            if (!settled) {
                if (chunks.length) finish(null, Buffer.concat(chunks));
                else finish(new Error('Le service TTS a fermé le flux audio prématurément.'));
            }
        });
    });
}

async function synthesizeWithEdge(voice, text) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            const engine = await getEngine(voice);
            const { audioStream } = engine.toStream(escapeSsml(text), voice.prosody || {});
            return await collectAudio(audioStream);
        } catch (error) {
            engines.delete(voice.edge);
            lastError = error;
        }
    }
    throw lastError;
}

function remember(key, audio) {
    audioCache.set(key, audio);
    if (audioCache.size > MAX_CACHE_ENTRIES) audioCache.delete(audioCache.keys().next().value);
}

async function synthesizeSpeech(voiceId, text) {
    const voice = getVoice(voiceId);
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT_LENGTH) {
        const error = new Error(`Le texte doit contenir de 1 à ${MAX_TEXT_LENGTH} caractères.`);
        error.statusCode = 400;
        throw error;
    }

    const normalizedText = text.trim();
    const key = `${voice.id}|${normalizedText}`;
    if (audioCache.has(key)) return audioCache.get(key);
    if (inFlight.has(key)) return inFlight.get(key);

    const pending = process.env.TTS_MOCK === '1'
        ? Promise.resolve(SILENT_MP3)
        : synthesizeWithEdge(voice, normalizedText);
    inFlight.set(key, pending);
    try {
        const audio = await pending;
        remember(key, audio);
        return audio;
    } finally {
        inFlight.delete(key);
    }
}

module.exports = {
    MAX_TEXT_LENGTH,
    catalog: publicCatalog,
    getCatalog,
    hasVoice,
    synthesizeSpeech
};
