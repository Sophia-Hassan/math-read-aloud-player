# Arabic support: what is translated, what is not, what is missing

Measured on 2026-12-08 against commit `49a0f9e`. Every number below comes from a command run
against the files in this repo, and the speech samples come from a real MathCAT call in
headless Chromium.

## 1. Verdict

**The Arabic MathCAT rules are not done.** Two separate problems:

1. **The rules cannot be used at all.** All 11 files load, but handing them to MathCAT panics
   the wasm. The player catches the panic and silently falls back to English, so an Arabic
   equation is spoken with English words around Arabic identifiers.
2. **The rules are only partly translated.** 620 lines contain Arabic, but 67 lines still
   contain German, `overview.yaml` is a byte-identical copy of the German file, and 96 strings
   are listed as untranslated.

Arabic still works end to end through `arabic-math.js`, but that module is only reached when
the rules fail to _load_ — and they load fine, so it is never reached.

## 2. The blocker: the rules panic the wasm

`useMathcatLanguage('ar')` calls `initMathCAT({ Language: 'ar', Rules: this.arabicRules })`.
That call throws `RuntimeError: unreachable` inside the wasm. The `catch` in
`useMathcatLanguage` then runs `initMathCAT('en')`, so the player continues in English.

Measured in headless Chromium, same wasm, same rules object:

| Call                                              | Result                                        |
| ------------------------------------------------- | --------------------------------------------- |
| `initMathCAT('de')` then speech                   | `2 plus 3, ist gleich 5` — German, works      |
| `initMathCAT('fr')` then speech                   | `2 plus 3, est égal à 5` — French, works      |
| `initMathCAT('pl')` then speech                   | `2 plus 3, równa się 5` — Polish, works       |
| `initMathCAT({ Language: 'ar', Rules })`          | `THREW RuntimeError: unreachable`             |
| `initMathCAT({ Language: 'ar' })`                 | `2 plus 3, is equal to 5` — English, no rules |
| `initMathCAT({ Language: 'ar-SA', Rules })`       | `THREW RuntimeError: unreachable`             |
| `initMathCAT({ Language: 'de', Rules: arRules })` | `THREW RuntimeError: unreachable`             |

The last row is the important one: German with the _Arabic_ rules also panics. So the fault is
in the rules payload, not in the `ar` language code. The wasm rejects the rule set itself.

What a reader actually hears for `س + ٢ = ٥`:

| Tier                       | Output                                                        |
| -------------------------- | ------------------------------------------------------------- |
| MathCAT after the fallback | `س plus ٢, is equal to ٥` — English words                     |
| `literalMathReading()`     | `س + ٢ = ٥` — symbols only                                    |
| `arabic-math.js`           | `س زائد اثنان يساوي خمسة` — correct Arabic, but never reached |

## 3. Per-file translation status

Counts are lines containing Arabic characters versus lines containing German characters
(`ä ö ü ß Ä Ö Ü`). German words without umlauts, such as `durch` and `bruch`, are not caught by
that count, so the German column is a lower bound.

| File                              | Arabic lines | German lines | Status                                               |
| --------------------------------- | ------------ | ------------ | ---------------------------------------------------- |
| `ClearSpeak_Rules.yaml`           | 98           | 1            | Mostly translated                                    |
| `SimpleSpeak_Rules.yaml`          | 34           | 0            | Translated                                           |
| `navigate.yaml`                   | 97           | 0            | Translated                                           |
| `unicode.yaml`                    | 86           | 20           | Partly translated                                    |
| `definitions.yaml`                | 31           | 46           | Half translated, German majority                     |
| `overview.yaml`                   | 0            | 0            | **Not translated — identical to `de/overview.yaml`** |
| `SharedRules/default.yaml`        | 86           | 0            | Translated                                           |
| `SharedRules/general.yaml`        | 161          | 0            | Translated                                           |
| `SharedRules/geometry.yaml`       | 13           | 0            | Translated                                           |
| `SharedRules/linear-algebra.yaml` | 5            | 0            | Translated                                           |
| `SharedRules/calculus.yaml`       | 9            | 0            | Translated                                           |
| **Total**                         | **620**      | **67**       |                                                      |

`overview.yaml` has the same MD5 as `de/overview.yaml` (`d645c9d8c2b6a52bf9d12d22c670e52c`), so
it is a straight copy: `durch`, `bruch`, `quadratwurzel`, `von`, `dritte wurzel`.

## 4. Concrete untranslated strings

From `definitions.yaml`:

```
"binomial": "infix=binomial; wählen; ende binomial"
"greatest-common-divisor": "function=gcd| der gcd| der größte gemeinsame teiler"
"imaginary-part": "function=imaginärer teil, der imaginäre teil, der imaginäre teil"
"natural-logarithm": "function=ln| natürlicher logarithmus| natürlicher logarithmus"
"mfrac": "zähler; nenner"
"fraction": "zähler; nenner"
"out": "außerhalb von"
```

From `unicode.yaml`:

```
"\"": [T: "anführungszeichen"]
"&":  [T: "kaufmännisches und"]
"/":  [T: "schrägstrich"]
"@":  [T: "ät-zeichen"]
```

`unicode.yaml` line 122 is worse than untranslated: the backslash entry has Arabic text
(`قوس مربع مفتوح`, "open square bracket") where the German comment says `back slash`. The
translation is wrong, not just missing.

`UNTRANSLATED_STRINGS.txt` lists 96 German strings still waiting for a translation, including
`doppelintegral`, `dreifachintegral`, `obermenge von`, `teilmenge von oder gleich`,
`planck-konstante` and `umgekehrtes epsilon`.

## 5. What is missing

| Missing                 | Detail                                                                       |
| ----------------------- | ---------------------------------------------------------------------------- |
| A working rules payload | The wasm panics on the current set; the format or the file set is wrong      |
| `overview.yaml`         | Entirely German, byte-identical to `de/`                                     |
| `definitions.yaml`      | 46 German lines against 31 Arabic                                            |
| `unicode.yaml`          | 20 German lines, plus one wrong entry (backslash)                            |
| 96 listed strings       | `UNTRANSLATED_STRINGS.txt`                                                   |
| A test on the output    | The only Arabic rules test asserts the files load, not that speech is Arabic |
| A fallback that fires   | `arabic-math.js` is skipped because `arabicRules` is non-null                |
| A visible failure       | The panic is caught and logged to the console only; the reader is never told |

## 6. What does work

| Area                        | Status                                                               |
| --------------------------- | -------------------------------------------------------------------- |
| `arabic-math.js` verbalizer | Correct Arabic: `س زائد اثنان يساوي خمسة`                            |
| Arabic UI chrome            | `i18n.js`, 100+ strings, RTL layout                                  |
| RTL page direction          | `dir="rtl"` set from `lang`                                          |
| Arabic-Indic digits         | Spelled out as Arabic words                                          |
| Rule file loading           | 11 files, from the module URL, works cross-origin                    |
| Language switching          | `de`, `fr`, `pl` and the other 15 MathCAT languages switch correctly |

## 7. Suggested fixes, in order

1. **Find why the payload panics.** Compare the `ar` file set against a language that works
   (`de`) — same file names, same key order, same YAML shape. The panic on
   `Language: 'de'` with `ar` rules proves the payload is the problem.
2. **Make the fallback reachable.** Change the condition at `player-component.js:2324` from
   `!this.arabicRules` to a flag that records whether MathCAT actually accepted the rules, so
   `arabic-math.js` runs when the rules are rejected.
3. **Tell the reader.** Announce the fallback instead of only logging it.
4. **Add a test that asserts Arabic output**, not just that 11 files loaded.
5. **Finish the translation.** `overview.yaml` first, then `definitions.yaml`, then
   `unicode.yaml`, then the 96 listed strings.
6. **Fix the backslash entry** in `unicode.yaml:122`.

## 8. How to reproduce

```bash
cd /home/sophia/ReadAloud/read-aloud-player
python3 -m http.server 8181 &
chromium --headless=new --no-sandbox --disable-gpu --virtual-time-budget=25000 \
  --dump-dom http://localhost:8181/tests/_arprobe.html
```

The probe page boots the real component, waits for `mathcatReady`, then calls MathCAT with and
without the rules and prints each result. Delete `tests/_arprobe.html` when finished.
