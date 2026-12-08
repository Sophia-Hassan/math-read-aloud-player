# Accessibility conformance (NFR-1)

Scope: the `<math-read-aloud-player>` web component (toolbar, settings panel, dialogs, and
the highlighting it adds to the host document). The host page's own content is the
author's responsibility.

Status values:

- **Pass (automated)**: checked by a test in `tests/` that runs in headless Chromium.
- **Pass (by design)**: implemented, but no automated or manual check yet.
- **Needs manual check**: depends on a real screen reader, zoom level or human judgement.
- **N/A**: the criterion does not apply to the component.

Last updated: 2026-12-08. No manual assistive-technology session has been run yet, so
nothing below is marked as verified with a screen reader.

## WCAG 2.1 level A and AA

| SC     | Name                      | Status             | Evidence / notes                                                                                                                        |
| ------ | ------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1.1  | Non-text content          | Pass (automated)   | Icon buttons have translated `aria-label`s; emoji are `aria-hidden`. Equations get `aria-describedby` speech (`a11y.integration.html`). |
| 1.2.1  | Audio-only (prerecorded)  | Pass (by design)   | The document text is the transcript; the marked stream ties audio to it.                                                                |
| 1.3.1  | Info and relationships    | Pass (by design)   | Settings use `fieldset`/`legend` and `label for`; the toolbar has `role="toolbar"`.                                                     |
| 1.3.2  | Meaningful sequence       | Pass (by design)   | DOM order matches visual order; RTL chrome follows `dir`.                                                                               |
| 1.3.3  | Sensory characteristics   | Pass (by design)   | Instructions name keys and labels, not shapes or positions.                                                                             |
| 1.3.4  | Orientation               | Pass (by design)   | No orientation lock.                                                                                                                    |
| 1.3.5  | Identify input purpose    | N/A                | No personal-data fields.                                                                                                                |
| 1.4.1  | Use of colour             | Pass (automated)   | Underline and bold highlight styles carry no colour (`a11y.integration.html`).                                                          |
| 1.4.2  | Audio control             | Pass (by design)   | Nothing plays until the user presses Play; pause, mute and volume are available.                                                        |
| 1.4.3  | Contrast (minimum)        | Needs manual check | Dark bar `#1e1e1e` with white text; settings hint text `#aaa` on `#1e1e1e` should be measured.                                          |
| 1.4.4  | Resize text               | Needs manual check | Test at 200 % browser zoom.                                                                                                             |
| 1.4.5  | Images of text            | N/A                | No images of text.                                                                                                                      |
| 1.4.10 | Reflow                    | Pass (automated)   | Bar and panel stay inside the viewport (`layout.integration.html`); 320 px width still needs a manual pass.                             |
| 1.4.11 | Non-text contrast         | Needs manual check | Focus rings use `#005fcc` / `#4da6ff`; slider tracks should be measured.                                                                |
| 1.4.12 | Text spacing              | Needs manual check | Apply the WCAG text-spacing bookmarklet to the panel.                                                                                   |
| 1.4.13 | Content on hover or focus | Pass (by design)   | No hover-only content; the panel closes with Escape.                                                                                    |
| 2.1.1  | Keyboard                  | Pass (automated)   | Every action has a key; shortcuts are tested in `layout.integration.html` and `a11y.integration.html`.                                  |
| 2.1.2  | No keyboard trap          | Pass (by design)   | Dialogs use native `<dialog>`; Escape closes them.                                                                                      |
| 2.1.4  | Character key shortcuts   | Needs manual check | Single-key shortcuts only work while focus is inside the player and not in a form field; there is no remap option yet.                  |
| 2.2.1  | Timing adjustable         | Pass (by design)   | No time limits; speed is adjustable.                                                                                                    |
| 2.2.2  | Pause, stop, hide         | Pass (by design)   | Play/pause, equation pause, and reduced motion.                                                                                         |
| 2.3.1  | Three flashes             | Pass (by design)   | Nothing flashes.                                                                                                                        |
| 2.4.1  | Bypass blocks             | N/A                | Component, not a page.                                                                                                                  |
| 2.4.2  | Page titled               | N/A                | Host page.                                                                                                                              |
| 2.4.3  | Focus order               | Pass (by design)   | Roving tabindex over blocks; toolbar in DOM order.                                                                                      |
| 2.4.4  | Link purpose              | N/A                | No links.                                                                                                                               |
| 2.4.5  | Multiple ways             | N/A                | Host page.                                                                                                                              |
| 2.4.6  | Headings and labels       | Pass (by design)   | Every control has a visible or accessible label.                                                                                        |
| 2.4.7  | Focus visible             | Pass (by design)   | `:focus-visible` outlines on blocks, buttons and form controls.                                                                         |
| 2.5.1  | Pointer gestures          | Pass (by design)   | Single taps only.                                                                                                                       |
| 2.5.2  | Pointer cancellation      | Pass (by design)   | Native `click` (fires on release).                                                                                                      |
| 2.5.3  | Label in name             | Needs manual check | Icon buttons have no visible text; check with Voice Control / Dragon.                                                                   |
| 2.5.4  | Motion actuation          | N/A                | No motion input.                                                                                                                        |
| 3.1.1  | Language of page          | N/A                | Host page; the element's `lang` sets the chrome language.                                                                               |
| 3.1.2  | Language of parts         | Pass (by design)   | Per-block `lang` picks the voice and MathCAT language.                                                                                  |
| 3.2.1  | On focus                  | Pass (by design)   | Focus never starts playback.                                                                                                            |
| 3.2.2  | On input                  | Pass (by design)   | Settings change speech only; the profile select applies a profile and announces it.                                                     |
| 3.2.3  | Consistent navigation     | Pass (by design)   | Toolbar order is fixed.                                                                                                                 |
| 3.2.4  | Consistent identification | Pass (by design)   | Same labels in every state.                                                                                                             |
| 3.3.1  | Error identification      | Pass (by design)   | Stream, wasm and speech failures are announced in the live region.                                                                      |
| 3.3.2  | Labels or instructions    | Pass (by design)   | Every input has a label.                                                                                                                |
| 3.3.3  | Error suggestion          | N/A                | No validated user input apart from the SUS form (native `required`).                                                                    |
| 3.3.4  | Error prevention          | N/A                | No legal or financial data.                                                                                                             |
| 4.1.1  | Parsing                   | N/A                | Obsolete in WCAG 2.2; HTML is generated from templates.                                                                                 |
| 4.1.2  | Name, role, value         | Pass (automated)   | `aria-pressed`, `aria-expanded`, `aria-current` asserted in `player.integration.html` and `layout.integration.html`.                    |
| 4.1.3  | Status messages           | Pass (by design)   | `role="status"` live region for state, profile and error messages.                                                                      |

## Assistive-technology test matrix

Fill in one row per session. Suggested tasks: play from the start, replay an equation,
switch to "Read equations only", change verbosity, apply the Exam profile, open the
shortcut help, submit the SUS form.

| Screen reader | Version | Browser | Version | OS         | Date | Tester | Equation heard via describedby | Shortcuts work | Notes |
| ------------- | ------- | ------- | ------- | ---------- | ---- | ------ | ------------------------------ | -------------- | ----- |
| NVDA          |         | Firefox |         | Windows 11 |      |        | not tested                     | not tested     |       |
| NVDA          |         | Chrome  |         | Windows 11 |      |        | not tested                     | not tested     |       |
| JAWS          |         | Chrome  |         | Windows 11 |      |        | not tested                     | not tested     |       |
| Narrator      |         | Edge    |         | Windows 11 |      |        | not tested                     | not tested     |       |
| VoiceOver     |         | Safari  |         | macOS      |      |        | not tested                     | not tested     |       |
| VoiceOver     |         | Safari  |         | iOS        |      |        | not tested                     | not tested     |       |
| TalkBack      |         | Chrome  |         | Android    |      |        | not tested                     | not tested     |       |
| Orca          |         | Firefox |         | Linux      |      |        | not tested                     | not tested     |       |

## Media-query audit

| Query                    | Behaviour                                                      | Status             |
| ------------------------ | -------------------------------------------------------------- | ------------------ |
| `prefers-reduced-motion` | Instant scrolling, no transitions or animations                | Pass (by design)   |
| `forced-colors`          | Bar and buttons use system colours; highlight uses `Highlight` | Needs manual check |
| `prefers-contrast`       | Not handled; the `C` key offers a high-contrast mode           | Not implemented    |
| `prefers-color-scheme`   | Not handled; the bar is always dark                            | Not implemented    |
