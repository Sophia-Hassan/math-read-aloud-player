// Serves dist/ with application/wasm, byte ranges and CORS for embedding.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('./dist/', import.meta.url)));
const port = Number(process.env.PORT || 8000);
const host = process.env.HOST || '0.0.0.0';
// Cross-origin isolation is only needed by the optional MOSS neural engine.
const isolated = process.env.CROSS_ORIGIN_ISOLATED === 'true';

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.css': 'text/css; charset=utf-8',
    '.yaml': 'text/yaml; charset=utf-8',
    '.yml': 'text/yaml; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
};

function baseHeaders(file) {
    const headers = {
        'Content-Type': MIME[extname(file)] || 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Accept-Ranges': 'bytes',
    };
    // Short cache for wasm and rules; the build stamp in the query busts it.
    if (/\.(wasm|yaml|yml|json)$/.test(file) && !file.endsWith('manifest.json')) {
        headers['Cache-Control'] = 'public, max-age=300';
    } else if (/\.(mp3|wav|ogg)$/.test(file)) {
        headers['Cache-Control'] = 'public, max-age=86400';
    } else {
        headers['Cache-Control'] = 'public, max-age=600';
    }
    if (isolated) {
        headers['Cross-Origin-Opener-Policy'] = 'same-origin';
        headers['Cross-Origin-Embedder-Policy'] = 'require-corp';
    }
    return headers;
}

function resolvePath(urlPath) {
    const decoded = decodeURIComponent(urlPath.split('?')[0]);
    const relative = normalize(decoded).replace(/^(\.\.[/\\])+/, '');
    const file = join(root, relative === '/' || relative === sep ? 'demo/index.html' : relative);
    // Never serve outside dist/.
    if (!file.startsWith(root)) return null;
    return file;
}

const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
        res.writeHead(204, baseHeaders('x.txt'));
        res.end();
        return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'GET, HEAD, OPTIONS' });
        res.end('method not allowed');
        return;
    }

    const file = resolvePath(req.url || '/');
    if (!file) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('forbidden');
        return;
    }

    let info;
    try {
        info = await stat(file);
        if (!info.isFile()) throw new Error('not a file');
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
    }

    const headers = baseHeaders(file);
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());

    if (!range) {
        headers['Content-Length'] = String(info.size);
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
            res.end();
            return;
        }
        createReadStream(file).pipe(res);
        return;
    }

    const [, startRaw, endRaw] = range;
    let start;
    let end;
    if (startRaw) {
        start = Number(startRaw);
        end = endRaw ? Number(endRaw) : info.size - 1;
    } else {
        start = Math.max(info.size - Number(endRaw), 0);
        end = info.size - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= info.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
        res.end();
        return;
    }
    end = Math.min(end, info.size - 1);
    headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
    headers['Content-Length'] = String(end - start + 1);
    res.writeHead(206, headers);
    if (req.method === 'HEAD') {
        res.end();
        return;
    }
    createReadStream(file, { start, end }).pipe(res);
});

server.listen(port, host, () => {
    console.log(`Serving ${root} at http://${host}:${port}`);
    if (isolated) console.log('Cross-origin isolation headers are on (MOSS neural engine).');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        server.close(() => process.exit(0));
    });
}
