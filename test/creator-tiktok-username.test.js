const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const server = fs.readFileSync(path.join(__dirname, '..', 'serveur.js'), 'utf8').replace(/\r\n/g, '\n');
const functionStart = server.indexOf('function resolveCreatorTikTokUsername(');
const functionEnd = server.indexOf('\n}\n', functionStart);
assert(functionStart >= 0 && functionEnd > functionStart, 'the creator TikTok username resolver is present');

const resolver = server.slice(functionStart, functionEnd + 2);

function resolveUsername(settingsUsername, fallback) {
    const context = {
        store: {
            getCreatorSettings: () => ({ tiktokUsername: settingsUsername })
        },
        creatorTikTokDefaults: { griffon: 'cityhunter698' }
    };
    return vm.runInNewContext(
        `${resolver}\nresolveCreatorTikTokUsername('griffon', ${JSON.stringify(fallback)})`,
        context
    );
}

test('the configured TikTok account takes precedence over the built-in default', () => {
    assert.equal(resolveUsername('', 'vienmangeminpaff'), 'vienmangeminpaff');
});

test('an explicitly saved creator account still takes precedence', () => {
    assert.equal(resolveUsername('saved_creator', 'vienmangeminpaff'), 'saved_creator');
});

test('the built-in account remains the last-resort fallback', () => {
    assert.equal(resolveUsername('', ''), 'cityhunter698');
});

test('the explicit Render username overrides an older saved creator username', () => {
    assert.match(server, /process\.env\.LIVE_ALERT_TIKTOK_USERNAME[\s\S]*process\.env\.TIKTOK_USERNAME/);
    assert.match(server, /\? liveAlertEnvUsername\s*: resolveCreatorTikTokUsername/);
});
