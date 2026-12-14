const fs = require('fs');
const http = require('http');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = 3000;
const pagePath = path.join(__dirname, 'pocket-tts-admin.html');

const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url, 'http://localhost');
    const token = requestUrl.searchParams.get('token') || '';

    if (request.method !== 'GET' || requestUrl.pathname !== '/') {
        response.writeHead(404, { 'Cache-Control': 'no-store' });
        response.end('Introuvable.');
        return;
    }
    if (!/^[a-f0-9]{64}$/.test(token)) {
        response.writeHead(400, {
            'Cache-Control': 'no-store',
            'Content-Type': 'text/plain; charset=utf-8'
        });
        response.end('Lien local invalide. Copie le lien Pocket TTS depuis ton espace administrateur.');
        return;
    }

    fs.readFile(pagePath, (error, content) => {
        if (error) {
            console.error('Impossible de lire la page Pocket TTS locale :', error.message);
            response.writeHead(500, {
                'Cache-Control': 'no-store',
                'Content-Type': 'text/plain; charset=utf-8'
            });
            response.end('Page Pocket TTS locale indisponible.');
            return;
        }
        response.writeHead(200, {
            'Cache-Control': 'no-store',
            'Content-Type': 'text/html; charset=utf-8',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff'
        });
        response.end(content);
    });
});

server.on('error', error => {
    console.error(`Impossible de démarrer la page locale sur le port ${PORT} :`, error.message);
    process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
    console.log(`Page TTS locale prête : http://localhost:${PORT}/`);
    console.log('Garde cette fenêtre ouverte pendant le live.');
});
