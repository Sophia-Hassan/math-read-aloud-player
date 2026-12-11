import initWasm, { initMathCAT, mathmlToSpeech } from './mathcat.js';
// optional lazy MOSS integration (browser speech remains default).
import { MossTTSEngine } from './moss-tts-engine.js';
// Arabic MathML is verbalized locally when the Arabic MathCAT rules are unavailable.
import { mathmlToArabicSpeech } from './arabic-math.js';
// pure stream/speech helpers live in their own module so they can be unit-tested in Node without a.
import {
    validateStream as validateStreamData,
    splitForPauses as splitPauses,
    nextSpeed,
    prevSpeed,
} from './stream-utils.js';
// the player chrome is translatable; the document keeps its own lang.
import { applyTranslations, direction, resolveLang, translate } from './i18n.js';
import {
    BUILTIN_PROFILES,
    buildTextMap,
    describeStructure,
    resolvePreset,
    resolveProfile,
    sentenceSpans,
    susScore,
    wordSpanAt,
} from './a11y-features.js';

// Arabic rules are not compiled into the wasm, so they load from the module URL.
const ARABIC_RULES_DIR = new URL('./Rules/Languages/ar/', import.meta.url);

// Build stamp appended to asset URLs so a stale cached wasm is never served.
const DEFAULT_BUILD_VERSION = '2026-11-24';
// the adjustment profile that survives a reload.
const PROFILE_KEYS = [
    'preferredVoice',
    'verbosity',
    'speechStyle',
    'pauseLength',
    'capitalLetters',
    'literalReading',
    'currentSpeed',
    'volume',
    'ttsEngine',
    'isHighContrast',
    'pitch',
    'mathOnly',
    'highlightStyle',
    'highlightGranularity',
    'focusMode',
    'shortcutsEnabled',
    'structurePreview',
    'profileName',
];
const ARABIC_RULE_FILES = [
    'definitions.yaml',
    'ClearSpeak_Rules.yaml',
    'SimpleSpeak_Rules.yaml',
    'SharedRules/default.yaml',
    'SharedRules/general.yaml',
    'SharedRules/geometry.yaml',
    'SharedRules/linear-algebra.yaml',
    'SharedRules/calculus.yaml',
    'navigate.yaml',
    'unicode.yaml',
    'overview.yaml',
];

async function loadArabicRules(buildVersion = DEFAULT_BUILD_VERSION) {
    const entries = await Promise.all(
        ARABIC_RULE_FILES.map(async (name) => {
            const response = await fetch(new URL(`${name}?v=${encodeURIComponent(buildVersion)}`, ARABIC_RULES_DIR));
            if (!response.ok) throw new Error(`HTTP ${response.status} for ${name}`);
            return [name, await response.text()];
        }),
    );
    return Object.fromEntries(entries);
}

class MathReadAloudPlayer extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this.segments = [];
        this.streamMetadata = {};
        this.isSpeakingMath = false;
        this.mathcatReady = false;
        // index of the segment being spoken in TTS narration mode.
        this.ttsCursor = 0;
        // bumped on every seek or restart so a superseded speech chain stops.
        this.ttsGeneration = 0;
        // shared promise for the deferred wasm load.
        this.mathcatPromise = null;
        this.currentSpeed = 1.0;
        this.volume = 1;
        // user-selectable speech parameters.
        this.preferredVoice = null;
        this.verbosity = 'Medium';
        this.speechStyle = 'ClearSpeak';
        this.pauseFactor = 100;
        this.pauseLength = 0.6;
        // capitalisation and literality.
        this.capitalLetters = 'word';
        this.literalReading = false;
        this.activeId = null;
        this.isHighContrast = false;
        this.isCollapsed = false;
        // explicit playback state instead of inferring it from audio.paused.
        this.state = 'IDLE';
        this.syncFrame = null;
        this.ttsEngine = 'browser'; // 'browser' or 'neural'
        this.mossTTS = null; // initialized lazily on Neural selection.
        this.mathcatLang = null; // MathCAT keeps one active rule language.
        this.arabicRules = null; // Arabic rule files loaded from Rules/Languages/ar.
        // math-only pause/replay state.
        this.currentMathSegment = null;
        this.currentMathText = null;
        this.mathPaused = false;
        this.mathPausedRemaining = null;
        this.mathSpeechCtx = null;
        this.pitch = 1;
        this.mathOnly = false;
        this.highlightStyle = 'background';
        this.highlightGranularity = 'block';
        this.focusMode = false;
        this.shortcutsEnabled = true;
        this.structurePreview = false;
        this.presetName = 'none';
        this.eventLog = [];
        this.profileName = 'default';
        // research telemetry: when the page loaded, first play, first adjustment, counters.
        this.loadedAt = Date.now();
        this.firstPlayAt = null;
        this.firstAdjustmentAt = null;
        this.adjustmentCount = 0;
        this.replayCount = 0;
        this.susShown = false;
    }

    connectedCallback() {
        // every listener is registered against this controller so a re-mount cannot stack duplicate handlers.
        this.abort = new AbortController();
        this.shadowRoot.innerHTML = `
            <style>
                :host { 
                    display: block; 
                    padding-bottom: 120px; 
                    font-family: system-ui, -apple-system, sans-serif;
                }

                /* border-box everywhere, so padding never widens the fixed bar. */
                :host, :host * , :host *::before, :host *::after { box-sizing: border-box; }
                
                .player-bar {
                    --bg-color: #1e1e1e;
                    --text-color: #ffffff;
                    --accent-color: #4da6ff;
                    --btn-hover: #333333;
                    --track-bg: #444444;
                    --border-color: #333333;

                    position: fixed;
                    bottom: 24px;
                    left: 50%;
                    transform: translateX(-50%);
                    width: calc(100% - 48px);
                    max-width: 800px;
                    background: var(--bg-color);
                    border: 1px solid var(--border-color);
                    border-radius: 50px;
                    box-shadow: 0 10px 30px rgba(0,0,0,0.3);
                    padding: 12px 24px;
                    display: flex;
                    gap: 16px;
                    align-items: center;
                    z-index: 9999;
                    transition: all 0.3s ease;
                }

                .player-bar.high-contrast {
                    --bg-color: #000000;
                    --text-color: #ffffff;
                    --accent-color: #ffff00;
                    --btn-hover: #333333;
                    --track-bg: #555555;
                    --border-color: #ffffff;
                    border: 2px solid var(--border-color);
                    box-shadow: 0 0 0 4px #000000;
                }

                /* collapsed mode shrinks the bar to a compact pill so it stops covering the document. */
                .player-bar.collapsed {
                    width: auto;
                    max-width: none;
                    padding: 8px 12px;
                    gap: 8px;
                    border-radius: 40px;
                }
                .player-bar.collapsed #prev-btn,
                .player-bar.collapsed #next-btn,
                .player-bar.collapsed #math-replay-btn,
                .player-bar.collapsed #math-pause-btn,
                .player-bar.collapsed .progress-container,
                .player-bar.collapsed #settings-btn,
                .player-bar.collapsed #contrast-btn,
                .player-bar.collapsed #speed-btn { display: none; }
                .player-bar.collapsed #play-btn { width: 40px; height: 40px; }
                .player-bar.collapsed #collapse-btn svg { transform: rotate(180deg); }

                button { 
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    width: 40px;
                    height: 40px;
                    border: none;
                    border-radius: 50%;
                    background: transparent;
                    color: var(--text-color);
                    cursor: pointer;
                    transition: background-color 0.2s, transform 0.1s;
                }
                /* hidden must beat the flex display above, or a hidden control still shows. */
                button[hidden] { display: none !important; }
                button:hover { background: var(--btn-hover); }
                button:active { transform: scale(0.95); }
                button:focus-visible { outline: 3px solid var(--accent-color); outline-offset: 2px; }
                
                #play-btn {
                    background: var(--accent-color);
                    color: #000;
                    width: 48px;
                    height: 48px;
                }
                #play-btn:hover { opacity: 0.9; }
                
                .progress-container {
                    display: flex; 
                    align-items: center; 
                    gap: 12px; 
                    flex-grow: 1;
                }
                
                input[type="range"] {
                    -webkit-appearance: none;
                    appearance: none;
                    width: 100%;
                    height: 24px;
                    background: transparent;
                    cursor: pointer;
                }

                input[type="range"]:focus-visible {
                    outline: 3px solid var(--accent-color);
                    outline-offset: 4px;
                    border-radius: 3px;
                }
                /* settings controls need the same visible focus. */
                .settings-panel select:focus-visible,
                .settings-panel input:focus-visible {
                    outline: 3px solid var(--accent-color);
                    outline-offset: 2px;
                }
                .settings-panel fieldset { border: 1px solid #444; border-radius: 8px; padding: 8px 10px; margin: 0; min-width: 0; }
                .settings-panel legend { font-size: 12px; color: #aaa; padding: 0 4px; }
                .settings-panel select { width: 100%; max-width: 100%; margin-bottom: 8px; }
                .settings-panel label { justify-content: flex-start; }
                /* the reset action is a normal button, not a circle. */
                .settings-panel .reset-btn {
                    width: 100%;
                    height: auto;
                    padding: 8px 12px;
                    border-radius: 8px;
                    border: 1px solid #666;
                    background: transparent;
                    color: var(--text-color, #fff);
                    font: inherit;
                    font-size: 13px;
                    cursor: pointer;
                }
                .settings-panel .reset-btn:hover { background: #333; }
                .settings-panel .reset-btn:focus-visible { outline: 3px solid var(--accent-color, #4da6ff); outline-offset: 2px; }
                
                input[type="range"]::-webkit-slider-runnable-track {
                    width: 100%;
                    height: 6px;
                    background: var(--track-bg);
                    border-radius: 3px;
                }
                
                input[type="range"]::-webkit-slider-thumb {
                    -webkit-appearance: none;
                    height: 16px;
                    width: 16px;
                    border-radius: 50%;
                    background: var(--accent-color);
                    margin-top: -5px;
                    border: 2px solid var(--bg-color);
                }

                input[type="range"]::-moz-range-track {
                    width: 100%;
                    height: 6px;
                    background: var(--track-bg);
                    border-radius: 3px;
                }

                input[type="range"]::-moz-range-thumb {
                    height: 16px;
                    width: 16px;
                    border-radius: 50%;
                    background: var(--accent-color);
                    border: 2px solid var(--bg-color);
                }

                #current-time, #duration {
                    font-size: 12px; 
                    color: var(--text-color);
                    font-family: monospace; 
                    white-space: nowrap;
                }
                
                #speed-btn, #contrast-btn, #settings-btn {
                    width: auto;
                    padding: 0 12px;
                    border-radius: 16px;
                    background: var(--btn-hover);
                    font-size: 13px;
                    font-weight: 700;
                    color: var(--text-color);
                    border: 1px solid var(--border-color);
                }

                /* SETTINGS PANEL */
                .settings-panel {
                    position: fixed;
                    bottom: 90px;
                    right: 24px;
                    background: var(--bg-color, #1e1e1e);
                    color: var(--text-color, #fff);
                    padding: 16px;
                    border-radius: 12px;
                    border: 1px solid #444;
                    box-shadow: 0 4px 20px rgba(0,0,0,0.4);
                    display: none;
                    flex-direction: column;
                    gap: 12px;
                    z-index: 10000;
                    width: 300px;
                    max-width: calc(100vw - 32px);
                    max-height: calc(100vh - 120px);
                    overflow-y: auto;
                }
                .settings-panel.active { display: flex; }
                .settings-panel label { font-size: 14px; display: flex; align-items: center; gap: 8px; cursor: pointer; }
                .settings-panel h4 { margin: 0 0 8px 0; font-size: 15px; border-bottom: 1px solid #444; padding-bottom: 4px; }
                .settings-panel p { font-size: 12px; color: #aaa; margin: 0; line-height: 1.4; }
                #moss-progress { display: none; height: 8px; background: #444; border-radius: 4px; overflow: hidden; }
                #moss-progress.active { display: block; }
                #moss-progress-bar { width: 0; height: 100%; background: #4da6ff; transition: width 0.2s; }

                .sr-only {
                    position: absolute; width: 1px; height: 1px;
                    padding: 0; margin: -1px; overflow: hidden;
                    clip: rect(0, 0, 0, 0); border: 0;
                }

                @media (max-width: 750px) {
                    .player-bar { flex-wrap: wrap; padding: 12px; border-radius: 20px; bottom: 12px; }
                    .progress-container { order: 5; width: 100%; margin-top: 8px; }
                    #current-time, #duration { display: none; }
                    .settings-panel { bottom: 120px; right: 12px; width: calc(100% - 24px); }
                }

                @media (forced-colors: active) {
                    .player-bar { border: 2px solid CanvasText; background: Canvas; }
                    button { border: 2px solid ButtonText; }
                }

                /* right-to-left layout for Arabic chrome. */
                :host([dir="rtl"]) .settings-panel { right: auto; left: 24px; }
                :host([dir="rtl"]) #collapse-btn svg { transform: scaleX(-1); }
                :host([dir="rtl"]) .settings-panel label { justify-content: flex-start; }
                @media (max-width: 750px) {
                    :host([dir="rtl"]) .settings-panel { left: 12px; right: auto; }
                }

                .settings-panel textarea, .settings-panel input[type="text"] {
                    width: 100%; font: inherit; font-size: 14px; padding: 6px;
                    border-radius: 6px; border: 1px solid #666; background: #111; color: #fff;
                }
                .row { display: flex; gap: 6px; }
                .row > * { flex: 1; }
                dialog.ra-dialog {
                    max-width: min(560px, calc(100vw - 32px));
                    max-height: calc(100vh - 64px);
                    overflow-y: auto;
                    border: 2px solid #444;
                    border-radius: 12px;
                    padding: 20px;
                    font-size: 15px;
                    line-height: 1.5;
                    color: #111;
                    background: #fff;
                }
                dialog.ra-dialog::backdrop { background: rgba(0, 0, 0, 0.5); }
                dialog.ra-dialog h2 { margin: 0 0 12px; font-size: 18px; }
                dialog.ra-dialog table { border-collapse: collapse; width: 100%; }
                dialog.ra-dialog td, dialog.ra-dialog th { padding: 4px 6px; border-bottom: 1px solid #ddd; text-align: start; }
                dialog.ra-dialog kbd { border: 1px solid #999; border-radius: 4px; padding: 0 5px; font-family: inherit; }
                dialog.ra-dialog fieldset { border: 1px solid #ccc; border-radius: 8px; margin: 0 0 10px; }
                dialog.ra-dialog fieldset label { margin-inline-end: 10px; white-space: nowrap; }
                dialog.ra-dialog button { min-height: 44px; min-width: 44px; padding: 0 16px; font: inherit; cursor: pointer; }
                @media (prefers-reduced-motion: reduce) {
                    :host *, :host *::before, :host *::after { transition: none !important; animation: none !important; }
                }
                @media (prefers-contrast: more) {
                    .player-bar { border-color: #000 !important; }
                    .player-bar button { border-color: #000 !important; }
                    .settings-panel { border-color: #000 !important; }
                }
                @media (prefers-color-scheme: dark) {
                    .settings-panel { background: #1b1b1b; color: #f2f2f2; }
                    .settings-panel fieldset { border-color: #666; }
                    dialog.ra-dialog { background: #1b1b1b; color: #f2f2f2; border-color: #888; }
                    dialog.ra-dialog td, dialog.ra-dialog th { border-bottom-color: #444; }
                }
            </style>

            <div class="player-bar" id="player-bar" role="toolbar" aria-label="Audio Player Controls" aria-controls="player-content">
                <button id="prev-btn" aria-label="Previous section" title="Previous section" data-i18n-aria="previousSection" data-i18n-title="previousSection">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
                </button>
                <button id="play-btn" aria-label="Play" aria-pressed="false" title="Play or pause (Space)" data-i18n-aria="play" data-i18n-title="playOrPause">
                    <svg id="play-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                </button>
                <button id="next-btn" aria-label="Next section" title="Next section" data-i18n-aria="nextSection" data-i18n-title="nextSection">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
                </button>
                <!-- math-only pause and replay, so an equation can be re-heard without rewinding the narration. -->
                <button id="math-replay-btn" aria-label="Replay current equation" title="Replay current equation" data-i18n-aria="replayEquation" data-i18n-title="replayEquation" disabled>
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M12 5V1L7 6l5 5V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/></svg>
                </button>
                <!-- equation pause is only shown while an equation is being spoken, so it never duplicates the main pause. -->
                <button id="math-pause-btn" aria-label="Pause equation speech" aria-pressed="false" title="Pause equation speech" data-i18n-aria="pauseEquation" data-i18n-title="pauseEquation" hidden>
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 2a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM9 8h2v8H9zm4 0h2v8h-2z"/></svg>
                </button>
                
                <div class="progress-container">
                    <span id="current-time">0:00</span>
                    <input type="range" id="progress-bar" value="0" min="0" max="100" step="0.1" aria-label="Audio progress" aria-valuetext="0:00" data-i18n-aria="audioProgress">
                    <span id="duration">0:00</span>
                </div>
                
                <!-- aria-controls ties each toggle to what it changes; emoji spans are hidden from AT. -->
                <button id="settings-btn" aria-label="Speech settings" aria-haspopup="true" aria-expanded="false" aria-controls="settings-panel" title="Speech settings" data-i18n-aria="speechSettings" data-i18n-title="speechSettings"><span aria-hidden="true">⚙️</span></button>
                <button id="contrast-btn" aria-label="Enable high contrast" aria-pressed="false" title="High contrast" data-i18n-aria="enableHighContrast" data-i18n-title="highContrast"><span aria-hidden="true">🌓</span></button>
                <button id="speed-btn" aria-label="Playback speed: 1x" title="Playback speed" data-i18n-aria="playbackSpeed" data-i18n-title="playbackSpeed"><span aria-hidden="true">1.0x</span></button>
                <!-- collapse toggle keeps the bar out of the way of the text. -->
                <button id="collapse-btn" aria-label="Collapse player" aria-expanded="true" aria-controls="player-bar" title="Collapse player" data-i18n-aria="collapsePlayer" data-i18n-title="collapsePlayer">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z"/></svg>
                </button>
                <span id="status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></span>
            </div>

            <!-- Settings panel now exposes experimental neural mode and loading status. -->
            <div class="settings-panel" id="settings-panel" role="group" aria-labelledby="settings-heading">
                <h4 id="settings-heading" data-i18n="speechSettings">Speech settings</h4>
                <!-- the engine radios need a group name for AT. -->
                <fieldset id="tts-engine-group">
                    <legend data-i18n="speechEngine">Speech engine</legend>
                    <label>
                        <input type="radio" name="tts-engine" value="browser" checked>
                        <span data-i18n="engineBrowser">Browser (instant)</span>
                    </label>
                    <label>
                        <input type="radio" name="tts-engine" value="neural">
                        <span data-i18n="engineNeural">MOSS neural (experimental)</span>
                    </label>
                </fieldset>
                <div id="moss-progress" role="progressbar" aria-label="MOSS model loading" aria-valuemin="0" aria-valuemax="100" data-i18n-aria="mossLoading">
                    <div id="moss-progress-bar"></div>
                </div>
                <p id="moss-progress-label" aria-live="polite" data-i18n="mossDefaultHint">Browser speech is the default. Neural mode needs local MOSS models.</p>
                <!-- choose between the element's audio sources. -->
                <fieldset id="audio-source-group" hidden>
                    <legend data-i18n="audioSource">Audio source</legend>
                    <div id="audio-source-options"></div>
                </fieldset>

                <!-- narration volume, named in the technology stack. -->
                <fieldset id="volume-group">
                    <legend data-i18n="volume">Volume</legend>
                    <label for="volume-slider" data-i18n="narrationVolume">Narration volume</label>
                    <input type="range" id="volume-slider" min="0" max="1" step="0.05" value="1" aria-label="Narration volume" data-i18n-aria="narrationVolume">
                </fieldset>

                <!-- voice, verbosity, speech style and pause length. -->
                <fieldset id="voice-group">
                    <legend data-i18n="voice">Voice</legend>
                    <label for="voice-select" data-i18n="systemVoice">System voice</label>
                    <select id="voice-select">
                        <option value="" data-i18n="autoVoice">Automatic (match the text language)</option>
                    </select>
                </fieldset>

                <fieldset id="math-speech-group">
                    <legend data-i18n="mathSpeech">Math speech</legend>
                    <label for="verbosity-select" data-i18n="verbosity">Verbosity</label>
                    <select id="verbosity-select">
                        <option value="Terse" data-i18n="terse">Terse</option>
                        <option value="Medium" selected data-i18n="medium">Medium</option>
                        <option value="Verbose" data-i18n="verbose">Verbose</option>
                    </select>

                    <label for="style-select" data-i18n="ruleSet">Rule set</label>
                    <select id="style-select">
                        <option value="ClearSpeak" selected>ClearSpeak</option>
                        <option value="SimpleSpeak">SimpleSpeak</option>
                    </select>

                    <label for="pause-select" data-i18n="pauseBetweenClauses">Pause between clauses</label>
                    <select id="pause-select">
                        <option value="0" data-i18n="none">None</option>
                        <option value="0.3" data-i18n="short">Short</option>
                        <option value="0.6" selected data-i18n="medium">Medium</option>
                        <option value="1" data-i18n="long">Long</option>
                    </select>

                    <!-- capitalisation and literality. -->
                    <label for="caps-select" data-i18n="capitalLetters">Capital letters</label>
                    <select id="caps-select">
                        <option value="word" selected data-i18n="capsWord">Say "cap" before the letter</option>
                        <option value="silent" data-i18n="capsSilent">Do not announce capitals</option>
                    </select>

                    <label for="literal-select" data-i18n="readingMode">Reading mode</label>
                    <select id="literal-select">
                        <option value="intent" selected data-i18n="intentMode">Meaning (use math intent)</option>
                        <option value="literal" data-i18n="literalMode">Literal (read the symbols)</option>
                    </select>
                </fieldset>
                <fieldset id="pitch-group">
                    <legend data-i18n="pitch">Pitch</legend>
                    <label for="pitch-slider" data-i18n="voicePitch">Voice pitch</label>
                    <input type="range" id="pitch-slider" min="0.5" max="2" step="0.1" value="1">
                </fieldset>

                <fieldset id="reading-group">
                    <legend data-i18n="readingAids">Reading aids</legend>
                    <label><input type="checkbox" id="math-only-toggle"> <span data-i18n="mathOnly">Read equations only</span></label>
                    <label><input type="checkbox" id="focus-mode-toggle"> <span data-i18n="focusMode">Focus mode (dim other text)</span></label>
                    <label for="highlight-style-select" data-i18n="highlightStyle">Highlight style</label>
                    <select id="highlight-style-select">
                        <option value="background" data-i18n="hlBackground">Coloured background</option>
                        <option value="underline" data-i18n="hlUnderline">Underline (no colour)</option>
                        <option value="bold" data-i18n="hlBold">Bold text (no colour)</option>
                    </select>
                    <label for="granularity-select" data-i18n="highlightGranularity">Highlight unit</label>
                    <select id="granularity-select">
                        <option value="block" data-i18n="granBlock">Whole block</option>
                        <option value="sentence" data-i18n="granSentence">Sentence</option>
                        <option value="word" data-i18n="granWord">Word</option>
                    </select>
                    <p data-i18n="granularityHint">Sentence and word highlighting work with browser speech.</p>
                    <label><input type="checkbox" id="shortcuts-toggle" checked> <span data-i18n="shortcutsEnabled">Single-key shortcuts</span></label>
                    <p data-i18n="shortcutsHint">Turn off to stop single keys like E or M from acting while you type elsewhere on the page.</p>
                    <label><input type="checkbox" id="structure-preview-toggle"> <span data-i18n="structurePreview">Announce structure before reading</span></label>
                </fieldset>

                <fieldset id="profile-group">
                    <legend data-i18n="profiles">Profiles</legend>
                    <label for="preset-select" data-i18n="preset">Disability preset</label>
                    <select id="preset-select">
                        <option value="none" data-i18n="presetNone">No preset</option>
                        <option value="blindness" data-i18n="presetBlindness">Blindness</option>
                        <option value="lowVision" data-i18n="presetLowVision">Low vision</option>
                        <option value="learning" data-i18n="presetLearning">Learning disability</option>
                    </select>
                    <label for="profile-select" data-i18n="profile">Profile</label>
                    <select id="profile-select"></select>
                    <label for="profile-name" data-i18n="saveProfileAs">Save current settings as</label>
                    <div class="row">
                        <input type="text" id="profile-name" maxlength="40">
                        <button type="button" id="save-profile-btn" class="reset-btn" data-i18n="save">Save</button>
                    </div>
                </fieldset>

                <!-- one action returns every adjustment to its default. -->
                <button type="button" id="reset-profile-btn" class="reset-btn" data-i18n="resetDefaults">Reset to defaults</button>

                <fieldset id="feedback-group">
                    <legend data-i18n="feedback">Feedback</legend>
                    <label for="issue-text" data-i18n="reportIssue">Report an accessibility problem</label>
                    <textarea id="issue-text" rows="3" maxlength="1000"></textarea>
                    <button type="button" id="report-issue-btn" class="reset-btn" data-i18n="send">Send</button>
                    <button type="button" id="open-sus-btn" class="reset-btn" data-i18n="rateUsability">Rate this player (SUS)</button>
                    <button type="button" id="open-help-btn" class="reset-btn" data-i18n="keyboardHelp">Keyboard shortcuts (?)</button>
                    <button type="button" id="export-session-btn" class="reset-btn" data-i18n="exportSession">Download session log</button>
                </fieldset>
            </div>

            <dialog id="help-dialog" class="ra-dialog" aria-labelledby="help-title">
                <h2 id="help-title" data-i18n="keyboardHelpTitle">Keyboard shortcuts</h2>
                <table>
                    <tbody>
                        <tr><td><kbd>Space</kbd></td><td data-i18n="play">Play</td></tr>
                        <tr><td><kbd>PageDown</kbd> / <kbd>PageUp</kbd></td><td data-i18n="nextPrevSection">Next / previous section</td></tr>
                        <tr><td><kbd>N</kbd> / <kbd>Shift</kbd>+<kbd>N</kbd></td><td data-i18n="nextPrevEquation">Next / previous equation</td></tr>
                        <tr><td><kbd>Home</kbd> / <kbd>End</kbd></td><td data-i18n="firstLast">First / last section</td></tr>
                        <tr><td><kbd>0</kbd>–<kbd>9</kbd></td><td data-i18n="jumpTenth">Jump to a tenth of the document</td></tr>
                        <tr><td><kbd>Shift</kbd>+<kbd>←</kbd> / <kbd>→</kbd></td><td data-i18n="nudgeHelp">Back / forward a little</td></tr>
                        <tr><td><kbd>+</kbd> / <kbd>-</kbd></td><td data-i18n="playbackSpeed">Playback speed</td></tr>
                        <tr><td><kbd>R</kbd></td><td data-i18n="replayEquation">Replay current equation</td></tr>
                        <tr><td><kbd>E</kbd></td><td data-i18n="mathOnly">Read equations only</td></tr>
                        <tr><td><kbd>O</kbd></td><td data-i18n="focusMode">Focus mode</td></tr>
                        <tr><td><kbd>B</kbd></td><td data-i18n="resumeBookmark">Resume where you stopped</td></tr>
                        <tr><td><kbd>M</kbd></td><td data-i18n="muteHelp">Mute</td></tr>
                        <tr><td><kbd>C</kbd></td><td data-i18n="highContrast">High contrast</td></tr>
                        <tr><td><kbd>S</kbd></td><td data-i18n="speechSettings">Speech settings</td></tr>
                        <tr><td><kbd>F</kbd></td><td data-i18n="collapsePlayer">Collapse player</td></tr>
                        <tr><td><kbd>?</kbd></td><td data-i18n="keyboardHelpTitle">Keyboard shortcuts</td></tr>
                    </tbody>
                </table>
                <form method="dialog"><button data-i18n="close">Close</button></form>
            </dialog>

            <dialog id="sus-dialog" class="ra-dialog" aria-labelledby="sus-title">
                <h2 id="sus-title" data-i18n="susTitle">How easy was this player to use?</h2>
                <p data-i18n="susIntro">1 = strongly disagree, 5 = strongly agree.</p>
                <form id="sus-form" method="dialog"></form>
            </dialog>
            
            <div id="player-content" role="region" aria-label="Document content" data-i18n-aria="documentContent">
                <slot></slot>
            </div>

            <audio id="audio-player"></audio>
        `;

        const lightDomStyle = document.createElement('style');
        lightDomStyle.textContent = `
            math-read-aloud-player [id] { 
                cursor: pointer; 
                scroll-margin-bottom: 120px; 
                scroll-margin-top: 20px;
                transition: all 0.3s ease;
            }
            math-read-aloud-player [id]:focus-visible {
                outline: 3px solid #005fcc;
                outline-offset: 4px;
                border-radius: 4px;
            }
            /* block highlighting paints a range through ::highlight, so the page DOM and its layout never move. */
            math-read-aloud-player ::highlight(readaloud-block) {
                background-color: #fff3cd;
                color: #856404;
            }
            /* fallback without the CSS Custom Highlight API: a class on the block itself, with no padding or
               box-shadow, so nothing reflows. */
            math-read-aloud-player .highlight-text { 
                background-color: #fff3cd !important; 
                color: #856404 !important;
                box-decoration-break: clone;
                -webkit-box-decoration-break: clone;
                border-radius: 3px;
            }
            math-read-aloud-player .highlight-math { 
                background-color: #fff3cd !important; 
                outline: 4px solid #ffc107 !important;
                outline-offset: 2px;
                border-radius: 4px;
            }
            math-read-aloud-player.high-contrast-active ::highlight(readaloud-block) {
                background-color: #ffff00;
                color: #000000;
            }
            math-read-aloud-player.high-contrast-active .highlight-text,
            math-read-aloud-player.high-contrast-active .highlight-math { 
                background-color: #ffff00 !important;
                color: #000000 !important;
                outline-color: #ffff00 !important;
                box-shadow: none !important;
            }
            @media (forced-colors: active) {
                math-read-aloud-player ::highlight(readaloud-block) {
                    background-color: Highlight;
                    color: HighlightText;
                }
                math-read-aloud-player .highlight-text,
                math-read-aloud-player .highlight-math {
                    background-color: Highlight;
                    color: HighlightText;
                }
            }
            /* non-colour highlight styles (WCAG 1.4.1). */
            math-read-aloud-player.hl-underline ::highlight(readaloud-block) {
                background-color: transparent;
                color: inherit;
                text-decoration: underline 3px;
                text-underline-offset: 4px;
            }
            math-read-aloud-player.hl-underline .highlight-text {
                background-color: transparent !important;
                color: inherit !important;
                box-shadow: none;
                text-decoration: underline 3px;
                text-underline-offset: 4px;
            }
            math-read-aloud-player.hl-underline .highlight-math {
                background-color: transparent !important;
                outline: none !important;
                box-shadow: inset 0 -4px 0 currentColor;
            }
            math-read-aloud-player.hl-bold .highlight-text {
                background-color: transparent !important;
                color: inherit !important;
                box-shadow: none;
                font-weight: 700;
            }
            math-read-aloud-player.hl-bold .highlight-math {
                background-color: transparent !important;
                outline: 3px dashed currentColor !important;
            }
            math-read-aloud-player.hl-sub ::highlight(readaloud-sub) {
                background-color: #ffc107;
                color: #000;
            }
            math-read-aloud-player.hl-sub.hl-underline ::highlight(readaloud-sub),
            math-read-aloud-player.hl-sub.hl-bold ::highlight(readaloud-sub) {
                background-color: transparent;
                color: inherit;
                text-decoration: underline 3px;
            }
            /* focus mode dims every block except the one being read. */
            math-read-aloud-player.focus-mode [id]:not([aria-current]):not(:has([aria-current])) {
                opacity: 0.35;
            }
            math-read-aloud-player.focus-mode [id] [id] { opacity: 1; }
            math-read-aloud-player .readaloud-desc { display: none; }
            @media (prefers-reduced-motion: reduce) {
                math-read-aloud-player [id] { transition: none; }
            }
        `;
        document.head.appendChild(lightDomStyle);
        this.lightDomStyle = lightDomStyle;

        this.playerBar = this.shadowRoot.getElementById('player-bar');
        this.audio = this.shadowRoot.getElementById('audio-player');
        this.playBtn = this.shadowRoot.getElementById('play-btn');
        this.playIcon = this.shadowRoot.getElementById('play-icon');
        this.prevBtn = this.shadowRoot.getElementById('prev-btn');
        this.nextBtn = this.shadowRoot.getElementById('next-btn');
        this.mathReplayBtn = this.shadowRoot.getElementById('math-replay-btn');
        this.mathPauseBtn = this.shadowRoot.getElementById('math-pause-btn');
        this.speedBtn = this.shadowRoot.getElementById('speed-btn');
        this.contrastBtn = this.shadowRoot.getElementById('contrast-btn');
        this.settingsBtn = this.shadowRoot.getElementById('settings-btn');
        this.collapseBtn = this.shadowRoot.getElementById('collapse-btn');
        this.contentRegion = this.shadowRoot.getElementById('player-content');
        this.volumeSlider = this.shadowRoot.getElementById('volume-slider');
        this.settingsPanel = this.shadowRoot.getElementById('settings-panel');
        this.status = this.shadowRoot.getElementById('status');
        this.mossProgress = this.shadowRoot.getElementById('moss-progress');
        this.mossProgressBar = this.shadowRoot.getElementById('moss-progress-bar');
        this.mossProgressLabel = this.shadowRoot.getElementById('moss-progress-label');
        this.progressBar = this.shadowRoot.getElementById('progress-bar');
        this.currentTimeDisplay = this.shadowRoot.getElementById('current-time');
        this.durationDisplay = this.shadowRoot.getElementById('duration');

        this.playBtn.addEventListener('click', () => this.togglePlay());
        this.prevBtn.addEventListener('click', () => this.skipPrevious());
        this.nextBtn.addEventListener('click', () => this.skipNext());
        this.mathReplayBtn.addEventListener('click', () => this.replayMath());
        this.mathPauseBtn.addEventListener('click', () => this.toggleMathPause());
        this.speedBtn.addEventListener('click', () => this.cycleSpeed());
        this.contrastBtn.addEventListener('click', () => this.toggleContrast());
        this.settingsBtn.addEventListener('click', () => this.toggleSettings());
        this.collapseBtn.addEventListener('click', () => this.toggleCollapsed());
        // switching engines initializes MOSS lazily and restores browser mode on failure.
        this.shadowRoot.querySelectorAll('input[name="tts-engine"]').forEach((radio) => {
            radio.addEventListener('change', async () => {
                this.ttsEngine = radio.value;
                this.logParam('tts_engine', this.ttsEngine);
                if (this.ttsEngine === 'neural') {
                    try {
                        await this.initMossTTS();
                    } catch (error) {
                        console.error('MOSS TTS initialization failed; using browser speech:', error);
                        this.ttsEngine = 'browser';
                        this.shadowRoot.querySelector('input[name="tts-engine"][value="browser"]').checked = true;
                        this.mossProgressLabel.textContent = this.t('mossUnavailable');
                        this.status.textContent = this.t('neuralUnavailable');
                        this.logEvent('tts_engine_fallback', { engine: 'browser' });
                    }
                }
            });
        });

        // wire the speech settings controls.
        this.setupSpeechSettings();
        this.setupA11yControls();

        this.audio.addEventListener('timeupdate', () => this.onTimeUpdate(), { signal: this.abort.signal });
        this.audio.addEventListener('loadedmetadata', () => this.onMetadataLoaded(), { signal: this.abort.signal });
        this.audio.addEventListener(
            'ended',
            () => {
                this.resetPlayer();
                this.maybeOpenSus();
            },
            { signal: this.abort.signal },
        );

        this.progressBar.addEventListener('input', () => {
            this.audio.currentTime = this.progressBar.value;
        });

        // translate the chrome before the first paint of the controls.
        this.applyUiLanguage();
        this.init();
    }

    // the element is reactive to its attributes, so an embedder can swap document or audio.
    static get observedAttributes() {
        return ['audio-src', 'marked-stream-src', 'build-version', 'lang', 'narration'];
    }

    attributeChangedCallback(name, oldValue, newValue) {
        if (oldValue === newValue || !this.isConnected || !this.abort) return;
        // switching the UI language re-renders the chrome without a reload.
        if (name === 'lang') {
            this.applyUiLanguage();
            return;
        }
        if (name === 'audio-src') {
            this.setupAudioSources();
            return;
        }
        if (name === 'marked-stream-src' || name === 'build-version') {
            this.reload();
        }
    }

    async reload() {
        this.stopSyncLoop();
        this.cancelMathSpeech();
        this.activeId = null;
        this.updateHighlight(null);
        await this.loadStream();
        this.setupAudioSources();
        this.setupInteractions();
        this.logEvent('player_reloaded', { segments: this.segments.length });
    }

    disconnectedCallback() {
        this.stopSyncLoop();
        this.cancelMathSpeech();
        try {
            this.audio?.pause();
        } catch (error) {
            console.warn('Could not pause audio on disconnect:', error);
        }
        this.abort?.abort();
        this.abort = null;
        this.lightDomStyle?.remove();
        this.lightDomStyle = null;
    }

    async init() {
        await this.loadStream();
        this.setupAudioSources();
        if (this.getAttribute('mathcat') === 'eager') {
            await this.ensureMathCAT();
        }
        this.restoreProfile();
        this.describeAllMath();
        this.setupInteractions();
        this.setCollapsed(this.storageGet('readaloud:collapsed') === 'true', { persist: false });
    }

    // like <video>, the element accepts several audio sources so an embedder can offer alternatives.
    collectAudioSources() {
        const sources = [];
        this.querySelectorAll('source[slot="audio"]').forEach((el) => {
            const src = el.getAttribute('src');
            if (!src) return;
            sources.push({
                src,
                label: el.getAttribute('label') || src.split('/').pop(),
                type: el.getAttribute('type') || '',
                lang: el.getAttribute('lang') || '',
            });
        });
        const legacy = this.getAttribute('audio-src');
        if (!sources.length && legacy) {
            // the label comes from the file name, so an embedder's track is not mislabelled "Default".
            sources.push({ src: legacy, label: legacy.split('/').pop() || legacy, type: '', lang: '' });
        }
        // fall back to metadata.audio.src from the marked stream.
        const metaSrc = this.streamMetadata?.audio?.src;
        if (!sources.length && typeof metaSrc === 'string' && metaSrc) {
            sources.push({ src: metaSrc, label: metaSrc.split('/').pop() || metaSrc, type: '', lang: '' });
        }
        return sources;
    }

    // narration="audio" plays the recorded track, narration="tts" speaks every segment.
    get narrationMode() {
        const attr = String(this.getAttribute('narration') || '').toLowerCase();
        if (attr === 'tts' || attr === 'audio') return attr;
        return this.audioSources?.length ? 'audio' : 'tts';
    }

    toggleTtsPlayback() {
        if (this.state === 'PLAYING') {
            window.speechSynthesis?.pause();
            this.setState('PAUSED');
            this.logEvent('PAUSE');
            return;
        }
        if (this.state === 'PAUSED') {
            window.speechSynthesis?.resume();
            this.setState('PLAYING');
            this.logEvent('PLAY_START');
            return;
        }
        this.setState('PLAYING');
        this.logEvent('PLAY_START');
        this.ttsGeneration += 1;
        this.ttsFailures = 0;
        this.ttsSuccesses = 0;
        this.cancelMathSpeech();
        this.speakTtsSegment(this.ttsCursor || 0);
    }

    // speak one segment, then move to the next; the highlight follows the speech.
    async speakTtsSegment(index) {
        if (this.state !== 'PLAYING') return;
        const generation = this.ttsGeneration;
        if (index < 0 || index >= this.segments.length) {
            this.finishTts();
            return;
        }
        const segment = this.segments[index];
        const element = this.findById(segment.id);
        if (!element || (this.mathOnly && segment.type !== 'math')) {
            this.speakTtsSegment(index + 1);
            return;
        }

        this.ttsCursor = index;
        this.activeId = segment.id;
        this.updateHighlight(segment.id);
        element.scrollIntoView({ behavior: this.scrollBehavior, block: 'center' });
        this.updateTtsProgress(index);

        if (segment.type === 'math') {
            this.isSpeakingMath = true;
            this.setStatus('speakingMath');
            this.logEvent('math_started', { id: segment.id });
            await this.speakMathSegment(segment);
            return;
        }

        const text = this.blockSpeechText(element);
        if (!text) {
            this.speakTtsSegment(index + 1);
            return;
        }
        await this.speakTtsText(text, element);
        // a seek during the utterance supersedes this chain.
        if (generation !== this.ttsGeneration) return;
        if (this.state !== 'PLAYING') return;
        this.speakTtsSegment(index + 1);
    }

    async speakTtsText(text, element) {
        if (this.highlightGranularity === 'block' || !window.CSS?.highlights || typeof Highlight === 'undefined') {
            return this.speakUtterance(text, element);
        }
        const { text: mapped, map } = buildTextMap(this.textNodesOf(element));
        if (this.highlightGranularity === 'sentence') {
            const generation = this.ttsGeneration;
            for (const span of sentenceSpans(mapped)) {
                if (generation !== this.ttsGeneration || this.state === 'IDLE') break;
                this.setSubHighlight(map, span, mapped);
                await this.speakUtterance(mapped.slice(span.start, span.end), element);
            }
        } else {
            await this.speakUtterance(mapped, element, (charIndex) => {
                const span = wordSpanAt(mapped, charIndex);
                if (span) this.setSubHighlight(map, span, mapped);
            });
        }
        this.clearSubHighlight();
    }

    // the readable text nodes of a block, skipping MathML annotations and generated descriptions.
    textNodesOf(element) {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) =>
                node.parentElement?.closest('annotation, annotation-xml, .readaloud-desc')
                    ? NodeFilter.FILTER_REJECT
                    : NodeFilter.FILTER_ACCEPT,
        });
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        return nodes;
    }

    // sentence and word highlighting use the CSS Custom Highlight API, so the DOM is never rewritten.
    setSubHighlight(map, span, text) {
        const first = map[span.start];
        const last = map[span.end - 1];
        if (!first || !last) return;
        const range = new Range();
        range.setStart(first.node, first.offset);
        range.setEnd(last.node, last.offset + 1);
        CSS.highlights.set('readaloud-sub', new Highlight(range));
        this.subHighlightText = text.slice(span.start, span.end);
    }

    clearSubHighlight() {
        window.CSS?.highlights?.delete('readaloud-sub');
        this.subHighlightText = null;
    }

    applyVoiceParams(utterance) {
        utterance.rate = Number(this.currentSpeed) || 1;
        utterance.pitch = Number(this.pitch) || 1;
        utterance.volume = this.audio?.muted ? 0 : Math.min(Math.max(Number(this.volume), 0), 1);
    }

    speakUtterance(text, element, onWord) {
        return new Promise((resolve) => {
            const langElement = element.closest('[lang]');
            const lang = (element.getAttribute('lang') || langElement?.getAttribute('lang') || 'en').toLowerCase();
            const baseLang = lang.split('-')[0];
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = lang;
            this.applyVoiceParams(utterance);
            if (onWord) {
                utterance.onboundary = (event) => {
                    if (event.name === 'word' || event.name === undefined) onWord(event.charIndex);
                };
            }
            const voice = this.pickVoice(baseLang, lang);
            if (voice) utterance.voice = voice;

            const token = Symbol('ttsSpeech');
            this.ttsSpeechToken = token;
            const done = () => {
                if (this.ttsSpeechToken !== token) return;
                resolve();
            };
            utterance.onend = () => {
                this.ttsSuccesses = (this.ttsSuccesses || 0) + 1;
                done();
            };
            utterance.onerror = (event) => {
                if (event?.error === 'synthesis-failed' || event?.error === 'synthesis-unavailable') {
                    this.ttsFailures = (this.ttsFailures || 0) + 1;
                }
                done();
            };
            window.speechSynthesis?.speak(utterance);
        });
    }

    updateTtsProgress(index) {
        const total = this.segments.length || 1;
        this.progressBar.value = String(((index + 1) / total) * 100);
        this.progressBar.setAttribute('aria-valuetext', `${index + 1} / ${this.segments.length}`);
        this.currentTimeDisplay.textContent = String(index + 1);
        this.durationDisplay.textContent = String(this.segments.length);
    }

    finishTts() {
        this.cancelMathSpeech();
        this.ttsGeneration += 1;
        this.isSpeakingMath = false;
        this.ttsCursor = 0;
        this.updateHighlight(null);
        this.progressBar.value = '0';
        this.currentTimeDisplay.textContent = '0';
        this.setState('IDLE');
        if (this.ttsFailures > 0 && !this.ttsSuccesses) {
            this.statusKey = 'noSpeechVoices';
            this.announce(this.t('noSpeechVoices'));
            this.logEvent('tts_unavailable', { failures: this.ttsFailures });
        }
        this.maybeOpenSus();
    }

    // sus="end" asks the System Usability Scale once, when the document has been read to the end.
    maybeOpenSus() {
        if (this.getAttribute('sus') === 'end' && !this.susShown) this.openSus();
    }

    setupAudioSources() {
        this.audioSources = this.collectAudioSources();
        // TTS narration needs no audio file; the browser speaks every segment.
        if (this.narrationMode === 'tts') {
            this.audio.removeAttribute('src');
            this.renderAudioSourcePicker();
            this.logEvent('narration_mode', { mode: 'tts' });
            return;
        }
        if (!this.audioSources.length) {
            // a missing source is the embedder's configuration problem, not something to read aloud on page load.
            console.warn('math-read-aloud-player: no audio source was provided.');
            this.logEvent('audio_source_missing');
            return;
        }
        this.activeAudioSource = 0;
        this.audio.src = this.versionedAssetUrl(this.audioSources[0].src);
        this.renderAudioSourcePicker();
        this.logEvent('audio_source_selected', {
            src: this.audioSources[0].src,
            count: this.audioSources.length,
        });
    }

    // only offer the picker when there is a real choice.
    renderAudioSourcePicker() {
        const group = this.shadowRoot.getElementById('audio-source-group');
        const options = this.shadowRoot.getElementById('audio-source-options');
        if (!group || !options) return;
        if (!this.audioSources || this.audioSources.length < 2) {
            group.hidden = true;
            return;
        }
        options.textContent = '';
        if (!this.audioSources || this.audioSources.length < 2) {
            group.hidden = true;
            return;
        }
        // built as DOM nodes instead of innerHTML, so a label from the host page can never inject markup.
        this.audioSources.forEach((source, index) => {
            const label = document.createElement('label');
            const radio = document.createElement('input');
            radio.type = 'radio';
            radio.name = 'audio-source';
            radio.value = String(index);
            radio.checked = index === 0;
            radio.addEventListener('change', () => this.selectAudioSource(index));
            label.appendChild(radio);
            label.appendChild(document.createTextNode(` ${source.label}`));
            options.appendChild(label);
        });
        group.hidden = false;
    }

    selectAudioSource(index) {
        const source = this.audioSources?.[index];
        if (!source || index === this.activeAudioSource) return;
        const wasPlaying = !this.audio.paused;
        const at = this.audio.currentTime;
        this.activeAudioSource = index;
        this.audio.src = this.versionedAssetUrl(source.src);
        this.audio.addEventListener(
            'loadedmetadata',
            () => {
                this.audio.currentTime = Math.min(at, this.audio.duration || 0);
                if (wasPlaying) this.audio.play();
            },
            { once: true },
        );
        this.announce(this.t('audioSourceSelected', { label: source.label }));
        this.logParam('audio_source', source.label);
    }

    async loadStream() {
        const url = this.getAttribute('marked-stream-src');
        if (!url) {
            // no timeline is a valid setup: derive one from the content so TTS mode works on any page.
            this.segments = this.deriveSegmentsFromContent();
            this.logEvent('stream_derived', { segments: this.segments.length });
            return;
        }
        try {
            // the marked stream changes with the audio, so bust it too.
            const streamUrl = new URL(url, document.baseURI);
            streamUrl.searchParams.set('v', this.buildVersion);
            const response = await fetch(streamUrl);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            const { segments, metadata, errors, warnings } = this.validateStream(data);
            this.streamMetadata = metadata;
            warnings.forEach((warning) => console.warn(`Marked stream: ${warning}`));
            if (errors.length) {
                console.error('Marked stream rejected:', errors);
                this.segments = this.canDeriveSegments() ? this.deriveSegmentsFromContent() : [];
                this.announce(this.t('streamInvalid'));
                this.logEvent('stream_invalid', { errors: errors.slice(0, 5) });
                return;
            }
            this.segments = segments;
            this.logEvent('stream_loaded', { segments: segments.length, warnings: warnings.length });
        } catch (error) {
            console.error('Failed to load JSON:', error);
            // a broken timeline must not leave a dead player when browser speech can still read the page.
            this.segments = this.canDeriveSegments() ? this.deriveSegmentsFromContent() : [];
            this.announce(this.t('streamLoadFailed'));
            this.logEvent('stream_load_failed', { error: String(error).slice(0, 200) });
        }
    }

    // a derived timeline only makes sense for browser speech; a recording needs real timestamps.
    canDeriveSegments() {
        return (
            String(this.getAttribute('narration') || '').toLowerCase() === 'tts' || !this.collectAudioSources().length
        );
    }

    // without a marked stream, every block becomes a segment in document order, which is all TTS mode needs.
    deriveSegmentsFromContent() {
        return this.collectContentBlocks().map((element, index) => ({
            id: this.ensureBlockId(element, index),
            type: element.localName === 'math' ? 'math' : 'text',
            start: index,
            end: index + 1,
        }));
    }

    // block-level candidates in document order; an inner block wins over its container, but math always keeps its own segment.
    collectContentBlocks() {
        const selector = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, figcaption, dt, dd, pre, td, th, math';
        const candidates = Array.from(this.querySelectorAll(selector)).filter(
            (element) => !element.closest('.readaloud-desc'),
        );
        return candidates.filter((element) => {
            if (element.localName === 'math') return true;
            const parent = element.parentElement?.closest(selector);
            return !parent || !candidates.includes(parent);
        });
    }

    // a page only needs ids on its equations; anything else gets a stable generated one so it can be highlighted and seeked.
    ensureBlockId(element, index) {
        if (element.id) return element.id;
        let id = `readaloud-block-${index + 1}`;
        while (this.querySelector(`#${CSS.escape(id)}`)) id = `${id}-x`;
        element.id = id;
        return id;
    }

    // spoken text for a block, with equations left to the math reader instead of being spelled out as raw markup text.
    blockSpeechText(element) {
        const collapse = (node) => (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (!element.querySelector('math')) return collapse(element);
        const clone = element.cloneNode(true);
        clone.querySelectorAll('math').forEach((math) => math.remove());
        return collapse(clone);
    }

    validateStream(data) {
        return validateStreamData(data);
    }

    get buildVersion() {
        return this.getAttribute('build-version') || DEFAULT_BUILD_VERSION;
    }

    // append the build stamp to an asset URL without duplicating it.
    versionedAssetUrl(src) {
        const url = new URL(src, document.baseURI);
        // data: and blob: sources carry their payload in the URL, so a query string would corrupt them.
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return url.toString();
        url.searchParams.set('v', this.buildVersion);
        return url.toString();
    }

    // one shared load, started on demand and never repeated.
    ensureMathCAT() {
        if (!this.mathcatPromise) {
            this.mathcatPromise = this.setupMathCAT();
        }
        return this.mathcatPromise;
    }

    async setupMathCAT() {
        this.logEvent('mathcat_load_started');
        try {
            // fetch the wasm ourselves so the build stamp applies.
            const wasmUrl = new URL('./mathcat_bg.wasm', import.meta.url);
            wasmUrl.searchParams.set('v', this.buildVersion);
            await initWasm({ module_or_path: wasmUrl });
            initMathCAT('en');
            this.mathcatLang = 'en';
            this.mathcatReady = true;
            // apply the current verbosity / rule set / pause settings.
            this.applyMathcatPreferences();
            console.log('✅ MathCAT WASM initialized locally with rules!');
            // load the Arabic rules after the English init so a broken rule file never blocks startup.
            try {
                const rules = await loadArabicRules(this.buildVersion);
                this.arabicRuleFiles = Object.keys(rules).length;
                // the wasm can reject a rule set it loaded; only rules it accepts are kept.
                try {
                    initMathCAT({ Language: 'ar', Rules: rules });
                    this.arabicRules = rules;
                    console.log(`✅ Arabic MathCAT rules loaded (${Object.keys(rules).length} files).`);
                } catch (error) {
                    console.warn('MathCAT rejected the Arabic rules; Arabic math uses arabic-math.js.', error);
                    this.logEvent('arabic_rules_rejected', { error: String(error).slice(0, 200) });
                }
                initMathCAT('en');
                this.mathcatLang = 'en';
                this.applyMathcatPreferences();
            } catch (error) {
                console.warn('Arabic MathCAT rules unavailable; Arabic math uses arabic-math.js.', error);
            }
            this.describeAllMath();
        } catch (error) {
            console.error('MathCAT failed:', error);
            // a wasm served with the wrong media type or blocked by COEP is a common failure.
            this.mathcatReady = false;
            const hint = /MIME|magic word|CompileError|LinkError|WebAssembly/i.test(String(error))
                ? this.t('mathcatWasmFailed')
                : this.t('mathcatStartFailed');
            this.announce(this.t('mathReadLiterally', { hint }));
            this.logEvent('mathcat_init_failed', { error: String(error).slice(0, 200) });
        }
    }

    // every event carries the active parameter snapshot so a captured event can be read without.
    getProfileSnapshot() {
        const source = this.audioSources?.[this.activeAudioSource];
        return {
            language: this.mathcatLang ?? 'en',
            tts_engine: this.ttsEngine ?? 'browser',
            speed: this.currentSpeed,
            volume: this.volume ?? 1,
            high_contrast: !!this.isHighContrast,
            audio_source: source ? source.label : null,
            mathcat_ready: !!this.mathcatReady,
            arabic_rules_loaded: !!this.arabicRules,
            // the speech settings are part of the profile.
            voice: this.preferredVoice ?? 'automatic',
            verbosity: this.verbosity,
            speech_style: this.speechStyle,
            pause_length: this.pauseLength,
            capital_letters: this.capitalLetters,
            reading_mode: this.literalReading ? 'literal' : 'intent',
            pitch: this.pitch,
            math_only: !!this.mathOnly,
            highlight_style: this.highlightStyle,
            highlight_granularity: this.highlightGranularity,
            focus_mode: !!this.focusMode,
            profile: this.profileName,
            adjustment_count: this.adjustmentCount,
            replay_count: this.replayCount,
            ms_since_load: Date.now() - this.loadedAt,
        };
    }

    // an embedder can switch analytics off entirely, and can point the player at its own collector.
    get analyticsEnabled() {
        return this.getAttribute('analytics') !== 'off';
    }

    // parameter changes share one event name with a param/value pair.
    logParam(param, value) {
        this.adjustmentCount += 1;
        // time-to-first-adjustment is the RQ3 measure of how soon a reader leaves the defaults.
        if (this.firstAdjustmentAt === null) {
            this.firstAdjustmentAt = Date.now();
            this.logEvent('first_adjustment', {
                param,
                ms_to_first_adjustment: this.firstAdjustmentAt - this.loadedAt,
                ms_after_first_play: this.firstPlayAt === null ? null : this.firstAdjustmentAt - this.firstPlayAt,
            });
        }
        this.logEvent('PARAM_CHANGE', { param, value });
        this.saveProfile();
    }

    // persist the adjustment profile so a reader does not repeat the setup on every visit.
    saveProfile() {
        const profile = {};
        PROFILE_KEYS.forEach((key) => {
            profile[key] = this[key];
        });
        this.storageSet('readaloud:profile', JSON.stringify(profile));
    }

    restoreProfile() {
        const raw = this.storageGet('readaloud:profile');
        if (!raw) return false;
        let profile;
        try {
            profile = JSON.parse(raw);
        } catch (error) {
            console.warn('Stored profile is not valid JSON; ignoring it.', error);
            return false;
        }
        if (!profile || typeof profile !== 'object') return false;
        PROFILE_KEYS.forEach((key) => {
            if (profile[key] !== undefined && profile[key] !== null) this[key] = profile[key];
        });
        this.pauseFactor = Math.round(100 + Number(this.pauseLength) * 100);
        this.applyProfileToControls();
        return true;
    }

    applyProfileToControls() {
        const setValue = (id, value) => {
            const node = this.shadowRoot.getElementById(id);
            if (node) node.value = value;
        };
        setValue('voice-select', this.preferredVoice ?? '');
        setValue('verbosity-select', this.verbosity);
        setValue('style-select', this.speechStyle);
        setValue('pause-select', String(this.pauseLength));
        setValue('caps-select', this.capitalLetters);
        setValue('literal-select', this.literalReading ? 'literal' : 'intent');
        setValue('volume-slider', String(this.volume));
        const engine = this.shadowRoot.querySelector(`input[name="tts-engine"][value="${this.ttsEngine}"]`);
        if (engine) engine.checked = true;
        this.audio.playbackRate = this.currentSpeed;
        this.audio.volume = Number(this.volume);
        this.speedBtn.querySelector('span').textContent = `${Number(this.currentSpeed).toFixed(2)}x`;
        this.speedBtn.setAttribute('aria-label', `${this.t('playbackSpeed')}: ${this.currentSpeed}x`);
        this.playerBar.classList.toggle('high-contrast', !!this.isHighContrast);
        this.classList.toggle('high-contrast-active', !!this.isHighContrast);
        this.contrastBtn.setAttribute('aria-pressed', String(!!this.isHighContrast));
        this.contrastBtn.querySelector('span').textContent = this.isHighContrast ? '☀️' : '🌓';
        setValue('pitch-slider', String(this.pitch));
        setValue('highlight-style-select', this.highlightStyle);
        setValue('granularity-select', this.highlightGranularity);
        const check = (id, value) => {
            const node = this.shadowRoot.getElementById(id);
            if (node) node.checked = !!value;
        };
        check('math-only-toggle', this.mathOnly);
        check('focus-mode-toggle', this.focusMode);
        check('shortcuts-toggle', this.shortcutsEnabled);
        check('structure-preview-toggle', this.structurePreview);
        setValue('preset-select', this.presetName ?? 'none');
        this.renderProfileOptions();
        this.applyReadingClasses();
    }

    // host classes drive the light-DOM highlight and focus styles.
    applyReadingClasses() {
        this.classList.toggle('hl-underline', this.highlightStyle === 'underline');
        this.classList.toggle('hl-bold', this.highlightStyle === 'bold');
        this.classList.toggle('hl-sub', this.highlightGranularity !== 'block');
        this.classList.toggle('focus-mode', !!this.focusMode);
        if (this.highlightGranularity === 'block') this.clearSubHighlight();
    }

    get savedProfiles() {
        try {
            const parsed = JSON.parse(this.storageGet('readaloud:profiles') || '{}');
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (error) {
            return {};
        }
    }

    renderProfileOptions() {
        const select = this.shadowRoot.getElementById('profile-select');
        if (!select) return;
        select.textContent = '';
        const add = (value, label) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            select.appendChild(option);
        };
        Object.keys(BUILTIN_PROFILES).forEach((name) => add(name, this.t(`profile_${name}`)));
        Object.keys(this.savedProfiles).forEach((name) => add(name, name));
        select.value =
            this.profileName in BUILTIN_PROFILES || this.profileName in this.savedProfiles
                ? this.profileName
                : 'default';
    }

    applyNamedProfile(name) {
        const profile = resolveProfile(name, this.savedProfiles);
        if (!profile) return false;
        Object.assign(this, profile);
        this.profileName = name;
        this.pauseFactor = Math.round(100 + Number(this.pauseLength) * 100);
        this.applyProfileToControls();
        this.applyMathcatPreferences();
        this.saveProfile();
        this.announce(this.t('profileApplied', { name: name in BUILTIN_PROFILES ? this.t(`profile_${name}`) : name }));
        this.logEvent('profile_switched', { profile: name });
        return true;
    }

    // perception-based preset, kept separate from the user's named profiles.
    applyPreset(name) {
        if (name === 'none') {
            this.presetName = 'none';
            this.logEvent('preset_switched', { preset: 'none' });
            return true;
        }
        const resolved = resolvePreset(name);
        if (!resolved) return false;
        Object.assign(this, resolved);
        this.presetName = name;
        this.applyProfileToControls();
        this.applyMathcatPreferences();
        this.saveProfile();
        this.announce(this.t('presetApplied', { name: this.t(`preset_${name}`) }));
        this.logEvent('preset_switched', { preset: name });
        return true;
    }

    saveNamedProfile(rawName) {
        const name = String(rawName || '')
            .trim()
            .slice(0, 40);
        if (!name || name in BUILTIN_PROFILES) return false;
        const profiles = this.savedProfiles;
        profiles[name] = {};
        PROFILE_KEYS.filter((key) => !['profileName', 'ttsEngine', 'preferredVoice'].includes(key)).forEach((key) => {
            profiles[name][key] = this[key];
        });
        this.storageSet('readaloud:profiles', JSON.stringify(profiles));
        this.profileName = name;
        this.saveProfile();
        this.renderProfileOptions();
        this.announce(this.t('profileSaved', { name }));
        this.logEvent('profile_saved', { profile: name });
        return true;
    }

    resetProfile() {
        this.preferredVoice = null;
        Object.assign(this, resolveProfile('default'));
        this.profileName = 'default';
        this.pauseFactor = 100;
        this.ttsEngine = 'browser';
        this.isHighContrast = false;
        this.applyProfileToControls();
        this.applyMathcatPreferences();
        this.storageSet('readaloud:profile', '');
        this.announce(this.t('profileReset'));
        this.logEvent('profile_reset');
    }

    // optional HTTP POST sink.
    postEvent(action, properties) {
        const endpoint = this.getAttribute('analytics-endpoint');
        if (!endpoint || !this.analyticsEnabled) return;
        const body = JSON.stringify({ name: action, properties, ts: Date.now() });
        try {
            if (navigator.sendBeacon) {
                navigator.sendBeacon(endpoint, new Blob([body], { type: 'application/json' }));
                return;
            }
            fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                keepalive: true,
            }).catch((error) => console.warn('Analytics POST failed:', error));
        } catch (error) {
            console.warn('Analytics POST failed:', error);
        }
    }

    // events are published as a DOM CustomEvent so any host can subscribe.
    logEvent(action, data = {}) {
        const payload = { ...this.getProfileSnapshot(), ...data };
        // kept in memory so a session can be exported without a backend.
        this.eventLog.push({ name: action, properties: payload, ts: Date.now() });
        if (this.eventLog.length > 2000) this.eventLog.shift();
        console.log(`[ANALYTICS] ${action}`, payload);
        this.dispatchEvent(
            new CustomEvent('readaloud:event', {
                bubbles: true,
                composed: true,
                detail: { name: action, properties: payload },
            }),
        );
        if (this.analyticsEnabled && window.posthog?.capture) {
            window.posthog.capture(action, payload);
        }
        this.postEvent(action, payload);
    }

    // Loads local assets only after the user explicitly selects neural mode.
    async initMossTTS() {
        if (this.mossTTS) return this.mossTTS;
        this.mossProgress.classList.add('active');
        this.mossProgressBar.style.width = '0%';
        this.mossProgressLabel.textContent = this.t('mossChecking');
        try {
            this.mossTTS = await MossTTSEngine.load(
                this.getAttribute('moss-manifest-src') || './models/moss-tts/browser_poc_manifest.json',
                this.getAttribute('moss-codec-src') || './models/moss-codec/',
                ({ percent, message }) => {
                    this.mossProgressLabel.textContent = message;
                    if (Number.isFinite(percent)) {
                        this.mossProgressBar.style.width = `${percent}%`;
                        this.mossProgress.setAttribute('aria-valuenow', String(percent));
                    }
                },
            );
            this.mossProgressLabel.textContent = this.t('mossReady');
            return this.mossTTS;
        } finally {
            this.mossProgress.classList.remove('active');
        }
    }

    // guarded wrappers so a blocked or full localStorage never throws.
    storageGet(key) {
        try {
            return window.localStorage.getItem(key);
        } catch (error) {
            return null;
        }
    }

    storageSet(key, value) {
        try {
            window.localStorage.setItem(key, value);
        } catch (error) {
            console.warn('Could not persist player state:', error);
        }
    }

    // the UI language follows the element's own lang, then the document's.
    get uiLang() {
        return resolveLang(this.getAttribute('lang') || document.documentElement.lang || 'en');
    }

    t(key, params) {
        return translate(this.uiLang, key, params);
    }

    // re-render every translatable string, including the state-dependent ones.
    applyUiLanguage() {
        const lang = this.uiLang;
        this.setAttribute('dir', direction(lang));
        applyTranslations(this.shadowRoot, lang);

        const playing = this.state === 'PLAYING';
        this.playBtn.setAttribute('aria-label', this.t(playing ? 'pause' : 'play'));
        this.playBtn.setAttribute('title', this.t(playing ? 'pauseTitle' : 'playTitle'));
        this.collapseBtn.setAttribute('aria-label', this.t(this.isCollapsed ? 'expandPlayer' : 'collapsePlayer'));
        this.collapseBtn.setAttribute('title', this.t(this.isCollapsed ? 'expandPlayer' : 'collapsePlayer'));
        this.contrastBtn.setAttribute(
            'aria-label',
            this.t(this.isHighContrast ? 'disableHighContrast' : 'enableHighContrast'),
        );
        this.contrastBtn.setAttribute('title', this.t('highContrast'));
        this.speedBtn.setAttribute('aria-label', `${this.t('playbackSpeed')}: ${this.currentSpeed}x`);
        this.speedBtn.setAttribute('title', this.t('playbackSpeed'));
        this.mathPauseBtn.setAttribute('aria-label', this.t(this.mathPaused ? 'resumeEquation' : 'pauseEquation'));
        this.mathPauseBtn.setAttribute('title', this.t(this.mathPaused ? 'resumeEquation' : 'pauseEquation'));
        this.mathReplayBtn.setAttribute('title', this.t('replayEquation'));
        this.progressBar.setAttribute('aria-label', this.t('audioProgress'));
        this.playerBar.setAttribute('aria-label', this.t('audioControls'));
        this.contentRegion?.setAttribute('aria-label', this.t('documentContent'));
        this.mossProgress.setAttribute('aria-label', this.t('mossLoading'));
        this.volumeSlider?.setAttribute('aria-label', this.t('narrationVolume'));
        this.status.textContent = this.t(this.statusKey || 'playing');
        this.populateVoices();
        this.renderProfileOptions();
    }

    // collapse the bar to a compact pill.
    setCollapsed(collapsed, { persist = true } = {}) {
        this.isCollapsed = !!collapsed;
        this.playerBar.classList.toggle('collapsed', this.isCollapsed);
        this.collapseBtn.setAttribute('aria-expanded', String(!this.isCollapsed));
        this.collapseBtn.setAttribute('aria-label', this.t(this.isCollapsed ? 'expandPlayer' : 'collapsePlayer'));
        this.collapseBtn.setAttribute('title', this.t(this.isCollapsed ? 'expandPlayer' : 'collapsePlayer'));
        if (this.isCollapsed && this.settingsPanel.classList.contains('active')) {
            this.settingsPanel.classList.remove('active');
            this.settingsBtn.setAttribute('aria-expanded', 'false');
        }
        // restoring the saved state on load is not a reader adjustment.
        if (!persist) return;
        this.storageSet('readaloud:collapsed', String(this.isCollapsed));
        this.logParam('collapsed', this.isCollapsed);
    }

    toggleCollapsed() {
        this.setCollapsed(!this.isCollapsed);
    }

    toggleSettings() {
        const isActive = this.settingsPanel.classList.toggle('active');
        this.logEvent('settings_toggled', { open: isActive });
        this.settingsBtn.setAttribute('aria-expanded', String(isActive));
    }

    toggleContrast() {
        this.isHighContrast = !this.isHighContrast;
        this.logParam('high_contrast', this.isHighContrast);
        // aria-pressed carries the state;
        this.contrastBtn.setAttribute('aria-pressed', String(this.isHighContrast));
        this.contrastBtn.setAttribute(
            'aria-label',
            this.t(this.isHighContrast ? 'disableHighContrast' : 'enableHighContrast'),
        );
        this.contrastBtn.querySelector('span').textContent = this.isHighContrast ? '☀️' : '🌓';
        if (this.isHighContrast) {
            this.playerBar.classList.add('high-contrast');
            this.classList.add('high-contrast-active');
        } else {
            this.playerBar.classList.remove('high-contrast');
            this.classList.remove('high-contrast-active');
        }
    }

    formatTime(seconds) {
        if (isNaN(seconds)) return '0:00';
        const mins = Math.floor(seconds / 60);
        const secs = Math.floor(seconds % 60)
            .toString()
            .padStart(2, '0');
        return `${mins}:${secs}`;
    }

    onMetadataLoaded() {
        this.progressBar.max = this.audio.duration;
        this.durationDisplay.textContent = this.formatTime(this.audio.duration);
        // the README states the final end must not exceed the audio duration;
        const last = this.segments[this.segments.length - 1];
        if (last && Number.isFinite(this.audio.duration) && last.end > this.audio.duration + 0.05) {
            console.warn(`Marked stream ends at ${last.end}s but the audio is ${this.audio.duration}s.`);
            this.logEvent('stream_duration_mismatch', { stream_end: last.end, audio_duration: this.audio.duration });
        }
    }

    // one explicit state machine replaces the ad-hoc audio.paused checks.
    setState(next) {
        if (!['IDLE', 'PLAYING', 'PAUSED'].includes(next)) return;
        const previous = this.state;
        this.state = next;
        const playing = next === 'PLAYING';
        if (playing && this.firstPlayAt === null) this.firstPlayAt = Date.now();
        this.playIcon.innerHTML = playing ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
        this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
        this.playBtn.setAttribute('aria-pressed', String(playing));
        this.playBtn.setAttribute('title', playing ? 'Pause (Space)' : 'Play (Space)');
        if (playing) {
            this.setStatus('playing');
            this.startSyncLoop();
        } else {
            this.stopSyncLoop();
            this.setStatus(next === 'PAUSED' ? 'paused' : 'playbackFinished');
        }
        if (previous !== next) this.logEvent('state_changed', { from: previous, to: next });
    }

    // highlighting runs on requestAnimationFrame while playing, so the active segment is picked up within.
    startSyncLoop() {
        if (this.syncFrame) return;
        // nothing to poll without an audio timeline.
        if (this.narrationMode === 'tts') return;
        const tick = () => {
            this.syncFrame = requestAnimationFrame(tick);
            this.syncHighlight();
        };
        this.syncFrame = requestAnimationFrame(tick);
    }

    stopSyncLoop() {
        if (this.syncFrame) cancelAnimationFrame(this.syncFrame);
        this.syncFrame = null;
    }

    togglePlay() {
        // in tts mode pausing synthesis pauses the equation too, so the run must not be cancelled
        // here or the formula is dropped and never spoken.
        if (this.narrationMode === 'tts') {
            this.toggleTtsPlayback();
            return;
        }
        // a click during math speech must not start the narration underneath it.
        if (this.isSpeakingMath) this.cancelMathSpeech();
        if (this.audio.paused) {
            const playback = this.audio.play();
            if (playback && typeof playback.catch === 'function') {
                playback.catch((error) => console.warn('Audio play failed:', error));
            }
            this.setState('PLAYING');
            this.logEvent('PLAY_START');
        } else {
            this.audio.pause();
            this.setState('PAUSED');
            this.logEvent('PAUSE');
        }
    }

    // math-only pause and replay.
    setMathControlsEnabled(enabled) {
        if (this.mathReplayBtn) this.mathReplayBtn.disabled = !enabled;
        if (this.mathPauseBtn) {
            this.mathPauseBtn.disabled = !enabled;
            // the pause is only meaningful mid-equation; hiding it keeps a single pause in the bar.
            this.mathPauseBtn.hidden = !enabled;
        }
    }

    setMathPaused(paused) {
        this.mathPaused = paused;
        if (!this.mathPauseBtn) return;
        this.mathPauseBtn.setAttribute('aria-pressed', String(paused));
        this.mathPauseBtn.setAttribute('aria-label', this.t(paused ? 'resumeEquation' : 'pauseEquation'));
    }

    // Re-hears the current equation without rewinding the narration.
    replayMath(segment = this.currentMathSegment) {
        if (!segment) return;
        this.audio.pause();
        this.setState('PAUSED');
        this.replayCount += 1;
        this.logEvent('MATH_REPLAY', { id: segment.id });
        // stop the in-flight utterance so its onend cannot resume the narration.
        this.cancelMathSpeech();
        this.speakMathSegment(segment, true);
    }

    // Pauses or resumes only the equation speech; the narration stays where it is.
    toggleMathPause() {
        if (!this.currentMathSegment) return;
        if (!this.mathPaused) {
            window.speechSynthesis?.pause();
            // a gap between clauses is a timer, not an utterance, so it has to be held while paused and restarted.
            if (this.mathSpeechCtx?.timer) {
                clearTimeout(this.mathSpeechCtx.timer);
                this.mathSpeechCtx.timer = null;
                this.mathSpeechCtx.pausedGap = true;
            }
            this.setMathPaused(true);
            this.setStatus('equationPaused');
            this.announce(this.t('equationPaused'));
            this.logEvent('math_paused', { id: this.currentMathSegment.id });
        } else {
            window.speechSynthesis?.resume();
            // restart a gap that was interrupted by the pause.
            if (this.mathSpeechCtx?.pausedGap) {
                this.mathSpeechCtx.pausedGap = false;
                this.mathSpeechCtx.timer = setTimeout(() => {
                    this.mathSpeechCtx.timer = null;
                    this.speakChunk(this.mathSpeechCtx);
                }, 50);
            }
            this.setMathPaused(false);
            this.setStatus('speakingMath');
            this.announce(this.t('equationResumed'));
            this.logEvent('math_resumed', { id: this.currentMathSegment.id });
        }
    }

    // every cancel of equation speech goes through here: the token is replaced first, so the
    // utterance that is being stopped can no longer report itself as the current run.
    cancelMathSpeech() {
        this.mathSpeechToken = Symbol('mathSpeechCancelled');
        const ctx = this.mathSpeechCtx;
        if (ctx) {
            if (ctx.timer) clearTimeout(ctx.timer);
            if (ctx.watchdog) clearTimeout(ctx.watchdog);
            ctx.timer = null;
            ctx.watchdog = null;
        }
        this.mathSpeechCtx = null;
        this.isSpeakingMath = false;
        window.speechSynthesis?.cancel();
    }

    // a replay finishes without resuming the narration, so the reader stays where they were in the audio instead of being carried forward.
    finishMathSpeech(segment, isReplay = false) {
        this.isSpeakingMath = false;
        this.setMathPaused(false);
        // equation speech is over, so the equation pause goes away; replay stays available for the last equation.
        if (this.mathPauseBtn) {
            this.mathPauseBtn.hidden = true;
            this.mathPauseBtn.disabled = true;
        }
        // drop any pending gap timer or watchdog from the chunk queue.
        if (this.mathSpeechCtx) {
            if (this.mathSpeechCtx.timer) clearTimeout(this.mathSpeechCtx.timer);
            if (this.mathSpeechCtx.watchdog) clearTimeout(this.mathSpeechCtx.watchdog);
            this.mathSpeechCtx.timer = null;
            this.mathSpeechCtx.watchdog = null;
        }
        if (isReplay) {
            this.setStatus('equationReplayed');
            return;
        }
        this.setStatus('playing');
        this.resumeAudio(segment.end);
    }

    currentSegmentIndex() {
        if (this.narrationMode === 'tts') return Number.isInteger(this.ttsCursor) ? this.ttsCursor : -1;
        const currentTime = this.audio.currentTime;
        return this.segments.findIndex((s) => currentTime >= s.start && currentTime < s.end);
    }

    skipNext() {
        if (this.segments.length === 0) return;
        const currentIndex = this.currentSegmentIndex();
        if (currentIndex !== -1 && currentIndex < this.segments.length - 1) {
            this.seekTo(this.segments[currentIndex + 1].id);
        }
    }

    skipPrevious() {
        if (this.segments.length === 0) return;
        const currentIndex = this.currentSegmentIndex();
        if (currentIndex > 0) {
            this.seekTo(this.segments[currentIndex - 1].id);
        } else {
            this.seekTo(this.segments[0].id);
        }
    }

    cycleSpeed() {
        this.stepSpeed(1);
    }

    // applies the current speed to the audio and the toolbar label.
    applySpeed() {
        this.audio.playbackRate = this.currentSpeed;
        this.speedBtn.querySelector('span').textContent = `${this.currentSpeed.toFixed(2)}x`;
        this.speedBtn.setAttribute('aria-label', `${this.t('playbackSpeed')}: ${this.currentSpeed}x`);
        this.logParam('speed', this.currentSpeed);
    }

    resetPlayer() {
        if (this.narrationMode === 'tts') {
            this.finishTts();
            return;
        }
        this.audio.currentTime = 0;
        this.updateHighlight(null);
        this.setState('IDLE');
    }

    onTimeUpdate() {
        this.progressBar.value = this.audio.currentTime;
        this.currentTimeDisplay.textContent = this.formatTime(this.audio.currentTime);
        // announce the seek position as a time, not a raw number.
        this.progressBar.setAttribute(
            'aria-valuetext',
            `${this.formatTime(this.audio.currentTime)} of ${this.formatTime(this.audio.duration)}`,
        );
    }

    syncHighlight() {
        if (this.segments.length === 0 || this.isSpeakingMath) return;
        // TTS mode has no media timeline, so the speech cursor drives the highlight.
        if (this.narrationMode === 'tts') return;

        const currentTime = this.audio.currentTime;
        const activeSegment = this.segments.find((s) => currentTime >= s.start && currentTime < s.end);
        if (!activeSegment || this.activeId === activeSegment.id) return;

        // math-only mode jumps the recording straight to the next equation.
        if (this.mathOnly && activeSegment.type !== 'math') {
            const next = this.segments.find((s) => s.type === 'math' && s.start >= activeSegment.end);
            if (next) {
                this.audio.currentTime = next.start;
            } else {
                this.audio.pause();
                this.updateHighlight(null);
                this.setState('IDLE');
            }
            return;
        }

        this.activeId = activeSegment.id;
        const activeElement = this.findById(activeSegment.id);
        // never intercept a segment that has no element in the document.
        if (!activeElement) {
            console.warn(`Stream segment "${activeSegment.id}" has no matching element; skipping it.`);
            return;
        }
        this.updateHighlight(activeSegment.id);
        activeElement.scrollIntoView({ behavior: this.scrollBehavior, block: 'center' });

        // math is intercepted even when MathCAT failed to load, so the literal-reading fallback runs instead.
        if (activeSegment.type === 'math') {
            // start the deferred wasm fetch as soon as math is reached, so the download overlaps the interception.
            this.ensureMathCAT();
            this.handleMathInterception(activeSegment);
        }
    }

    // a stream-supplied id is escaped before it reaches a selector, so a malformed id cannot throw or.
    findById(id) {
        if (!id) return null;
        const escaped = window.CSS?.escape ? CSS.escape(String(id)) : String(id).replace(/[^\w-]/g, '\\$&');
        return this.querySelector(`#${escaped}`);
    }

    updateHighlight(activeId) {
        this.clearBlockHighlight();
        this.querySelectorAll('.highlight-math').forEach((math) => math.classList.remove('highlight-math'));
        // the active segment is exposed to assistive technology, not only painted, so a screen reader user.
        this.querySelectorAll('[aria-current]').forEach((node) => node.removeAttribute('aria-current'));

        if (!activeId) return;

        const activeElement = this.findById(activeId);
        if (activeElement) {
            activeElement.setAttribute('aria-current', 'true');
            this.storageSet(this.bookmarkKey, activeId);
            if (activeElement.tagName.toLowerCase() === 'math') {
                activeElement.classList.add('highlight-math');
            } else {
                this.setBlockHighlight(activeElement);
            }
        }
    }

    // block highlighting never rewrites the page: ::highlight paints the range and the class fallback sits on the
    // block itself, so inline MathML keeps its place and the layout does not shift while reading.
    setBlockHighlight(element) {
        if (this.highlightStyle !== 'bold' && window.CSS?.highlights && typeof Highlight !== 'undefined') {
            const range = document.createRange();
            range.selectNodeContents(element);
            CSS.highlights.set('readaloud-block', new Highlight(range));
        } else {
            element.classList.add('highlight-text');
        }
        // equations inside the block are highlighted with it, by class only, so nothing reflows.
        element.querySelectorAll('math').forEach((math) => math.classList.add('highlight-math'));
    }

    clearBlockHighlight() {
        window.CSS?.highlights?.delete('readaloud-block');
        this.querySelectorAll('.highlight-text').forEach((node) => node.classList.remove('highlight-text'));
    }

    // Resumes narration at a segment boundary without ever seeking past the media.
    resumeAudio(at) {
        // in TTS mode there is no media to seek, so advance to the next segment.
        if (this.narrationMode === 'tts') {
            this.speakTtsSegment(this.ttsCursor + 1);
            return;
        }
        const duration = Number.isFinite(this.audio.duration) ? this.audio.duration : at;
        const target = Math.min(Math.max(Number(at) || 0, 0), duration);
        if (target >= duration - 0.05) {
            this.audio.pause();
            this.audio.currentTime = duration;
            this.updateHighlight(null);
            this.setState('IDLE');
            return;
        }
        this.audio.currentTime = target;
        const playback = this.audio.play();
        if (playback && typeof playback.catch === 'function') {
            playback.catch((error) => console.warn('Audio resume failed:', error));
        }
        this.setState('PLAYING');
    }

    // MathCAT exposes one global rule language, so switch it per segment.
    useMathcatLanguage(baseLang) {
        // without the wasm there is no rule language to switch.
        if (!this.mathcatReady) return;
        if (this.mathcatLang === baseLang) return;
        this.logEvent('math_language_changed', { language: baseLang });
        try {
            // Arabic rules are not compiled into the wasm; pass them explicitly.
            if (baseLang === 'ar' && this.arabicRules) {
                initMathCAT({ Language: 'ar', Rules: this.arabicRules });
            } else {
                initMathCAT(baseLang);
            }
            this.mathcatLang = baseLang;
        } catch (error) {
            console.warn(`MathCAT has no usable rules for "${baseLang}"; using English.`, error);
            initMathCAT('en');
            this.mathcatLang = 'en';
        }
    }

    // return the best installed voice for a language, or null when none exists.
    pickVoice(baseLang, lang) {
        const voices = window.speechSynthesis?.getVoices?.() ?? [];
        if (!voices.length) return null;
        if (this.preferredVoice) {
            const chosen = voices.find((v) => v.name === this.preferredVoice);
            if (chosen && chosen.lang.toLowerCase().split('-')[0] === baseLang) return chosen;
        }
        const wanted = String(lang).toLowerCase();
        const exact = voices.find((v) => v.lang.toLowerCase() === wanted);
        if (exact) return exact;
        const sameLanguage = voices.filter((v) => v.lang.toLowerCase().split('-')[0] === baseLang);
        if (!sameLanguage.length) return null;
        return sameLanguage.find((v) => v.localService) ?? sameLanguage[0];
    }

    // connect the voice / verbosity / rule set / pause controls.
    setupSpeechSettings() {
        const voiceSelect = this.shadowRoot.getElementById('voice-select');
        const verbositySelect = this.shadowRoot.getElementById('verbosity-select');
        const styleSelect = this.shadowRoot.getElementById('style-select');
        const pauseSelect = this.shadowRoot.getElementById('pause-select');
        const volumeSlider = this.shadowRoot.getElementById('volume-slider');

        // narration volume.
        volumeSlider?.addEventListener('input', () => {
            this.audio.volume = Number(volumeSlider.value);
            this.volume = this.audio.volume;
            this.logParam('volume', this.audio.volume);
        });

        this.populateVoices();
        // Voice lists load asynchronously in Chrome; refresh once they arrive.
        window.speechSynthesis?.addEventListener?.('voiceschanged', () => this.populateVoices());

        voiceSelect?.addEventListener('change', () => {
            this.preferredVoice = voiceSelect.value || null;
            this.logParam('voice', this.preferredVoice ?? 'automatic');
        });

        verbositySelect?.addEventListener('change', () => {
            this.verbosity = verbositySelect.value;
            this.applyMathcatPreferences();
            this.logParam('verbosity', this.verbosity);
        });

        styleSelect?.addEventListener('change', () => {
            this.speechStyle = styleSelect.value;
            this.applyMathcatPreferences();
            this.logParam('speech_style', this.speechStyle);
        });

        pauseSelect?.addEventListener('change', () => {
            this.pauseLength = Number(pauseSelect.value);
            this.pauseFactor = Math.round(100 + this.pauseLength * 100);
            this.applyMathcatPreferences();
            this.logParam('pause_length', this.pauseLength);
        });

        // capitalisation and literality controls.
        const capsSelect = this.shadowRoot.getElementById('caps-select');
        const literalSelect = this.shadowRoot.getElementById('literal-select');

        capsSelect?.addEventListener('change', () => {
            this.capitalLetters = capsSelect.value;
            this.applyMathcatPreferences();
            this.logParam('capital_letters', this.capitalLetters);
        });

        literalSelect?.addEventListener('change', () => {
            this.literalReading = literalSelect.value === 'literal';
            this.applyMathcatPreferences();
            this.logParam('reading_mode', literalSelect.value);
        });

        // reset every adjustment in one action.
        this.shadowRoot.getElementById('reset-profile-btn')?.addEventListener('click', () => this.resetProfile());
    }

    setupA11yControls() {
        const $ = (id) => this.shadowRoot.getElementById(id);
        const pitch = $('pitch-slider');
        pitch.addEventListener('input', () => {
            this.pitch = Number(pitch.value);
            this.logParam('pitch', this.pitch);
        });
        $('math-only-toggle').addEventListener('change', (e) => this.setMathOnly(e.target.checked));
        $('focus-mode-toggle').addEventListener('change', (e) => this.setFocusMode(e.target.checked));
        $('shortcuts-toggle').addEventListener('change', (e) => {
            this.shortcutsEnabled = e.target.checked;
            this.logParam('shortcuts_enabled', this.shortcutsEnabled);
        });
        $('structure-preview-toggle').addEventListener('change', (e) => {
            this.structurePreview = e.target.checked;
            this.logParam('structure_preview', this.structurePreview);
        });
        $('preset-select').addEventListener('change', (e) => this.applyPreset(e.target.value));
        $('export-session-btn').addEventListener('click', () => this.exportSession());
        $('highlight-style-select').addEventListener('change', (e) => {
            this.highlightStyle = e.target.value;
            this.applyReadingClasses();
            this.logParam('highlight_style', this.highlightStyle);
        });
        $('granularity-select').addEventListener('change', (e) => {
            this.highlightGranularity = e.target.value;
            this.applyReadingClasses();
            this.logParam('highlight_granularity', this.highlightGranularity);
        });
        $('profile-select').addEventListener('change', (e) => this.applyNamedProfile(e.target.value));
        $('save-profile-btn').addEventListener('click', () => {
            if (this.saveNamedProfile($('profile-name').value)) $('profile-name').value = '';
        });
        $('report-issue-btn').addEventListener('click', () => {
            if (this.reportIssue($('issue-text').value)) $('issue-text').value = '';
        });
        $('open-sus-btn').addEventListener('click', () => this.openSus());
        $('open-help-btn').addEventListener('click', () => this.openHelp());
        $('sus-form').addEventListener('submit', (e) => this.onSusSubmit(e));
        this.renderProfileOptions();
    }

    setMathOnly(enabled) {
        this.mathOnly = !!enabled;
        const toggle = this.shadowRoot.getElementById('math-only-toggle');
        if (toggle) toggle.checked = this.mathOnly;
        this.announce(this.t(this.mathOnly ? 'mathOnlyOn' : 'mathOnlyOff'));
        this.logParam('math_only', this.mathOnly);
    }

    setFocusMode(enabled) {
        this.focusMode = !!enabled;
        const toggle = this.shadowRoot.getElementById('focus-mode-toggle');
        if (toggle) toggle.checked = this.focusMode;
        this.applyReadingClasses();
        this.logParam('focus_mode', this.focusMode);
    }

    reportIssue(text) {
        const message = String(text || '')
            .trim()
            .slice(0, 1000);
        if (!message) return false;
        this.logEvent('a11y_issue_reported', { message, active_id: this.activeId, url: location.href });
        this.announce(this.t('issueThanks'));
        return true;
    }

    openHelp() {
        const dialog = this.shadowRoot.getElementById('help-dialog');
        if (!dialog.open) dialog.showModal?.();
        this.logEvent('help_opened');
    }

    renderSusForm() {
        const form = this.shadowRoot.getElementById('sus-form');
        form.textContent = '';
        for (let i = 1; i <= 10; i += 1) {
            const fieldset = document.createElement('fieldset');
            const legend = document.createElement('legend');
            legend.textContent = `${i}. ${this.t(`susQ${i}`)}`;
            fieldset.appendChild(legend);
            for (let v = 1; v <= 5; v += 1) {
                const label = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'radio';
                input.name = `sus${i}`;
                input.value = String(v);
                input.required = true;
                label.append(input, ` ${v}`);
                fieldset.appendChild(label);
            }
            form.appendChild(fieldset);
        }
        const actions = document.createElement('div');
        actions.className = 'row';
        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.value = 'submit';
        submit.textContent = this.t('send');
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = this.t('close');
        cancel.addEventListener('click', () => this.shadowRoot.getElementById('sus-dialog').close());
        actions.append(submit, cancel);
        form.appendChild(actions);
    }

    openSus() {
        this.susShown = true;
        this.renderSusForm();
        const dialog = this.shadowRoot.getElementById('sus-dialog');
        if (!dialog.open) dialog.showModal?.();
        this.logEvent('sus_opened');
    }

    onSusSubmit(event) {
        const form = event.target;
        const answers = Array.from({ length: 10 }, (_, i) =>
            Number(form.querySelector(`input[name="sus${i + 1}"]:checked`)?.value),
        );
        const score = susScore(answers);
        if (score === null) {
            event.preventDefault();
            return;
        }
        this.logEvent('sus_submitted', { score, answers, condition: this.currentCondition() });
        this.announce(this.t('susThanks'));
    }

    // the comparison arm a SUS score belongs to, so audio and TTS can be reported apart.
    currentCondition() {
        return `${this.getAttribute('narration') || 'audio'}:${this.profileName}`;
    }

    // a JSON download of the session, with no personal data.
    exportSession() {
        const session = {
            exported_at: new Date().toISOString(),
            url: location.href,
            condition: this.currentCondition(),
            profile: this.getProfileSnapshot(),
            events: this.eventLog,
        };
        this.logEvent('session_exported', { events: this.eventLog.length });
        const blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `readaloud-session-${Date.now()}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        this.announce(this.t('sessionExported', { count: this.eventLog.length }));
        return session;
    }

    // public API so a host page can drive the player without touching the DOM.
    getState() {
        return {
            state: this.state,
            active_id: this.activeId,
            segments: this.segments.length,
            condition: this.currentCondition(),
            profile: this.getProfileSnapshot(),
        };
    }

    applyProfile(name) {
        return this.applyNamedProfile(name);
    }

    // populate the voice picker from the installed system voices.
    populateVoices() {
        const select = this.shadowRoot.getElementById('voice-select');
        if (!select) return;
        const voices = window.speechSynthesis?.getVoices?.() ?? [];
        select.textContent = '';
        const auto = document.createElement('option');
        auto.value = '';
        auto.textContent = this.t('autoVoice');
        select.appendChild(auto);
        if (!voices.length) {
            auto.textContent = this.t('noVoices');
            return;
        }
        const sorted = [...voices].sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
        // option text is set as textContent, not interpolated markup.
        sorted.forEach((voice) => {
            const option = document.createElement('option');
            option.value = voice.name;
            option.textContent = `${voice.name} — ${voice.lang}`;
            select.appendChild(option);
        });
        select.value = this.preferredVoice || '';
    }

    // MathCAT speech parameters.
    applyMathcatPreferences() {
        if (!this.mathcatReady) return;
        try {
            initMathCAT({
                Verbosity: this.verbosity,
                // LiteralSpeak is a speech style, not a separate file;
                SpeechStyle: this.literalReading ? 'LiteralSpeak' : this.speechStyle,
                PauseFactor: String(this.pauseFactor),
                CapitalLetters_UseWord: String(this.capitalLetters === 'word'),
            });
        } catch (error) {
            console.warn('Could not apply MathCAT preferences:', error);
        }
    }

    splitForPauses(text) {
        return splitPauses(text, this.pauseLength);
    }

    speakBrowserChunks({ text, lang, voice, segment, isReplay, token }) {
        const ctx = {
            token,
            chunks: this.splitForPauses(text),
            gapMs: Math.max(0, Number(this.pauseLength) || 0) * 1000,
            index: 0,
            timer: null,
            watchdog: null,
            pausedGap: false,
            lang,
            voice,
            segment,
            isReplay,
            isCurrent: () => this.mathSpeechToken === token,
        };
        this.mathSpeechCtx = ctx;
        this.speakChunk(ctx);
    }

    speakChunk(ctx) {
        if (!ctx.isCurrent()) return;
        if (ctx.index >= ctx.chunks.length) {
            this.finishMathSpeech(ctx.segment, ctx.isReplay);
            this.logEvent('math_completed', { id: ctx.segment.id });
            return;
        }

        const chunk = ctx.chunks[ctx.index];
        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.lang = ctx.lang;
        this.applyVoiceParams(utterance);
        if (ctx.voice) utterance.voice = ctx.voice;

        // the watchdog scales with the text instead of a flat 10s, so a long matrix or a verbose reading is.
        const words = chunk.split(/\s+/).filter(Boolean).length;
        const clearWatchdog = () => {
            if (ctx.watchdog) clearTimeout(ctx.watchdog);
            ctx.watchdog = null;
        };
        ctx.watchdog = setTimeout(
            () => {
                if (!ctx.isCurrent()) return;
                console.warn('Speech watchdog fired for a math chunk; continuing.');
                // the stuck utterance is cancelled with the run, so it cannot fire a late error.
                this.cancelMathSpeech();
                this.finishMathSpeech(ctx.segment, ctx.isReplay);
            },
            Math.max(15000, words * 600),
        );

        utterance.onend = () => {
            clearWatchdog();
            if (!ctx.isCurrent()) return;
            this.ttsSuccesses = (this.ttsSuccesses || 0) + 1;
            ctx.index += 1;
            if (ctx.index >= ctx.chunks.length) {
                this.finishMathSpeech(ctx.segment, ctx.isReplay);
                this.logEvent('math_completed', { id: ctx.segment.id });
                return;
            }
            if (ctx.gapMs > 0) {
                ctx.timer = setTimeout(() => {
                    ctx.timer = null;
                    this.speakChunk(ctx);
                }, ctx.gapMs);
            } else {
                this.speakChunk(ctx);
            }
        };

        utterance.onerror = (event) => {
            clearWatchdog();
            if (!ctx.isCurrent()) return;
            const reason = event?.error ?? 'unknown';
            // "interrupted" is a stop, not a failure: the player cancelled the run, or the browser
            // flushed its queue. The rest of the equation is still spoken instead of being dropped.
            if (reason === 'interrupted' || reason === 'canceled' || reason === 'cancelled') {
                this.logEvent('math_speech_stopped', { id: ctx.segment.id, error: reason });
                ctx.index += 1;
                if (ctx.index >= ctx.chunks.length) {
                    this.finishMathSpeech(ctx.segment, ctx.isReplay);
                    this.logEvent('math_completed', { id: ctx.segment.id });
                    return;
                }
                this.speakChunk(ctx);
                return;
            }
            console.error('Browser speech failed for math segment:', reason);
            if (reason === 'synthesis-failed' || reason === 'synthesis-unavailable') {
                this.ttsFailures = (this.ttsFailures || 0) + 1;
            }
            // a failed utterance must be announced, not swallowed.
            this.announce(this.t('couldNotSpeak', { id: ctx.segment.id }));
            this.logEvent('math_speech_failed', { id: ctx.segment.id, error: reason });
            this.finishMathSpeech(ctx.segment, ctx.isReplay);
        };

        window.speechSynthesis.speak(utterance);
    }

    // the live region is driven by a key so a language switch can re-render it.
    setStatus(key, params) {
        this.statusKey = key;
        if (!this.status) return;
        this.status.textContent = this.t(key, params);
    }

    // announce status changes to assistive technology.
    announce(message) {
        if (!this.status) return;
        this.status.textContent = '';
        window.setTimeout(() => {
            this.status.textContent = message;
        }, 50);
    }

    // last-resort reading that needs no MathCAT rules at all.
    literalMathReading(mathElement) {
        const parts = [];
        const walk = (node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                const text = node.textContent.trim();
                if (text) parts.push(text);
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            const tag = node.localName;
            if (tag === 'annotation' || tag === 'annotation-xml') return;
            if (tag === 'msup') {
                const [base, sup] = node.children;
                walk(base);
                parts.push('to the power of');
                walk(sup);
                return;
            }
            if (tag === 'mfrac') {
                const [num, den] = node.children;
                walk(num);
                parts.push('over');
                walk(den);
                return;
            }
            if (tag === 'msqrt') {
                parts.push('square root of');
                Array.from(node.children).forEach(walk);
                return;
            }
            Array.from(node.childNodes).forEach(walk);
        };
        walk(mathElement);
        return parts.join(' ');
    }

    async handleMathInterception(segment) {
        const mathElement = this.findById(segment.id);
        // a stream entry with no matching element must not freeze playback.
        if (!mathElement) {
            console.warn(`No element found for stream segment "${segment.id}"; skipping its math speech.`);
            this.resumeAudio(segment.end);
            return;
        }

        this.isSpeakingMath = true;
        this.audio.pause();
        this.setStatus('speakingMath');
        this.logEvent('math_started', { id: segment.id });

        await this.speakMathSegment(segment);
    }

    // split out of handleMathInterception so the math-only replay control can re-speak the same equation.
    async speakMathSegment(segment, isReplay = false) {
        const mathElement = this.findById(segment.id);
        if (!mathElement) {
            this.resumeAudio(segment.end);
            return;
        }

        this.currentMathSegment = segment;
        this.setMathControlsEnabled(true);
        this.setMathPaused(false);
        this.isSpeakingMath = true;
        // a superseded utterance can still fire onend after a replay starts, so every run is stamped and.
        const speechToken = Symbol('mathSpeech');
        this.mathSpeechToken = speechToken;

        // Check for language attribute on the math element (falls back to the closest ancestor with a lang attribute, e.g.
        const langElement = mathElement.closest('[lang]');
        const lang = (mathElement.getAttribute('lang') || langElement?.getAttribute('lang') || 'en').toLowerCase();
        const baseLang = lang.split('-')[0];

        const mathMLString = mathElement.outerHTML;
        // FR-7.1: an authored intent goes to MathCAT on a copy, so the live MathML tree is untouched.
        let speechMathML = mathMLString;
        if (segment.intent && !segment.speech_text) {
            const intent = String(segment.intent).replace(/"/g, '&quot;');
            speechMathML = mathMLString.replace(/^<math\b/i, `<math intent="${intent}"`);
        }

        // the wasm may still be downloading on the first math segment.
        if (!this.mathcatReady) {
            this.setStatus('loadingMathReader');
            this.announce(this.t('loadingMathReader'));
            await this.ensureMathCAT();
            if (this.mathSpeechToken !== speechToken) return;
        }

        // the marked-stream's authored speech_text wins;
        let spokenText = segment.speech_text || '';
        if (spokenText) {
            this.logEvent('math_speech_source', { id: segment.id, source: 'speech_text' });
        }
        if (!spokenText && baseLang === 'ar' && !this.arabicRules) {
            // fallback only when the Arabic MathCAT rules could not be loaded.
            spokenText = mathmlToArabicSpeech(mathMLString);
        }
        if (!spokenText) {
            try {
                // MathCAT keeps a single active rule language, so it must be switched to the segment's language before converting.
                this.useMathcatLanguage(baseLang);
                spokenText = mathmlToSpeech(speechMathML);
                if (segment.intent && !segment.speech_text) {
                    this.logEvent('math_speech_source', { id: segment.id, source: 'intent' });
                }
            } catch (error) {
                console.error('MathCAT speech conversion failed:', error);
            }
        }

        // the standard MathML alttext is the next fallback tier.
        if (!spokenText || !spokenText.trim()) {
            spokenText = mathElement.getAttribute('alttext') || '';
        }
        // never fail silently.
        if (!spokenText || !spokenText.trim()) {
            spokenText = this.literalMathReading(mathElement);
            this.announce(this.t('mathReaderUnavailable', { id: segment.id }));
            this.logEvent('math_degraded', { id: segment.id, reason: 'mathcat_failed' });
        }
        this.describeMath(mathElement, spokenText);

        // FR-6.2: a short structural glance before the detailed reading.
        if (this.structurePreview) {
            const preview = describeStructure(mathElement);
            if (preview) {
                this.logEvent('math_structure_preview', { id: segment.id, preview });
                await this.speakUtterance(preview, mathElement);
                if (this.mathSpeechToken !== speechToken) return;
            }
        }

        if (this.ttsEngine === 'browser') {
            // pick the voice explicitly.
            const voice = this.pickVoice(baseLang, lang);
            if (!voice && baseLang !== 'en') {
                console.warn(`No ${lang} voice found on this system. Falling back to default voice.`);
            }
            this.speakBrowserChunks({
                text: spokenText,
                lang: voice ? voice.lang : lang,
                voice,
                segment,
                isReplay,
                token: speechToken,
            });
        } else if (this.ttsEngine === 'neural') {
            try {
                if (!this.mossTTS) await this.initMossTTS();
                const wavBlob = await this.mossTTS.generate(spokenText, baseLang);
                await this.mossTTS.play(wavBlob);
                this.finishMathSpeech(segment, isReplay);
                this.logEvent('math_completed', { id: segment.id, engine: 'neural' });
            } catch (error) {
                console.error('MOSS TTS failed; falling back to browser speech:', error);
                this.mossTTS = null;
                this.ttsEngine = 'browser';
                this.shadowRoot.querySelector('input[name="tts-engine"][value="browser"]').checked = true;
                this.mossProgressLabel.textContent = this.t('neuralInferenceUnavailable');
                this.isSpeakingMath = false;
                await this.handleMathInterception(segment);
            }
        }
    }

    // screen readers hear the same verbalization as the TTS through aria-describedby.
    describeMath(mathElement, text) {
        const spoken = String(text || '').trim();
        if (!mathElement?.id || !spoken) return;
        const descId = `readaloud-desc-${mathElement.id}`;
        let desc = this.querySelector(`#${CSS.escape(descId)}`);
        if (!desc) {
            desc = document.createElement('span');
            desc.id = descId;
            desc.className = 'readaloud-desc';
            mathElement.after(desc);
        }
        desc.textContent = spoken;
        const existing = (mathElement.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        if (!existing.includes(descId)) mathElement.setAttribute('aria-describedby', [...existing, descId].join(' '));
    }

    describeAllMath() {
        this.segments
            .filter((s) => s.type === 'math')
            .forEach((segment) => {
                const element = this.findById(segment.id);
                if (!element) return;
                let text = segment.speech_text || '';
                if (!text && this.mathcatReady && element.localName === 'math') {
                    const lang = (element.closest('[lang]')?.getAttribute('lang') || 'en').toLowerCase().split('-')[0];
                    try {
                        if (lang === 'ar' && !this.arabicRules) {
                            text = mathmlToArabicSpeech(element.outerHTML);
                        } else {
                            this.useMathcatLanguage(lang);
                            text = mathmlToSpeech(element.outerHTML);
                        }
                    } catch (error) {
                        text = '';
                    }
                }
                this.describeMath(element, text || element.getAttribute('alttext'));
            });
    }

    get bookmarkKey() {
        return `readaloud:bookmark:${location.pathname}:${this.getAttribute('marked-stream-src') || ''}`;
    }

    resumeBookmark() {
        const id = this.storageGet(this.bookmarkKey);
        if (!id || !this.segments.some((s) => s.id === id)) {
            this.announce(this.t('noBookmark'));
            return false;
        }
        this.logEvent('bookmark_resumed', { id });
        this.seekTo(id);
        return true;
    }

    nextEquation(direction) {
        let index = this.currentSegmentIndex();
        if (index === -1) index = this.segments.findIndex((s) => s.id === this.activeId);
        const order =
            direction > 0 ? this.segments.slice(index + 1) : this.segments.slice(0, Math.max(index, 0)).reverse();
        const target = order.find((s) => s.type === 'math');
        if (!target) {
            this.announce(this.t('noMoreEquations'));
            return;
        }
        this.seekTo(target.id);
    }

    get scrollBehavior() {
        return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    }

    setupInteractions() {
        const interactiveElements = Array.from(this.querySelectorAll('[id]:not(.readaloud-desc)'));
        this.interactiveElements = interactiveElements;

        interactiveElements.forEach((element, index) => {
            element.setAttribute('tabindex', index === 0 ? '0' : '-1');
            element.setAttribute('role', 'button');
            element.addEventListener('click', () => this.seekTo(element.id), { signal: this.abort.signal });
            element.addEventListener('keydown', (e) => this.onContentKeydown(e, element, index), {
                signal: this.abort.signal,
            });
        });

        this.addEventListener('keydown', (e) => this.onGlobalKeydown(e), { signal: this.abort.signal });
    }

    onContentKeydown(event, element, index) {
        const list = this.interactiveElements || [];
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.seekTo(element.id);
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
            event.preventDefault();
            this.moveRovingFocus(list, index, 1, element);
            return;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
            event.preventDefault();
            this.moveRovingFocus(list, index, -1, element);
        }
    }

    moveRovingFocus(list, index, delta, current) {
        const target = list[Math.min(Math.max(index + delta, 0), list.length - 1)];
        if (!target || target === current) return;
        current.setAttribute('tabindex', '-1');
        target.setAttribute('tabindex', '0');
        target.focus();
        // position in the document, since aria-posinset is not supported on role=button.
        this.announce(this.t('blockPosition', { position: list.indexOf(target) + 1, total: list.length }));
    }

    // Space toggles playback and Shift+Arrow nudges the audio, as long as focus is not inside a form.
    onGlobalKeydown(event) {
        const target = event.target;
        const tag = target?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
        if (target?.id && this.interactiveElements?.includes(target)) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        // WCAG 2.1.4: single-key shortcuts must be switchable off. Escape still closes dialogs.
        if (!this.shortcutsEnabled && event.key !== 'Escape') return;

        // physical key codes keep the shortcuts identical on every keyboard layout.
        const code = event.code;
        const key = event.key;

        if (key === ' ' || key === 'Spacebar') {
            event.preventDefault();
            this.togglePlay();
            return;
        }
        if (key === 'PageDown') {
            event.preventDefault();
            this.skipNext();
            return;
        }
        if (key === 'PageUp') {
            event.preventDefault();
            this.skipPrevious();
            return;
        }
        if (key === 'Home') {
            event.preventDefault();
            if (this.segments.length) this.seekTo(this.segments[0].id);
            return;
        }
        if (key === 'End') {
            event.preventDefault();
            if (this.segments.length) this.seekTo(this.segments[this.segments.length - 1].id);
            return;
        }
        if (key === 'ArrowRight' && event.shiftKey) {
            event.preventDefault();
            this.nudge(5);
            return;
        }
        if (key === 'ArrowLeft' && event.shiftKey) {
            event.preventDefault();
            this.nudge(-5);
            return;
        }
        if (key === '-' || key === '_') {
            event.preventDefault();
            this.stepSpeed(-1);
            return;
        }
        if (key === '+' || key === '=') {
            event.preventDefault();
            this.stepSpeed(1);
            return;
        }
        // digits jump to a tenth of the document, like a media player.
        if (/^[0-9]$/.test(key)) {
            event.preventDefault();
            this.jumpToFraction(Number(key) / 10);
            return;
        }
        if (key === 'Escape') {
            this.closeSettings();
            return;
        }
        if (key === '?' || (code === 'Slash' && event.shiftKey)) {
            event.preventDefault();
            this.openHelp();
            return;
        }
        if (code === 'KeyN') {
            event.preventDefault();
            this.nextEquation(event.shiftKey ? -1 : 1);
            return;
        }
        if (code === 'KeyE') {
            event.preventDefault();
            this.setMathOnly(!this.mathOnly);
            return;
        }
        if (code === 'KeyO') {
            event.preventDefault();
            this.setFocusMode(!this.focusMode);
            return;
        }
        if (code === 'KeyB') {
            event.preventDefault();
            this.resumeBookmark();
            return;
        }
        if (code === 'KeyR') {
            event.preventDefault();
            this.replayCurrentMath();
            return;
        }
        if (code === 'KeyM') {
            event.preventDefault();
            this.toggleMute();
            return;
        }
        if (code === 'KeyC') {
            event.preventDefault();
            this.toggleContrast();
            return;
        }
        if (code === 'KeyS') {
            event.preventDefault();
            this.toggleSettings();
            return;
        }
        if (code === 'KeyF') {
            event.preventDefault();
            this.toggleCollapsed();
        }
    }

    // one step up or down the speed ladder, shared by the button and the shortcuts.
    stepSpeed(direction) {
        this.currentSpeed = direction > 0 ? nextSpeed(this.currentSpeed) : prevSpeed(this.currentSpeed);
        this.applySpeed();
    }

    jumpToFraction(fraction) {
        if (!this.segments.length) return;
        const index = Math.min(
            this.segments.length - 1,
            Math.max(0, Math.round(fraction * (this.segments.length - 1))),
        );
        this.seekTo(this.segments[index].id);
    }

    replayCurrentMath() {
        const segment = this.segments.find((s) => s.id === this.activeId);
        if (!segment || segment.type !== 'math') return;
        this.replayMath(segment);
    }

    toggleMute() {
        if (this.narrationMode === 'tts') {
            this.cancelMathSpeech();
            this.setState('PAUSED');
            this.logParam('muted', true);
            return;
        }
        this.audio.muted = !this.audio.muted;
        if (this.volumeSlider) this.volumeSlider.value = this.audio.muted ? '0' : String(this.audio.volume);
        this.logParam('muted', this.audio.muted);
    }

    closeSettings() {
        const panel = this.shadowRoot.getElementById('settings-panel');
        if (!panel?.classList.contains('active')) return;
        panel.classList.remove('active');
        this.settingsBtn.setAttribute('aria-expanded', 'false');
    }

    nudge(seconds) {
        // TTS mode has no timeline, so a nudge moves whole segments instead.
        if (this.narrationMode === 'tts') {
            const index = this.currentSegmentIndex();
            const target = Math.min(
                Math.max((index === -1 ? 0 : index) + Math.sign(seconds), 0),
                this.segments.length - 1,
            );
            if (this.segments[target]) this.seekTo(this.segments[target].id);
            return;
        }
        const duration = Number.isFinite(this.audio.duration) ? this.audio.duration : null;
        const raw = this.audio.currentTime + seconds;
        const target = Math.min(Math.max(raw, 0), duration ?? Math.max(raw, 0));
        this.audio.currentTime = target;
        this.logEvent('nudged', { seconds, position: target });
    }

    seekTo(id) {
        if (this.segments.length === 0) return;
        if (this.isSpeakingMath) this.cancelMathSpeech();
        const segment = this.segments.find((s) => s.id === id);
        if (segment) {
            if (this.narrationMode === 'tts') {
                const index = this.segments.indexOf(segment);
                this.logEvent('SEEK', { id: id });
                this.setState('PLAYING');
                this.ttsGeneration += 1;
                this.cancelMathSpeech();
                this.speakTtsSegment(index);
                return;
            }
            this.audio.currentTime = segment.start;
            this.audio.play();
            this.setState('PLAYING');
            this.logEvent('SEEK', { id: id });

            // clear the active id so onTimeUpdate picks the segment up and speaks it.
            this.activeId = null;
            this.updateHighlight(segment.id);
        }
    }
}

customElements.define('math-read-aloud-player', MathReadAloudPlayer);
