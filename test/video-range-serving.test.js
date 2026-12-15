const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('le serveur expose les videos avec les requetes HTTP Range', () => {
    const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
    assert.match(server, /Accept-Ranges': 'bytes'/);
    assert.match(server, /fs\.createReadStream\(filePath, \{ start, end \}\)/);
});

test('les routes statiques MP4 passent par le service en plages', () => {
    const server = fs.readFileSync(path.join(root, 'serveur.js'), 'utf8');
    assert.match(server, /contentType\.startsWith\('video\/'\) \|\| contentType\.startsWith\('audio\/'\)/);
    assert.match(server, /serveRangeFile\(\s*req,\s*res,\s*sourceFile,\s*contentType/);
});
