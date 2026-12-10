// Builds the embeddable bundle into dist/ and the demo page into dist/demo/.
import { build } from 'esbuild';
import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const dist = join(root, 'dist');
const demo = join(dist, 'demo');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await mkdir(demo, { recursive: true });

const result = await build({
    entryPoints: [join(root, 'player-component.js')],
    outfile: join(dist, 'player-component.js'),
    bundle: true,
    format: 'esm',
    target: ['es2022'],
    minify: true,
    sourcemap: true,
    legalComments: 'none',
    metafile: true,
});

// the library ships only what the component loads at runtime; the demo's own media stays in demo/.
for (const file of ['mathcat_bg.wasm', 'stream.schema.json']) {
    await cp(join(root, file), join(dist, file));
}
await cp(join(root, 'Rules'), join(dist, 'Rules'), { recursive: true });

// the demo page lives one level down, so its module import points back at the bundle.
const demoHtml = (await readFile(join(root, 'index.html'), 'utf8')).replace(
    'src="player-component.js"',
    'src="../player-component.js"',
);
await writeFile(join(demo, 'index.html'), demoHtml);
// the drop-in demo needs no media at all, only the bundle.
const dropInHtml = (await readFile(join(root, 'demo-drop-in.html'), 'utf8')).replace(
    'src="player-component.js"',
    'src="../player-component.js"',
);
await writeFile(join(demo, 'drop-in.html'), dropInHtml);
for (const file of ['stream.json', 'audio.mp3']) {
    await cp(join(root, file), join(demo, file));
}

const sizes = {};
const gzipped = {};
for (const file of ['player-component.js', 'player-component.js.map', 'mathcat_bg.wasm', 'demo/index.html']) {
    const body = await readFile(join(dist, file));
    sizes[file] = body.length;
    gzipped[file] = gzipSync(body).length;
}

const initialBytes = sizes['player-component.js'] + sizes['demo/index.html'];
const initialGzip = gzipped['player-component.js'] + gzipped['demo/index.html'];
const deferredBytes = sizes['mathcat_bg.wasm'];
const deferredGzip = gzipped['mathcat_bg.wasm'];
const manifest = {
    built: new Date().toISOString(),
    entry: 'player-component.js',
    demo: 'demo/index.html',
    demo_drop_in: 'demo/drop-in.html',
    bytes: sizes,
    gzip_bytes: gzipped,
    initial_load_bytes: initialBytes,
    initial_load_gzip_bytes: initialGzip,
    deferred_bytes: deferredBytes,
    deferred_gzip_bytes: deferredGzip,
    budget_bytes: 1024 * 1024,
    within_budget: initialGzip <= 1024 * 1024,
    note: 'mathcat_bg.wasm is fetched on the first math segment (or eagerly with mathcat="eager"), so it is not part of the initial load. Rules/ and models/ are loaded on demand too.',
};
await writeFile(join(dist, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`Built ${Object.keys(result.metafile.outputs).length} output(s) into dist/`);
for (const [file, bytes] of Object.entries(sizes)) {
    console.log(`  ${file}: ${(bytes / 1024).toFixed(1)} KiB (${(gzipped[file] / 1024).toFixed(1)} KiB gzip)`);
}
console.log(
    `  initial load: ${(initialBytes / 1024).toFixed(1)} KiB raw, ${(initialGzip / 1024).toFixed(1)} KiB gzip (budget 1024 KiB)`,
);
console.log(
    `  deferred wasm: ${(deferredBytes / 1024).toFixed(1)} KiB raw, ${(deferredGzip / 1024).toFixed(1)} KiB gzip (first math segment)`,
);
if (!manifest.within_budget) {
    console.warn('WARNING: the initial load exceeds the NFR-2 budget of 1 MiB even when gzipped.');
}
