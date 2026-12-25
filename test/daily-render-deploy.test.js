const assert = require('node:assert/strict');
const test = require('node:test');
const { getNextParisTenAm, startDailyRenderDeploy } = require('../daily-render-deploy');

const DEPLOY_HOOK = 'https://api.render.com/deploy/srv-test123?key=secret-test-key';

test('calcule le prochain déploiement à 10 h à Paris en hiver et en été', () => {
    assert.equal(
        getNextParisTenAm(Date.parse('2026-12-25T08:59:00.000Z')),
        Date.parse('2026-12-25T09:00:00.000Z')
    );
    assert.equal(
        getNextParisTenAm(Date.parse('2026-07-01T07:59:00.000Z')),
        Date.parse('2026-07-01T08:00:00.000Z')
    );
});

test('si le serveur démarre après 10 h, programme le lendemain', () => {
    assert.equal(
        getNextParisTenAm(Date.parse('2026-12-25T09:00:01.000Z')),
        Date.parse('2026-12-26T09:00:00.000Z')
    );
});

test('déclenche le hook Render et programme ensuite le jour suivant', async () => {
    const scheduled = [];
    const logs = [];
    let now = Date.parse('2026-12-25T08:59:00.000Z');
    let requestedUrl;
    let requestOptions;
    const stop = startDailyRenderDeploy({
        hookUrl: DEPLOY_HOOK,
        now: () => now,
        setTimer: (callback, delay) => {
            const timer = { callback, delay };
            scheduled.push(timer);
            return timer;
        },
        clearTimer: () => {},
        fetchImpl: async (url, options) => {
            requestedUrl = url;
            requestOptions = options;
            return { status: 200 };
        },
        logger: {
            info: message => logs.push(message),
            error: (...message) => logs.push(message.join(' '))
        }
    });

    assert.equal(scheduled[0].delay, 60_000);
    now += scheduled[0].delay;
    await scheduled[0].callback();

    assert.equal(requestedUrl, DEPLOY_HOOK);
    assert.equal(requestOptions.method, 'POST');
    assert.equal(scheduled[1].delay, 24 * 60 * 60 * 1000);
    assert.match(logs.join('\n'), /Déploiement du dernier commit déclenché/);
    stop();
});

test('refuse un hook qui ne pointe pas vers Render', () => {
    const logs = [];
    let scheduled = false;
    const stop = startDailyRenderDeploy({
        hookUrl: 'https://example.com/collect?key=secret',
        setTimer: () => {
            scheduled = true;
            return null;
        },
        logger: {
            info: message => logs.push(message),
            error: message => logs.push(message)
        }
    });

    assert.equal(scheduled, false);
    assert.match(logs.join('\n'), /Hook invalide/);
    assert.doesNotMatch(logs.join('\n'), /secret/);
    stop();
});
