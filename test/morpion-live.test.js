const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const game = fs.readFileSync(path.join(root, 'morpion_live.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
const homepage = fs.readFileSync(path.join(root, 'accueil.html'), 'utf8');

test('Morpion Live is registered as a subscriber game with its own gallery art', () => {
    assert.match(server, /const protectedRoutes = new Set\([\s\S]*?['"]\/morpion_live\.html['"]/);
    assert.match(server, /grantGameAccessToExistingCreators\(['"]\/morpion_live\.html['"]\)/);
    assert.match(server, /staticGameTitles[\s\S]*?['"]\/morpion_live\.html['"]:\s*['"]Morpion Live['"]/);
    assert.match(server, /gameRouteIds[\s\S]*?['"]\/morpion_live\.html['"],\s*['"]\/morpion_live\.html['"]/);
    assert.match(server, /['"]\/morpion_live\.html['"],\s*\[path\.join\(__dirname,\s*['"]morpion_live\.html['"]/);
    assert.match(server, /['"]\/images-vitrine\/morpion-live\.png['"]/);
    assert.ok(fs.existsSync(path.join(root, 'images-vitrine', 'morpion-live.png')));
    assert.match(homepage, /data-game-id="\/morpion_live\.html"[\s\S]*?NOUVEAU \/ ABONNEMENT/);
});

test('TikTok connects through Griffon Arcade without showing the WebSocket address', () => {
    assert.match(game, /WS_URL='wss:\/\/jeu6boite\.onrender\.com'/);
    assert.match(game, /new WebSocket\(WS_URL\)/);
    assert.match(game, /action:'CONNECT_TIKTOK',username:u/);
    assert.doesNotMatch(game, /id="wsu"|id="wsraw"|placeholder="wss?:\/\//);
    assert.match(game, /id="ttu" maxlength="32"/);
    assert.match(game, /commentData/);
});

test('TikTok comment payloads with nested commentData preserve the player ID', () => {
    const readChatSource = game.match(/function readChat\(raw\)\{[\s\S]*?\n return out\}/)?.[0];
    assert.ok(readChatSource);
    const context = vm.createContext({});
    const readChat = vm.runInContext(`${readChatSource}; readChat`, context);

    assert.deepEqual(
        JSON.parse(JSON.stringify(readChat({
            type: 'comment',
            commentData: { uniqueId: 'player_x', nickname: 'Player X', comment: 'X 5' }
        }))),
        [['player_x', 'X 5']]
    );
});

test('moves require the assigned symbol, player, turn, and a board cell from 1 to 9', () => {
    const userKeySource = game.match(/const userKey=.*?;\n/)?.[0];
    const chatSource = game.match(/function chat\(user,text\)\{[\s\S]*?\n\}/)?.[0];
    assert.ok(userKeySource);
    assert.ok(chatSource);
    const actions = [];
    const context = vm.createContext({
        over: false,
        ready: () => true,
        seat: { X: 'Alice', O: 'Bob' },
        turn: 'X',
        grid: Array(9).fill(null),
        say: message => actions.push(['message', message]),
        register: user => actions.push(['join', user]),
        place: index => actions.push(['place', index])
    });
    const chat = vm.runInContext(`${userKeySource}${chatSource}; chat`, context);

    chat('alice', 'X 5');
    chat('Bob', 'X 2');
    chat('Bob', 'O2');
    context.turn = 'O';
    chat('Bob', 'O2');
    chat('Bob', 'O9');
    chat('Bob', 'O0');
    chat('Alice', 'X10');
    chat('Alice', 'GO');

    assert.deepEqual(actions, [
        ['place', 4],
        ['message', 'Bob, tu joues O : commente O1 à O9.'],
        ['message', 'Pas encore Bob, c’est au tour de Alice (X) !'],
        ['place', 1],
        ['place', 8],
        ['join', 'Alice']
    ]);
});

test('the game connects saves and exposes the common live controls', () => {
    assert.match(game, /data-save-key="morpion-live-save"/);
    assert.match(game, /SAVE_KEY='morpion-live-save'/);
    assert.match(game, /Détacher la file d’attente/);
    assert.match(game, /id="rankToggle"/);
    assert.match(game, /id="test"/);

    const scripts = [...game.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]).filter(script => script.trim());
    assert.equal(scripts.length, 1);
    assert.doesNotThrow(() => new vm.Script(scripts[0]));
});
