const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const homepage = fs.readFileSync(path.join(__dirname, '..', 'accueil.html'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'serveur.js'), 'utf8');

test('public live endpoint exposes only active TikTok usernames', () => {
    const routeStart = server.indexOf("if (pathname === '/api/live-sessions' && req.method === 'GET')");
    const routeEnd = server.indexOf("if (pathname === '/api/admin/live-sessions'", routeStart);
    const route = routeStart >= 0 && routeEnd > routeStart
        ? server.slice(routeStart, routeEnd)
        : '';

    assert.ok(route);
    assert.match(route, /session\.isLive === true/);
    assert.match(route, /session\.clients\.size > 0/);
    assert.match(route, /username: session\.username,\s*avatarUrl: session\.avatarUrl \|\| null/);
    assert.doesNotMatch(route, /access\.isAuthenticated|access\.isAdmin|roomId|hasTtsLink|subscriptionActive|settingsLocked/);
});

test('homepage shows public live sessions without requiring an account', () => {
    assert.match(homepage, /<a href="#lives-en-cours">Lives en cours<\/a>/);
    assert.match(homepage, /<section id="lives-en-cours"[\s\S]*?id="public-live-list"/);
    assert.match(homepage, /fetch\('\/api\/live-sessions', \{ cache: 'no-store' \}\)/);
    assert.match(homepage, /https:\/\/www\.tiktok\.com\/@\$\{encodeURIComponent\(session\.username\)\}\/live/);
    assert.match(homepage, /isTikTokProfilePhotoUrl\(session\.avatarUrl\)/);
    assert.match(homepage, /className = 'public-live-avatar'/);
    assert.match(homepage, /username\.textContent = `@\$\{session\.username\}`/);
    assert.match(homepage, /badge\.textContent = 'EN DIRECT ↗'/);
});
