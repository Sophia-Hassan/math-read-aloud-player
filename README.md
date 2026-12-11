# MathCAT Read-Aloud Player

A Web Component that synchronizes human audio narration with HTML text and MathML equations. When audio reaches a math block, it pauses, uses MathCAT (Rust/WASM) to generate speech, and resumes the human audio.

## How to Test Manually

Because the project uses ES Modules and WebAssembly, **you must run it on a local server**. Opening `index.html` directly will fail.

1. Open your terminal and navigate to the project folder.
2. Start a local server:
    ```bash
    # Using Python 3
    python3 -m http.server 8000

    # OR using Node.js
    npx serve
    ```

3.Open your browser and go to http://localhost:8000  
<img width="1828" height="930" alt="Screenshot From 2026-11-05 19-53-56" src="https://github.com/user-attachments/assets/4875ecaa-d328-4d06-b982-2422a0f583e2" />

## Experimental MOSS-TTS-Nano integration

The settings panel exposes an experimental Neural option, while **Browser remains the default**. The repository ships the MOSS-TTS-Nano ONNX graphs under `models/moss-tts/` and the audio tokenizer under `models/moss-codec/`, and `moss-tts-engine.js` implements the full pipeline: SentencePiece tokenization, TTS prefill, autoregressive decode, local audio decoding, codec decode, and PCM-to-WAV encoding. Selecting Neural loads the graphs lazily and falls back to browser `speechSynthesis` if loading or inference fails.

### Stream contract

`stream.json` is the timeline for the slotted content: every `id` must exist exactly once in the document, segments must be ordered and non-overlapping, and the final `end` must not exceed the audio duration. A segment with no matching element is skipped with a console warning instead of pausing playback forever.

### Arabic support

MathCAT ships rules for de/el/en/es/fi/fr/hu/id/ja/nb/pl/pt/ru/sv/vi/zh but not Arabic, so `mathmlToSpeech()` would return mixed output such as "س squared plus ص squared". `arabic-math.js` verbalizes Arabic MathML locally instead ("س تربيع زائد ص تربيع يساوي ع تربيع") and spells numbers as Arabic words so the MOSS tokenizer never falls back to raw bytes for Arabic-Indic digits. MOSS chunking also recognizes Arabic `؟` and `،`.

### Arabic interface

The player chrome is translatable through `i18n.js` (English and Arabic). Set the element's `lang` to switch it; the document content keeps its own `lang` attributes:

```html
<math-read-aloud-player lang="ar" marked-stream-src="stream.json"> … </math-read-aloud-player>
```

`lang="ar"` sets `dir="rtl"` on the element, mirrors the settings panel and flips the collapse chevron. Every control, legend, option and live-region message is translated, including the state-dependent play/pause and collapse labels. Changing `lang` at runtime re-renders the chrome without reloading the stream. An unsupported language falls back to English, and a missing key falls back to the English string rather than blanking a control.

The shipped MOSS manifest has no Arabic voice group (only English, Chinese and Japanese), so Arabic borrows the English `Ava` reference voice. The text frontend is verified (zero unknown tokens); the accent of the resulting Arabic audio depends on that English reference and has not been evaluated by a native speaker.

### Per-segment language

MathCAT keeps a single active rule language, so the player calls `initMathCAT(baseLang)` before each conversion; without it Polish math was verbalized with the English rules loaded at startup. Browser speech also selects an installed voice for the segment language explicitly instead of relying on `lang` alone, which otherwise leaves the default English voice reading Polish and Arabic text.

### Dependencies / CDN

For a future ONNX inference adapter, install ONNX Runtime Web with `npm install onnxruntime-web` (or `npm install --save onnxruntime-web`). In a no-build browser module, load its ES module lazily, after Neural is selected:

```js
const ort = await import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.min.mjs');
```

Use the version and entry point documented for the selected runtime release and test it in the target browser. The current scaffold deliberately does not download or initialize ONNX Runtime. The `.model` SentencePiece tokenizer format also needs the tokenizer implementation expected by the official MOSS demo. No compatible tokenizer package or model conversion has been verified against this project's absent artifacts, so this repository does not recommend an unverified package name or pretend that tokenization works. If the distribution provides a matching `tokenizer.json`, a browser tokenizer that supports that exact file can be used; do not substitute a different vocabulary.

No WAV-encoding package is required: the small PCM WAV helper is in `moss-tts-engine.js`.

### Local development server with COOP/COEP

Use the provided Python server from the project root (large model files are streamed by Python's static file handler):

```bash
python3 local-server.py
```

Then open `http://127.0.0.1:8000`. The server sets `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, and same-origin resource policy headers. When hosting elsewhere, configure equivalent headers and ensure model responses are accessible from the page origin.

### Embedding on an external page

Build the bundle, then host `dist/` anywhere that serves `.wasm` as `application/wasm`:

```bash
npm run build
```

`dist/` holds the library (`player-component.js`, `mathcat_bg.wasm`, `Rules/`,
`stream.schema.json`, `manifest.json`). The demo pages are built separately
into `dist/demo/`, so nothing in the library points at a particular audio file:
`demo/index.html` is the multilingual demo and `demo/drop-in.html` the minimal one; both use
browser speech with a timeline derived from the content, so neither needs an audio file or a stream.

A host page on a different origin loads it with one module script and one element:

```html
<script type="module" src="https://your-cdn.example/player/player-component.js"></script>

<math-read-aloud-player
    marked-stream-src="https://your-cdn.example/player/stream.json"
    audio-src="https://your-cdn.example/player/audio.mp3"
>
    <article>
        <p id="p1">Your content, in your page's DOM.</p>
        <math id="m1" display="block"
            ><msup><mi>x</mi><mn>2</mn></msup></math
        >
    </article>
</math-read-aloud-player>
```

The wasm, the Arabic rules and the bundle are all resolved against the module URL, so the embedder does not copy `Rules/` next to its own document. Only the stream and the audio are resolved against the host page, because those are content, not player assets.

Two server requirements:

- `mathcat_bg.wasm` must be served as `application/wasm`. A wrong media type makes the browser refuse to compile it; the player then announces that math will be read literally instead of failing silently.
- `player-component.js` is loaded as an ES module, and module scripts are fetched in CORS mode. The player origin must send `Access-Control-Allow-Origin` (or the host page must be same-origin), or the browser blocks the bundle and the element never upgrades. A plain static file server does not send that header by default.
- If the host page sets `Cross-Origin-Embedder-Policy: require-corp`, the player origin must send `Cross-Origin-Resource-Policy: cross-origin`, otherwise the bundle and wasm are blocked. COOP/COEP are only needed for the optional MOSS neural engine, which uses `SharedArrayBuffer`.

`npm run test:external` proves this path: it builds `dist/`, serves the host page from `tests/` on one port and the bundle on another, and asserts that the bundle, stream, wasm and Arabic rules all load across origins.

### Bookmarklet

The bookmarklet turns any math page into a narrated one without editing that page. It loads the
bundle, wraps the page content in the element and switches to browser speech, so no stream and
no audio file are needed. Only the equations need an `id`; every other block gets a generated one.

Create a bookmark whose URL is the following, with `YOUR-HOST` replaced by the origin that serves
`dist/`:

```js
javascript: (function () {
    if (window.__raLoaded) return;
    window.__raLoaded = 1;
    var H = 'https://YOUR-HOST';
    var s = document.createElement('script');
    s.type = 'module';
    s.src = H + '/player-component.js';
    document.head.appendChild(s);
    customElements.whenDefined('math-read-aloud-player').then(function () {
        var p = document.createElement('math-read-aloud-player');
        p.setAttribute('narration', 'tts');
        p.setAttribute('lang', document.documentElement.lang || 'en');
        var host = document.querySelector('main') || document.body;
        while (host.firstChild) p.appendChild(host.firstChild);
        host.appendChild(p);
    });
})();
```

Then open a math page, click the bookmark, and press Space. `E` reads equations only, `R`
replays the current equation and `?` lists the shortcuts.

Two limits are worth knowing before relying on it:

- The host must send `Access-Control-Allow-Origin`, for the reason above. `npm run start:prod`
  and the Railway deployment do; a bare `python3 -m http.server` does not, and the bookmark
  then does nothing visible.
- A page with a Content-Security-Policy that omits the player origin from `script-src` blocks
  the bundle. The bookmarklet cannot work around that, and the page's console shows the
  refusal.

`tests/bm.integration.html` runs the bookmarklet body against a page with no ids and asserts
that the element upgrades, derives four segments and keeps the authored math id.

### Deferred MathCAT wasm

`mathcat_bg.wasm` is 4.3 MiB, so it is not part of the initial load. The player fetches it when the first `type: "math"` segment is reached, and the narration is already paused at that point, so the download overlaps the interception instead of delaying the page. The status region announces "Loading the math reader..." while it downloads.

Add `mathcat="eager"` to preload it during `connectedCallback` instead, which is worth doing when the document is math-heavy and the first equation arrives within a second or two:

```html
<math-read-aloud-player mathcat="eager" marked-stream-src="stream.json"> … </math-read-aloud-player>
```

`dist/manifest.json` records `initial_load_gzip_bytes` (bundle plus demo page) separately from `deferred_gzip_bytes` (the wasm), so the NFR-2 budget is measured against what a reader actually downloads before pressing play.

### Deploying to Railway

`server.mjs` is a dependency-free production server for `dist/`. It serves `.wasm` as `application/wasm`, supports byte ranges so audio seeking works, and sends `Access-Control-Allow-Origin: *` plus `Cross-Origin-Resource-Policy: cross-origin` so other pages can embed the player.

```bash
npm run build
npm run start:prod          # http://localhost:8000
```

On Railway, create a project from this repository. `railway.json` selects the `Dockerfile`, which builds the bundle and serves only `dist/` and `server.mjs`. Railway injects `PORT`; the server reads it. The healthcheck is `/manifest.json`.

Set `CROSS_ORIGIN_ISOLATED=true` only if you need the optional MOSS neural engine, which requires `SharedArrayBuffer`. It is off by default because it restricts which cross-origin resources the page may load.

### Keyboard shortcuts

Every shortcut uses a physical key position or a navigation key, so it works the same on an Arabic, Polish, AZERTY or QWERTZ keyboard. Nothing depends on the English letter printed on the key.

| Key                          | Action                                               |
| ---------------------------- | ---------------------------------------------------- |
| `Space`                      | Play or pause                                        |
| `PageDown`                   | Next block                                           |
| `PageUp`                     | Previous block                                       |
| `Home`                       | First block                                          |
| `End`                        | Last block                                           |
| `Shift` + `→`                | Skip 5 seconds forward (moves one block in TTS mode) |
| `Shift` + `←`                | Skip 5 seconds back (moves one block in TTS mode)    |
| `+` or `=`                   | Faster                                               |
| `-`                          | Slower                                               |
| `0`–`9`                      | Jump to 0 %–90 % of the document                     |
| `R`                          | Replay the current equation                          |
| `M`                          | Mute the narration                                   |
| `C`                          | Toggle high contrast                                 |
| `S`                          | Open or close the settings panel                     |
| `F`                          | Collapse or expand the player                        |
| `N` / `Shift` + `N`          | Next / previous equation                             |
| `E`                          | Read equations only (on/off)                         |
| `O`                          | Focus mode: dim everything but the current block     |
| `B`                          | Resume from the last position read on this page      |
| `?`                          | Open the keyboard shortcut help dialog               |
| `Escape`                     | Close the settings panel                             |
| `Enter` / `Space` on a block | Play from that block                                 |
| `↑` `↓` `←` `→` on a block   | Move focus between blocks                            |

Shortcuts are ignored while focus is inside a text field, a select or a slider, so typing and adjusting a control never triggers playback. `Ctrl`, `Meta` and `Alt` combinations are left to the browser.

### Manual verification checklist

1. Start `python3 local-server.py`; in DevTools, confirm `crossOriginIsolated` is `true` and requests are served from the project origin.
2. Confirm Browser is selected by default and the existing narration/math speech flow still works.
3. With no MOSS files installed, select Neural. Confirm the progress UI appears briefly, the missing-manifest error is logged, Browser is reselected, and speech falls back without leaving the human audio paused.
4. With the shipped models, select Neural and confirm every graph and `.data` file loads, ONNX sessions are created, and tokenizer output contains no unknown tokens.
5. Generate test speech and listen to the WAV; confirm the 48 kHz waveform has audible output and that the human narration resumes after audio ends.
6. Test `lang="pl"` and `lang="ar"`; confirm the spoken text is Polish/Arabic rather than English words around foreign identifiers. Arabic uses the English reference voice because the manifest ships no Arabic voice.
7. Test missing/corrupt model files and inference failures; confirm the logged error leads back to browser `speechSynthesis`.

## Player controls

The bar collapses to a compact pill with the chevron button, and the choice is remembered
in `localStorage` (`readaloud:collapsed`). Collapsed, only play/pause and the expand toggle
remain, so the bar stops covering the document.

Keyboard: Space toggles playback, Shift+Left/Right nudges the audio by five seconds, Enter
or Space on a paragraph or equation seeks to it, and Up/Down (or Left/Right) move between
blocks through a roving tabindex. The active block carries `aria-current="true"`.

## Component attributes

| Attribute                             | Purpose                                                          |
| ------------------------------------- | ---------------------------------------------------------------- |
| `audio-src`                           | Single narration source (legacy shorthand).                      |
| `marked-stream-src`                   | Timeline JSON.                                                   |
| `build-version`                       | Cache-busting stamp appended to wasm, rules and stream requests. |
| `analytics`                           | `off` disables every analytics sink.                             |
| `analytics-endpoint`                  | URL that receives one JSON POST per event.                       |
| `moss-manifest-src`, `moss-codec-src` | Experimental neural engine assets.                               |
| `sus`                                 | `end` shows the SUS questionnaire once the document is finished. |

`<source slot="audio" src="..." label="...">` children offer several narrations; the first is
the default. `audio-src`, `marked-stream-src` and `build-version` are observed, so changing
them at runtime reloads the player.

The element has no built-in media: it never requests `audio.mp3` or `stream.json` on its own.
Give it a `marked-stream-src`, an `audio-src` or a slotted `<source>`, or set
`narration="tts"` to speak the page with browser speech and no audio file at all. With no
`marked-stream-src`, the player derives a timeline from the content: paragraphs, list items,
headings, table cells, quotes and `<math>` elements become one segment each in document
order. Only the equations need an `id`; any other block gets a stable generated one
(`readaloud-block-N`) so it can still be highlighted and seeked. A paragraph that contains
MathML is spoken without the equation's text, and the equation is read by the math reader
as its own segment. A missing source is reported on the console and in the event log, not
read aloud.

## Events

`readaloud:event` is dispatched on the element (bubbles, composed) with
`detail = { name, properties }`. Names: `PLAY_START`, `PAUSE`, `SEEK`, `MATH_REPLAY`,
`PARAM_CHANGE` (with `param` and `value`), plus `state_changed`, `stream_*` and `math_*`.
Every event carries the full adjustment snapshot.

Research events: `first_adjustment` (once, with `ms_to_first_adjustment` and
`ms_after_first_play`), `profile_switched`, `profile_saved`, `profile_reset`,
`a11y_issue_reported` (`message`, `active_id`), `sus_opened`, `sus_submitted` (`score`
0–100 and the ten `answers`), `help_opened` and `bookmark_resumed`. The snapshot carries
`adjustment_count`, `replay_count`, `profile` and `ms_since_load`.

## Accessibility features

- **Math speech:** verbosity, ClearSpeak/SimpleSpeak, capital letters, pause length,
  literal vs. intent reading, plus speed, pitch and volume for every utterance.
- **Read equations only** (`E`) skips text blocks in TTS mode and jumps the recording to
  the next equation in audio mode. `N` / `Shift+N` move between equations.
- **Highlight style:** coloured background, underline or bold, so the highlight does not
  rely on colour alone (WCAG 1.4.1). **Highlight unit:** block, sentence or word; sentence
  and word use the CSS Custom Highlight API in TTS mode and need no DOM changes.
- **Focus mode** (`O`) dims every block except the one being read.
- **Profiles:** Default, Exam, Skim, Deep reading and Equations only, plus named profiles
  saved to `localStorage` (`readaloud:profiles`). Reset returns to the defaults.
- **Screen readers:** each equation gets `aria-describedby` pointing at a hidden element
  that holds the same verbalization the TTS speaks (authored `speech_text`, then MathCAT,
  then the MathML `alttext` attribute).
- **Bookmark:** the last block read is stored per page; `B` resumes there.
- **Feedback:** the settings panel can report an accessibility problem and open the
  ten-item System Usability Scale; both arrive as events.
- `prefers-reduced-motion` turns off smooth scrolling and transitions.

See [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md) for the WCAG 2.1 AA conformance table
and the assistive-technology test matrix, and [docs/deck.html](docs/deck.html) for the
five-slide project presentation.

## Marked stream

`stream.schema.json` is the normative schema. `validateStream()` rejects duplicate ids,
non-numeric or inverted timestamps and a missing `segments` array, and warns on overlaps,
unknown versions and unknown types. Metadata (`title`, `author`, `audio.src`) is read; when
no `audio-src` is given, `metadata.audio.src` supplies the narration.

## Development

```bash
npm install
npm run lint
npm run format:check
npm run test:unit      # node --test, pure helpers
npm run test:browser   # headless Chromium, source and dist bundles
npm run build          # dist/ plus manifest.json with raw and gzip sizes
npm start              # local server with COOP/COEP
```

`npm run test:browser` needs a Chromium binary; set `CHROME_BIN` if it is not `chromium`.

## Known shortfall: NFR-2 budget

`npm run build` records the initial load in `dist/manifest.json`. The bundle is about
74 KiB of JavaScript (22 KiB gzip), but `mathcat_bg.wasm` is 4.3 MiB (1.8 MiB gzip), so the
initial load is roughly 1.85 MiB gzip against the 1 MiB budget. Meeting NFR-2 needs a
smaller MathCAT build or deferring the wasm until the first math segment is reached.
