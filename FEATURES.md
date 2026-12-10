# Feature coverage

Everything the player and the demo currently do, and where each item is proven.
Last updated: 2026-12-08, after commit `49a0f9e` (player) and `43fac34` (demo), plus the
uncommitted quick-win round.

Status legend:

- **Done** — implemented and covered by an automated test.
- **Done (manual)** — implemented, checked by hand only.
- **Partial** — implemented with a known limit, stated in the row.
- **Not done** — listed so it is not mistaken for finished work.

## 1. The eight checklist items

| #   | Item asked for                                          | Status        | Where it lives                                                                    |
| --- | ------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------- |
| 1   | Speech controls (verbosity, rule set, capitals, pauses) | Done          | Settings panel, `applyMathcatPreferences()`, pitch slider added this round        |
| 2   | Math-only playback                                      | Done          | `E` key, `setMathOnly()`, `mathOnly` profile                                      |
| 3   | Highlight granularity and non-colour styles             | Done          | `highlightStyle`, `highlightGranularity`, `setSubHighlight()`                     |
| 4   | Named profiles and reset                                | Done          | `BUILTIN_PROFILES`, `applyNamedProfile()`, `saveNamedProfile()`, `resetProfile()` |
| 5   | Research telemetry                                      | Done          | `first_adjustment`, `profile_switched`, `profile_saved`, counters in every event  |
| 6   | Equation text for screen readers                        | Done          | `describeMath()`, `describeAllMath()`, `aria-describedby`                         |
| 7   | SUS questionnaire and issue reporting                   | Done          | `openSus()`, `susScore()`, `reportIssue()`, `sus="end"`                           |
| 8   | WCAG table and AT test matrix                           | Done (manual) | `docs/ACCESSIBILITY.md` — table filled, screen-reader rows still empty            |

## 2. Keyboard shortcuts

All shortcuts use physical key codes, so they behave the same on Arabic, Polish, AZERTY and
QWERTZ layouts. They are ignored while focus is inside a text field, a select or a slider,
and `Ctrl`, `Meta` and `Alt` combinations are left to the browser.

| Key                           | Action                                          | Status |
| ----------------------------- | ----------------------------------------------- | ------ |
| `Space`                       | Play or pause                                   | Done   |
| `PageDown`                    | Next block                                      | Done   |
| `PageUp`                      | Previous block                                  | Done   |
| `Home`                        | First block                                     | Done   |
| `End`                         | Last block                                      | Done   |
| `0`–`9`                       | Jump to 0 %–90 % of the document                | Done   |
| `Shift` + `→`                 | Forward five seconds (one block in TTS mode)    | Done   |
| `Shift` + `←`                 | Back five seconds (one block in TTS mode)       | Done   |
| `+` or `=`                    | Faster                                          | Done   |
| `-` or `_`                    | Slower                                          | Done   |
| `R`                           | Replay the current equation                     | Done   |
| `N`                           | Next equation                                   | Done   |
| `Shift` + `N`                 | Previous equation                               | Done   |
| `E`                           | Read equations only, on or off                  | Done   |
| `O`                           | Focus mode, on or off                           | Done   |
| `B`                           | Resume from the last position read on this page | Done   |
| `M`                           | Mute the narration                              | Done   |
| `C`                           | Toggle high contrast                            | Done   |
| `S`                           | Open or close the settings panel                | Done   |
| `F`                           | Collapse or expand the player                   | Done   |
| `?` or `Shift` + `/`          | Open the shortcut help dialog                   | Done   |
| `Escape`                      | Close the settings panel or a dialog            | Done   |
| `Enter` or `Space` on a block | Play from that block                            | Done   |
| `↑` `↓` `←` `→` on a block    | Move focus between blocks (roving tabindex)     | Done   |

The same table is shown to readers in the `?` dialog, translated into Arabic.

A **Single-key shortcuts** checkbox in the settings panel turns every single-key shortcut off
(WCAG 2.1.4). `Escape` still closes dialogs while they are off. The setting is part of the
saved profile and is logged as `shortcuts_enabled`.

## 3. Playback

| Feature                                   | Status | Notes                                                                          |
| ----------------------------------------- | ------ | ------------------------------------------------------------------------------ |
| Recorded narration (`narration="audio"`)  | Done   | Marked stream drives highlight and math interception                           |
| Browser TTS narration (`narration="tts"`) | Done   | No audio file needed; speech cursor drives the highlight                       |
| Play, pause, resume                       | Done   | Explicit `IDLE` / `PLAYING` / `PAUSED` state, not inferred from `audio.paused` |
| Seek by clicking a block                  | Done   | `seekTo()`                                                                     |
| Previous / next block                     | Done   | Toolbar and `PageUp` / `PageDown`                                              |
| Jump to a tenth of the document           | Done   | `0`–`9` keys                                                                   |
| Nudge back / forward                      | Done   | `Shift` + arrows; moves whole segments in TTS mode                             |
| Speed ladder                              | Done   | `+` / `-`, toolbar button, applied to audio and every utterance                |
| Volume and mute                           | Done   | Slider, `M` key, applied to audio and utterances                               |
| Pitch                                     | Done   | Slider, applied to every utterance                                             |
| Progress bar with spoken time             | Done   | `aria-valuetext` reads "1:23 of 4:56"                                          |
| Several audio sources                     | Done   | `<source slot="audio">` children with labels                                   |
| Restart at the end                        | Done   | `resetPlayer()`                                                                |

## 4. Math speech

| Feature                                                     | Status  | Notes                                                                                     |
| ----------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| MathCAT wasm verbalization                                  | Done    | Deferred until the first math segment (NFR-2)                                             |
| Authored `speech_text` wins                                 | Done    | Logged as `math_speech_source`                                                            |
| MathML `alttext` fallback                                   | Done    | New this round, used for speech and for `aria-describedby`                                |
| Literal reading fallback                                    | Done    | `literalMathReading()` when MathCAT fails                                                 |
| Arabic local verbalizer                                     | Done    | `arabic-math.js` when the Arabic rules are unavailable                                    |
| Arabic MathCAT rules                                        | Done    | Loaded from the module URL, not the host page                                             |
| Per-segment language switching                              | Done    | `useMathcatLanguage()`                                                                    |
| Verbosity, ClearSpeak / SimpleSpeak, capitals, pause length | Done    | MathCAT preferences                                                                       |
| Literal vs. intent reading                                  | Done    | `LiteralSpeak`                                                                            |
| Replay current equation                                     | Done    | `R` key and toolbar button                                                                |
| Pause / resume equation speech                              | Done    | Toolbar button, chunk queue aware                                                         |
| Chunked speech with pauses                                  | Done    | `splitForPauses()`                                                                        |
| Watchdog for stuck utterances                               | Done    | Scales with word count                                                                    |
| Superseded speech is dropped                                | Done    | `ttsGeneration` and speech tokens                                                         |
| Neural engine (MOSS)                                        | Partial | Local research path only; falls back to browser speech                                    |
| Structure preview (FR-6.2)                                  | Done    | `describeStructure()`, spoken before the full reading, logged as `math_structure_preview` |
| Authored `intent` (FR-7.1)                                  | Done    | Passed to MathCAT on a copy; `speech_text` still wins                                     |
| Braille non-interference (NFR-7)                            | Done    | MathML subtree unchanged after init and highlighting; no `aria-hidden`                    |

## 5. Highlighting and reading aids

| Feature                            | Status | Notes                                         |
| ---------------------------------- | ------ | --------------------------------------------- |
| Block highlight                    | Done   | Text nodes wrapped, inline MathML left intact |
| Equation highlight                 | Done   | `highlight-math` class                        |
| Sentence highlight                 | Done   | CSS Custom Highlight API, TTS mode            |
| Word highlight                     | Done   | Follows the voice's word-boundary events      |
| Underline style (no colour)        | Done   | WCAG 1.4.1                                    |
| Bold style (no colour)             | Done   | WCAG 1.4.1                                    |
| High contrast mode                 | Done   | `C` key                                       |
| Focus mode                         | Done   | `O` key, dims every other block               |
| `aria-current` on the active block | Done   | One at a time                                 |
| Reduced motion                     | Done   | Instant scrolling, no transitions             |
| Bookmark and resume                | Done   | `B` key, per page and per stream              |

## 6. Interface

| Feature                          | Status        | Notes                                                              |
| -------------------------------- | ------------- | ------------------------------------------------------------------ |
| Collapsible bar                  | Done          | Remembered in `localStorage`                                       |
| Settings panel                   | Done          | Fieldsets, labelled controls, Escape closes                        |
| Keyboard shortcut help           | Done          | `?` key, native `<dialog>`                                         |
| Arabic and English chrome        | Done          | `i18n.js`, RTL layout                                              |
| Language-neutral shortcuts       | Done          | `event.code`, works on Arabic, Polish, AZERTY, QWERTZ              |
| Shortcuts ignored in form fields | Done          | Inputs, selects, textareas                                         |
| Live region announcements        | Done          | `role="status"`                                                    |
| Forced-colors support            | Done (manual) | System colours in the bar                                          |
| Touch target size                | Done          | 44 px minimum on dialog buttons, 40–48 px on the bar               |
| Position announcement            | Done          | "Block 3 of 12" in the live region on roving focus                 |
| Session export                   | Done          | `exportSession()`, JSON download, no personal data                 |
| `prefers-contrast: more`         | Done          | Heavier borders on the bar and panel                               |
| `prefers-color-scheme: dark`     | Done          | Dark panel and dialogs                                             |
| Public API                       | Done          | `getState()`, `applyProfile()`, `applyPreset()`, `exportSession()` |

## 7. Profiles

| Profile        | What it changes                                    |
| -------------- | -------------------------------------------------- |
| Default        | The shipped defaults                               |
| Exam           | Verbose, 1 s pauses, 0.75× speed, capitals spoken  |
| Skim           | Terse, no pauses, 1.5× speed, SimpleSpeak          |
| Deep reading   | Verbose, sentence highlighting, focus mode         |
| Equations only | Math-only mode, verbose, 1 s pauses                |
| Named profiles | Saved to `localStorage` under `readaloud:profiles` |

### Disability presets (FR-6.1)

Perception-based presets, kept separate from the task-based profiles above. Selecting one
logs `preset_switched` and never overwrites a named profile.

| Preset              | Verbosity | Rule set    | Pause | Capitals |
| ------------------- | --------- | ----------- | ----- | -------- |
| Blindness           | Verbose   | ClearSpeak  | 0.8 s | Spoken   |
| Low vision          | Terse     | ClearSpeak  | 0.4 s | Off      |
| Learning disability | Medium    | SimpleSpeak | 0.6 s | Off      |

## 8. Research instrumentation

| Event                                                                                                 | When                  | Payload                                                  |
| ----------------------------------------------------------------------------------------------------- | --------------------- | -------------------------------------------------------- |
| `first_adjustment`                                                                                    | First settings change | `param`, `ms_to_first_adjustment`, `ms_after_first_play` |
| `PARAM_CHANGE`                                                                                        | Every settings change | `param`, `value`, `adjustment_count`                     |
| `profile_switched`                                                                                    | Profile applied       | `profile`                                                |
| `profile_saved`                                                                                       | Named profile saved   | `profile`                                                |
| `profile_reset`                                                                                       | Reset pressed         | —                                                        |
| `sus_opened` / `sus_submitted`                                                                        | SUS form              | `score` 0–100, ten `answers`, `condition`                |
| `preset_switched`                                                                                     | Preset applied        | `preset`                                                 |
| `math_structure_preview`                                                                              | Structure announced   | `id`, `preview`                                          |
| `session_exported`                                                                                    | Session downloaded    | `events`                                                 |
| `PARAM_CHANGE` (`shortcuts_enabled`, `structure_preview`)                                             | Toggles               | `param`, `value`                                         |
| `a11y_issue_reported`                                                                                 | Issue sent            | `message`, `active_id`                                   |
| `bookmark_resumed`                                                                                    | `B` pressed           | `id`                                                     |
| `help_opened`                                                                                         | `?` pressed           | —                                                        |
| `MATH_REPLAY`                                                                                         | Equation replayed     | `id`, `replay_count`                                     |
| `PLAY_START`, `PAUSE`, `SEEK`, `nudged`                                                               | Transport             | Position and snapshot                                    |
| `math_started`, `math_completed`, `math_degraded`, `math_speech_failed`                               | Math speech           | `id`, reason                                             |
| `stream_loaded`, `stream_invalid`, `stream_load_failed`, `stream_missing`, `stream_duration_mismatch` | Stream loading        | Validation detail                                        |
| `narration_mode`, `tts_engine_fallback`, `math_language_changed`                                      | Mode changes          | Mode and language                                        |

Every event carries the full snapshot: voice, verbosity, style, pause, capitals, reading
mode, speed, pitch, volume, math-only, highlight style and unit, focus mode, profile,
adjustment count, replay count and milliseconds since load. `analytics="off"` disables
every sink; `analytics-endpoint` posts one JSON body per event.

## 9. Component attributes

`audio-src`, `marked-stream-src`, `build-version`, `lang`, `narration`, `mathcat`,
`analytics`, `analytics-endpoint`, `moss-manifest-src`, `moss-codec-src`, `sus`.

## 10. Demo site

| Feature                                                    | Status |
| ---------------------------------------------------------- | ------ |
| Three languages: Arabic, Polish, English                   | Done   |
| 16 segments, 10 real equations                             | Done   |
| Equations get harder across the page                       | Done   |
| TTS narration, no audio files                              | Done   |
| Block equations laid out horizontally in Chromium and Edge | Done   |
| Drop-in demo: no audio file, no timeline, derived segments | Done   |
| Bookmarklet probe on an arbitrary math page                | Done   |
| Five-slide project deck in `docs/deck.html`                | Done   |
| Deployed on Railway                                        | Done   |

## 11. Tests

| Suite                       | Count | Command                             |
| --------------------------- | ----- | ----------------------------------- |
| Unit (Node)                 | 31    | `npm run test:unit`                 |
| Browser (headless Chromium) | 230   | `npm run test:browser`              |
| Cross-origin embed          | 14    | `npm run test:external`             |
| Formatting and lint         | —     | `prettier --check .` and `eslint .` |

Browser pages: `player.integration.html`, `bundle.integration.html`,
`index.integration.html`, `layout.integration.html`, `a11y.integration.html`,
`bm.integration.html`.

## 12. Not done

| Item                                                                 | Why it is open                                                    |
| -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Screen-reader sessions                                               | The AT matrix in `docs/ACCESSIBILITY.md` has no filled rows yet   |
| Word highlight with every voice                                      | Depends on the voice emitting word-boundary events                |
| Remapping single-key shortcuts                                       | The on/off toggle closes WCAG 2.1.4; remapping is not implemented |
| Sub-expression replay (FR-6.3)                                       | Not started                                                       |
| Navigation granularity linked to highlight (FR-6.5)                  | Not started                                                       |
| Persistent annotations (FR-6.6)                                      | Not started                                                       |
| Neural engine in production                                          | Models are 729 MB and need COOP/COEP headers                      |
| Plain-language summaries, switch access, more languages, A/B compare | Out of scope so far                                               |
| axe-core in CI, accessibility statement page                         | Not started                                                       |
| Spec text: §1.6 literature, §1.7 citations, FR-1.1 placeholders      | Writing, not code                                                 |
