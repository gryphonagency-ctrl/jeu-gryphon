'use strict';

const fs = require('fs');
const path = require('path');

const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, 'voices-catalog.json'), 'utf8'));
const voices = new Map(catalog.voices.map(voice => [voice.id, voice]));
const primaryAdminVoice = catalog.primaryAdminVoice || catalog.defaultVoice;
const CLONED_VOICE_ID = 'voix-clonee';
const CLONED_VOICE = Object.freeze({
    id: CLONED_VOICE_ID,
    label: 'Voix clonée – référence personnelle',
    gender: 'F',
    lang: 'fr-FR',
    tags: ['personnelle', 'réaliste']
});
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

function isClonedVoiceConfigured() {
    return Boolean(process.env.XTTS_SERVICE_URL && process.env.XTTS_SERVICE_TOKEN);
}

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
    if (!isPrimaryAdmin) return publicCatalog;
    return {
        defaultVoice: primaryAdminVoice,
        voices: [
            ...publicCatalog.voices.filter(voice => voice.id === primaryAdminVoice),
            ...(isClonedVoiceConfigured() ? [CLONED_VOICE] : [])
        ]
    };
}

function hasVoice(voiceId, isPrimaryAdmin = false) {
    if (voiceId === CLONED_VOICE_ID) return isPrimaryAdmin && isClonedVoiceConfigured();
    return isPrimaryAdmin
        ? voiceId === primaryAdminVoice && voices.has(voiceId)
        : voices.has(voiceId);
}

async function synthesizeWithXtts(text) {
    const baseUrl = process.env.XTTS_SERVICE_URL.replace(/\/+$/, '');
    let response;
    try {
        response = await fetch(`${baseUrl}/synthesize`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${process.env.XTTS_SERVICE_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ text })
        });
    } catch (error) {
        throw new Error('Le service de voix clonée est injoignable.', { cause: error });
    }
    if (!response.ok) {
        const message = response.status === 503
            ? 'La voix clonée ou son modèle n’est pas encore prêt.'
            : 'Le service de voix clonée a refusé la synthèse.';
        const error = new Error(message);
        error.statusCode = response.status === 503 ? 503 : 502;
        throw error;
    }
    const audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) throw new Error('Le service de voix clonée n’a renvoyé aucun son.');
    return audio;
}

async function uploadVoiceReference(audio) {
    if (!isClonedVoiceConfigured()) {
        const error = new Error('Le service de voix clonée n’est pas configuré.');
        error.statusCode = 503;
        throw error;
    }
    const baseUrl = process.env.XTTS_SERVICE_URL.replace(/\/+$/, '');
    let response;
    try {
        response = await fetch(`${baseUrl}/speaker`, {
            method: 'PUT',
            headers: {
                Authorization: `Bearer ${process.env.XTTS_SERVICE_TOKEN}`,
                'Content-Type': 'audio/mpeg'
            },
            body: audio
        });
    } catch (error) {
        throw new Error('Le service de voix clonée est injoignable.', { cause: error });
    }
    if (!response.ok) {
        const error = new Error('Le service de voix clonée n’a pas accepté le fichier de référence.');
        error.statusCode = response.status === 503 ? 503 : 502;
        throw error;
    }
    return response.json();
}

async function hasVoiceReference() {
    if (!isClonedVoiceConfigured()) return false;
    const baseUrl = process.env.XTTS_SERVICE_URL.replace(/\/+$/, '');
    const response = await fetch(`${baseUrl}/speaker`, {
        headers: { Authorization: `Bearer ${process.env.XTTS_SERVICE_TOKEN}` }
    });
    if (!response.ok) throw new Error('Impossible de vérifier le fichier de référence vocal.');
    const status = await response.json();
    return status.available === true;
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
    const voice = voiceId === CLONED_VOICE_ID ? null : getVoice(voiceId);
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT_LENGTH) {
        const error = new Error(`Le texte doit contenir de 1 à ${MAX_TEXT_LENGTH} caractères.`);
        error.statusCode = 400;
        throw error;
    }

    const normalizedText = text.trim();
    const key = `${voiceId}|${normalizedText}`;
    if (audioCache.has(key)) return audioCache.get(key);
    if (inFlight.has(key)) return inFlight.get(key);

    const pending = process.env.TTS_MOCK === '1'
        ? Promise.resolve(SILENT_MP3)
        : voiceId === CLONED_VOICE_ID
            ? synthesizeWithXtts(normalizedText)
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
    CLONED_VOICE_ID,
    MAX_TEXT_LENGTH,
    catalog: publicCatalog,
    getCatalog,
    hasVoiceReference,
    hasVoice,
    synthesizeSpeech,
    uploadVoiceReference
};
