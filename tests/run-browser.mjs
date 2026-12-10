// Runs the browser suite in headless Chromium against a local static server.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT || 8123);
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

const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
        const relative = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
        const file = join(root, relative === '/' ? 'index.html' : relative);
        const info = await stat(file);
        if (!info.isFile()) throw new Error('not a file');
        const body = await readFile(file);
        res.writeHead(200, {
            'Content-Type': MIME[extname(file)] || 'application/octet-stream',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Cache-Control': 'no-store',
        });
        res.end(body);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
    }
});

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

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const pages = [
    '/tests/player.integration.html',
    '/tests/bundle.integration.html',
    '/tests/index.integration.html',
    '/tests/layout.integration.html',
    '/tests/a11y.integration.html',
    '/tests/bm.integration.html',
];
let failed = false;
let totalPasses = 0;
let totalFailures = 0;

try {
    for (const page of pages) {
        const url = `http://127.0.0.1:${PORT}${page}`;
        const { code, stdout, stderr } = await runChrome(url);
        const results = [...stdout.matchAll(/<pre id="result">([\s\S]*?)<\/pre>/g)].map((m) => m[1]).join('\n');
        const lines = results
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean);
        const passes = lines.filter((line) => line.startsWith('PASS')).length;
        const failures = lines.filter((line) => line.startsWith('FAIL'));

        console.log(`\n${page}`);
        if (!lines.length) {
            console.error('No assertions ran. Chromium output:');
            console.error(stderr.slice(0, 2000));
            failed = true;
            continue;
        }
        for (const line of lines) console.log(line);
        totalPasses += passes;
        totalFailures += failures.length;
        if (failures.length || code !== 0) failed = true;
    }
    console.log(`\n${totalPasses} passed, ${totalFailures} failed`);
} catch (error) {
    console.error('Could not run the browser suite:', error.message);
    console.error('Set CHROME_BIN to a Chromium-compatible binary.');
    failed = true;
} finally {
    server.close();
}

process.exit(failed ? 1 : 0);
