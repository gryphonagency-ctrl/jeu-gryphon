const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const gameHtml = fs.readFileSync(path.join(__dirname, '..', 'gryphon-box.html'), 'utf8');
const inlineScriptStart = gameHtml.indexOf('<script>', gameHtml.indexOf('</head>'));
const inlineScriptEnd = gameHtml.indexOf('</script>', inlineScriptStart);
const inlineScript = gameHtml.slice(inlineScriptStart + '<script>'.length, inlineScriptEnd);
const announcementStart = inlineScript.indexOf('let pendingPlayerChoiceAnnouncement =');
const announcementEnd = inlineScript.indexOf('function playGiftVideo()', announcementStart);
const resolveStart = inlineScript.indexOf('function resolveWheelResult(');
const resolveEnd = inlineScript.indexOf('// ==================== PANNEAU DE RÉGIE', resolveStart);
assert.ok(inlineScriptStart >= 0 && inlineScriptEnd > inlineScriptStart);
assert.ok(announcementStart >= 0 && announcementEnd > announcementStart);
assert.ok(resolveStart >= 0 && resolveEnd > resolveStart);

function createAnnouncementHarness() {
    const media = new Map([
        ['giftVideo', { paused: true, ended: false }],
        ['giftVideoAudio', { paused: true, ended: false }]
    ]);
    const utterances = [];
    let cancelCount = 0;
    const context = {
        document: { getElementById: id => media.get(id) || null },
        window: {
            SpeechSynthesisUtterance: class {
                constructor(text) {
                    this.text = text;
                }
            },
            speechSynthesis: {
                speaking: false,
                pending: false,
                speak(utterance) {
                    utterances.push(utterance);
                },
                cancel() {
                    cancelCount++;
                    this.speaking = false;
                    this.pending = false;
                }
            }
        },
        gameState: { phase: 'IDLE', realTurn: false, activePlayer: null },
        cleanTikTokUsername: name => String(name || '').replace(/^@/, ''),
        addLiveLog() {},
        console
    };
    vm.runInNewContext(inlineScript.slice(announcementStart, announcementEnd), context);
    return {
        context,
        media,
        utterances,
        getCancelCount: () => cancelCount,
        getPendingAnnouncement: () => vm.runInNewContext('pendingPlayerChoiceAnnouncement', context)
    };
}

test('player choice voice waits until both gift video and audio have stopped', () => {
    const harness = createAnnouncementHarness();
    harness.media.get('giftVideo').paused = false;
    harness.media.get('giftVideoAudio').paused = false;

    harness.context.announcePlayerChoice('City');
    assert.equal(harness.utterances.length, 0);

    harness.media.get('giftVideo').paused = true;
    harness.context.trySpeakPendingPlayerChoice();
    assert.equal(harness.utterances.length, 0);

    harness.media.get('giftVideoAudio').paused = true;
    harness.context.trySpeakPendingPlayerChoice();

    assert.equal(harness.utterances.length, 1);
    assert.equal(harness.utterances[0].lang, 'fr-FR');
    assert.match(harness.utterances[0].text, /City.*choisir ta boîte/);
});

test('starting the gift video cancels an overlapping player announcement and requeues it', () => {
    const harness = createAnnouncementHarness();
    harness.context.gameState = {
        phase: 'PLAYER_CHOICE',
        realTurn: true,
        activePlayer: 'City'
    };
    harness.context.window.speechSynthesis.speaking = true;

    harness.context.stopPlayerChoiceSpeechForVideo();

    assert.equal(harness.getCancelCount(), 1);
    assert.equal(harness.getPendingAnnouncement(), 'City');

    harness.media.get('giftVideo').paused = false;
    harness.context.trySpeakPendingPlayerChoice();
    assert.equal(harness.utterances.length, 0);

    harness.media.get('giftVideo').paused = true;
    harness.context.trySpeakPendingPlayerChoice();
    assert.equal(harness.utterances.length, 1);
});

test('only a real player turn triggers the spoken choice announcement', () => {
    const announcements = [];
    const context = {
        WHEEL_SEGMENTS: [{ type: 'PLAYER_CHOICE' }, { type: 'LOST' }, { type: 'HOST_CHOICE' }],
        gameState: { wheelAngle: 0, activePlayer: 'City', realTurn: true },
        playFanfare() {},
        addLiveLog() {},
        renderBoxes() {},
        announcePlayerChoice(name) {
            announcements.push(name);
        },
        window: { setTimeout() {} }
    };
    vm.runInNewContext(inlineScript.slice(resolveStart, resolveEnd), context);

    assert.equal(vm.runInNewContext('resolveWheelResult()', context), true);
    assert.deepEqual(announcements, ['City']);

    context.gameState.realTurn = false;
    vm.runInNewContext('resolveWheelResult()', context);
    assert.deepEqual(announcements, ['City']);
});
