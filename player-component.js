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
                <button id="math-pause-btn" aria-label="Pause equation speech" aria-pressed="false" title="Pause equation speech" data-i18n-aria="pauseEquation" data-i18n-title="pauseEquation" disabled>
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zm6 0h4v14h-4z"/></svg>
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
                <!-- one action returns every adjustment to its default. -->
                <button type="button" id="reset-profile-btn" class="reset-btn" data-i18n="resetDefaults">Reset to defaults</button>
            </div>
            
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
            math-read-aloud-player .highlight-text { 
                background-color: #fff3cd !important; 
                color: #856404 !important;
                box-decoration-break: clone;
                -webkit-box-decoration-break: clone;
                padding: 4px 2px;
                border-radius: 3px;
                box-shadow: 0 0 0 2px #fff3cd;
            }
            math-read-aloud-player .highlight-math { 
                background-color: #fff3cd !important; 
                outline: 4px solid #ffc107 !important;
                outline-offset: 2px;
                border-radius: 4px;
            }
            math-read-aloud-player.high-contrast-active .highlight-text,
            math-read-aloud-player.high-contrast-active .highlight-math { 
                background-color: #ffff00 !important;
                color: #000000 !important;
                outline-color: #ffff00 !important;
                box-shadow: none !important;
            }
            @media (forced-colors: active) {
                math-read-aloud-player .highlight-text,
                math-read-aloud-player .highlight-math {
                    background-color: Highlight;
                    color: HighlightText;
                }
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

        this.audio.addEventListener('timeupdate', () => this.onTimeUpdate(), { signal: this.abort.signal });
        this.audio.addEventListener('loadedmetadata', () => this.onMetadataLoaded(), { signal: this.abort.signal });
        this.audio.addEventListener('ended', () => this.resetPlayer(), { signal: this.abort.signal });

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
        window.speechSynthesis?.cancel();
        this.isSpeakingMath = false;
        this.activeId = null;
        this.updateHighlight(null);
        await this.loadStream();
        this.setupAudioSources();
        this.setupInteractions();
        this.logEvent('player_reloaded', { segments: this.segments.length });
    }

    disconnectedCallback() {
        this.stopSyncLoop();
        window.speechSynthesis?.cancel();
        this.isSpeakingMath = false;
        if (this.mathSpeechCtx) {
            if (this.mathSpeechCtx.timer) clearTimeout(this.mathSpeechCtx.timer);
            if (this.mathSpeechCtx.watchdog) clearTimeout(this.mathSpeechCtx.watchdog);
            this.mathSpeechCtx = null;
        }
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
            sources.push({ src: legacy, label: 'Default', type: '', lang: '' });
        }
        // fall back to metadata.audio.src from the marked stream.
        const metaSrc = this.streamMetadata?.audio?.src;
        if (!sources.length && typeof metaSrc === 'string' && metaSrc) {
            sources.push({ src: metaSrc, label: 'Default', type: '', lang: '' });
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
        this.logEvent('PLAY_START');
        this.ttsGeneration += 1;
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
        if (!element) {
            this.speakTtsSegment(index + 1);
            return;
        }

        this.ttsCursor = index;
        this.activeId = segment.id;
        this.updateHighlight(segment.id);
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
        this.updateTtsProgress(index);

        if (segment.type === 'math') {
            this.isSpeakingMath = true;
            this.setStatus('speakingMath');
            this.logEvent('math_started', { id: segment.id });
            await this.speakMathSegment(segment);
            return;
        }

        const text = (element.textContent || '').replace(/\s+/g, ' ').trim();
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

    speakTtsText(text, element) {
        return new Promise((resolve) => {
            const langElement = element.closest('[lang]');
            const lang = (element.getAttribute('lang') || langElement?.getAttribute('lang') || 'en').toLowerCase();
            const baseLang = lang.split('-')[0];
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = lang;
            utterance.rate = this.currentSpeed;
            const voice = this.pickVoice(baseLang, lang);
            if (voice) utterance.voice = voice;

            const token = Symbol('ttsSpeech');
            this.ttsSpeechToken = token;
            const done = () => {
                if (this.ttsSpeechToken !== token) return;
                resolve();
            };
            utterance.onend = done;
            utterance.onerror = done;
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
        window.speechSynthesis?.cancel();
        this.ttsGeneration += 1;
        this.isSpeakingMath = false;
        this.ttsCursor = 0;
        this.updateHighlight(null);
        this.progressBar.value = '0';
        this.currentTimeDisplay.textContent = '0';
        this.setState('IDLE');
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
            this.announce(this.t('noAudioSource'));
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
            this.announce(this.t('noMarkedStream'));
            this.logEvent('stream_missing');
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
                this.segments = [];
                this.announce(this.t('streamInvalid'));
                this.logEvent('stream_invalid', { errors: errors.slice(0, 5) });
                return;
            }
            this.segments = segments;
            this.logEvent('stream_loaded', { segments: segments.length, warnings: warnings.length });
        } catch (error) {
            console.error('Failed to load JSON:', error);
            this.segments = [];
            this.announce(this.t('streamLoadFailed'));
            this.logEvent('stream_load_failed', { error: String(error).slice(0, 200) });
        }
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
                this.arabicRules = await loadArabicRules(this.buildVersion);
                console.log(`✅ Arabic MathCAT rules loaded (${Object.keys(this.arabicRules).length} files).`);
            } catch (error) {
                console.warn('Arabic MathCAT rules unavailable; Arabic math uses arabic-math.js.', error);
            }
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
        };
    }

    // an embedder can switch analytics off entirely, and can point the player at its own collector.
    get analyticsEnabled() {
        return this.getAttribute('analytics') !== 'off';
    }

    // parameter changes share one event name with a param/value pair.
    logParam(param, value) {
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
    }

    resetProfile() {
        this.preferredVoice = null;
        this.verbosity = 'Medium';
        this.speechStyle = 'ClearSpeak';
        this.pauseFactor = 100;
        this.pauseLength = 0.6;
        this.capitalLetters = 'word';
        this.literalReading = false;
        this.currentSpeed = 1.0;
        this.volume = 1;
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
        if (persist) this.storageSet('readaloud:collapsed', String(this.isCollapsed));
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
        // a click during math speech must not start the narration underneath it.
        if (this.isSpeakingMath) {
            window.speechSynthesis?.cancel();
            this.isSpeakingMath = false;
        }
        if (this.narrationMode === 'tts') {
            this.toggleTtsPlayback();
            return;
        }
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
        if (this.mathPauseBtn) this.mathPauseBtn.disabled = !enabled;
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
        this.logEvent('MATH_REPLAY', { id: segment.id });
        // stop the in-flight utterance so its onend cannot resume the narration.
        window.speechSynthesis?.cancel();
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

    // a replay finishes without resuming the narration, so the reader stays where they were in the audio instead of being carried forward.
    finishMathSpeech(segment, isReplay = false) {
        this.isSpeakingMath = false;
        this.setMathPaused(false);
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

        this.activeId = activeSegment.id;
        const activeElement = this.findById(activeSegment.id);
        // never intercept a segment that has no element in the document.
        if (!activeElement) {
            console.warn(`Stream segment "${activeSegment.id}" has no matching element; skipping it.`);
            return;
        }
        this.updateHighlight(activeSegment.id);
        activeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });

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
        this.querySelectorAll('.highlight-text').forEach((span) => span.replaceWith(...span.childNodes));
        this.querySelectorAll('.highlight-math').forEach((math) => math.classList.remove('highlight-math'));
        // the active segment is exposed to assistive technology, not only painted, so a screen reader user.
        this.querySelectorAll('[aria-current]').forEach((node) => node.removeAttribute('aria-current'));

        if (!activeId) return;

        const activeElement = this.findById(activeId);
        if (activeElement) {
            activeElement.setAttribute('aria-current', 'true');
            if (activeElement.tagName.toLowerCase() === 'math') {
                activeElement.classList.add('highlight-math');
            } else {
                // wrap only text nodes so inline MathML inside a paragraph stays intact.
                const span = document.createElement('span');
                span.className = 'highlight-text';
                Array.from(activeElement.childNodes)
                    .filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
                    .forEach((node) => span.appendChild(node));
                if (span.childNodes.length) activeElement.appendChild(span);
            }
        }
    }

    // Resumes narration at a segment boundary without ever seeking past the media.
    resumeAudio(at) {
        // in TTS mode there is no media to seek, so advance to the next segment.
        if (this.narrationMode === 'tts') {
            const index = this.segments.findIndex((s) => at >= s.start && at < s.end);
            this.speakTtsSegment(index === -1 ? this.ttsCursor + 1 : index + 1);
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
                this.finishMathSpeech(ctx.segment, ctx.isReplay);
            },
            Math.max(15000, words * 600),
        );

        utterance.onend = () => {
            clearWatchdog();
            if (!ctx.isCurrent()) return;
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
            console.error('Browser speech failed for math segment:', event?.error ?? event);
            // a failed utterance must be announced, not swallowed.
            this.announce(this.t('couldNotSpeak', { id: ctx.segment.id }));
            this.logEvent('math_speech_failed', { id: ctx.segment.id, error: event?.error ?? 'unknown' });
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
                spokenText = mathmlToSpeech(mathMLString);
            } catch (error) {
                console.error('MathCAT speech conversion failed:', error);
            }
        }

        // never fail silently.
        if (!spokenText || !spokenText.trim()) {
            spokenText = this.literalMathReading(mathElement);
            this.announce(this.t('mathReaderUnavailable', { id: segment.id }));
            this.logEvent('math_degraded', { id: segment.id, reason: 'mathcat_failed' });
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

    setupInteractions() {
        const interactiveElements = Array.from(this.querySelectorAll('[id]'));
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
    }

    // Space toggles playback and Shift+Arrow nudges the audio, as long as focus is not inside a form.
    onGlobalKeydown(event) {
        const target = event.target;
        const tag = target?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
        if (target?.id && this.interactiveElements?.includes(target)) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;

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
            window.speechSynthesis?.cancel();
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
        if (this.isSpeakingMath) {
            window.speechSynthesis.cancel();
            this.isSpeakingMath = false;
        }
        const segment = this.segments.find((s) => s.id === id);
        if (segment) {
            if (this.narrationMode === 'tts') {
                const index = this.segments.indexOf(segment);
                this.logEvent('SEEK', { id: id });
                this.setState('PLAYING');
                this.ttsGeneration += 1;
                window.speechSynthesis?.cancel();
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
