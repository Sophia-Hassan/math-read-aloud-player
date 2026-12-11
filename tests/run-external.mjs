// Verifies the built bundle when a host page loads it from another origin.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const HOST_PORT = Number(process.env.HOST_PORT || 8125);
const PLAYER_PORT = Number(process.env.PLAYER_PORT || 8126);
const CHROME = process.env.CHROME_BIN || 'chromium';

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.mp3': 'audio/mpeg',
    '.css': 'text/css; charset=utf-8',
    '.yaml': 'text/yaml; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
};

function makeServer(baseDir, { crossOrigin, fixtures = {} }) {
    return createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://127.0.0.1');
            const relative = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
            const file = fixtures[url.pathname] || join(baseDir, relative === '/' ? 'index.html' : relative);
            const info = await stat(file);
            if (!info.isFile()) throw new Error('not a file');
            const body = await readFile(file);
            res.writeHead(200, {
                'Content-Type': MIME[extname(file)] || 'application/octet-stream',
                'Cross-Origin-Opener-Policy': 'same-origin',
                'Cross-Origin-Embedder-Policy': 'require-corp',
                'Cross-Origin-Resource-Policy': crossOrigin ? 'cross-origin' : 'same-origin',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'no-store',
            });
            res.end(body);
        } catch {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('not found');
        }
    });
}

function runChrome(url) {
    return new Promise((resolve, reject) => {
        const child = spawn(
            CHROME,
            ['--headless=new', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=30000', '--dump-dom', url],
            { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
            stdout += chunk;
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk;
        });
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
}

const hostServer = makeServer(join(root, 'tests'), { crossOrigin: false });
// the demo ships no stream, so the cross-origin stream check uses the repository's sample.
const playerServer = makeServer(join(root, 'dist'), {
    crossOrigin: true,
    fixtures: { '/fixtures/stream.json': join(root, 'stream.json') },
});

await new Promise((resolve) => hostServer.listen(HOST_PORT, '127.0.0.1', resolve));
await new Promise((resolve) => playerServer.listen(PLAYER_PORT, '127.0.0.1', resolve));

const playerOrigin = `http://127.0.0.1:${PLAYER_PORT}`;
const url = `http://127.0.0.1:${HOST_PORT}/external.integration.html?origin=${encodeURIComponent(playerOrigin)}`;

let failed = false;
try {
    const { code, stdout, stderr } = await runChrome(url);
    const results = [...stdout.matchAll(/<pre id="result">([\s\S]*?)<\/pre>/g)].map((m) => m[1]).join('\n');
    const lines = results
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

    console.log(`\n${url}`);
    if (!lines.length) {
        console.error('No assertions ran. Chromium output:');
        console.error(stderr.slice(0, 2000));
        failed = true;
    } else {
        for (const line of lines) console.log(line);
        const failures = lines.filter((line) => line.startsWith('FAIL'));
        const passes = lines.filter((line) => line.startsWith('PASS')).length;
        console.log(`\n${passes} passed, ${failures.length} failed`);
        if (failures.length || code !== 0) failed = true;
    }
} catch (error) {
    console.error('Could not run the external suite:', error.message);
    console.error('Set CHROME_BIN to a Chromium-compatible binary.');
    failed = true;
} finally {
    hostServer.close();
    playerServer.close();
}

process.exit(failed ? 1 : 0);
