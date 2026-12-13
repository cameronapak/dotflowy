---
status: accepted
---

# Allo font experiment

Settings → Experiments offers **Allo** in place of Geist. Allo is a free
variable font by Josh Puckett, redrawn from Inter, under the SIL Open Font
License 1.1. Its weight and roundness axes and stylistic sets let someone tune
how Dotflowy feels, the way color themes tune its palette
([ADR 0082](./0082-color-themes.md), [ADR 0088](./0088-custom-themes.md)).
Geist stays the default.

## Preference

- `experiment:allo-font` lives in `account-prefs` beside Sandbar Stream
  ([ADR 0097](./0097-stream-capture-connection.md)). A missing row means off.
  Saves are optimistic with rollback
  ([ADR 0064](./0064-account-wide-editor-feature-preferences.md)).
- The knobs (weight 300–550, roundness 0–100, and the `ss01`, `ss02`, `ss03`,
  and `ss05` letter styles) live in `account-prefs` as
  `experiment:allo-font-settings`, so desktop and phone look the same. The
  Worker stores the value undecoded; `src/data/allo-font.ts` decodes it, and
  anything invalid or from a newer client falls back to the Friendly knobs.
- A knob change paints at once and saves after a 400 ms pause, so a slider
  drag writes once. Saves run one at a time, in order, like color theme saves,
  and closing the tab mid-pause saves at once. `TypefaceSync` adopts the
  account's switch and knobs whenever they change, but not while a change
  waits or saves.
- `dotflowy:typeface` caches the last known family and knobs. `typeface.ts`
  applies them when the app's script loads, before the account does, so a
  reload keeps the font. Unlike the color theme, they are not in the inline
  head script, which matters little because the shell shows no text first.
- In Settings → Experiments, Allo and Sandbar Stream each use the same
  collapsible row as plugins: the switch turns the experiment on, and the
  chevron shows its options.
- Weight stops at 550. Higher body weights made the whole outline read as
  heavy, and bold, which steps 300 above the body, nearly hit Allo's 900
  ceiling. Normal text follows the knob, and medium, semibold, and bold step
  100, 200, and 300 above it.
- Knobs are open to every plan while this is an experiment.

## Files and weight

The full `AlloVariable.woff2` is 952 KB. `scripts/allo-subsets.sh` fixes
optical size at Text (14), which is what outline sizes use, keeps weight and
roundness variable, and splits the font by script with `unicode-range`, so a
page downloads only what its text needs. Arrows, math signs, and interface
keys that sit beside letters stay in the latin file, because Allo's contextual
lifting (`A→Z`) only works within one file. Where ranges overlap, the face
declared last wins, so latin is declared last and keeps combining accents with
their letters:

| File       | Size   | Covers                                  |
| ---------- | ------ | --------------------------------------- |
| latin      | 200 KB | Western European languages, punctuation |
| latin-ext  | 124 KB | Central European, Baltic, Turkish, more |
| cyrillic   | 101 KB | Russian, Ukrainian, Belarusian, more    |
| vietnamese | 39 KB  | Vietnamese diacritics                   |
| symbols    | 37 KB  | Rarer arrows, math, and shapes          |

An English outline loads one 200 KB file, against Geist's 29 KB. On throttled
slow 4G with an empty cache, the font finished about 0.9 s later than Geist
and the first paint did not move. `font-display: swap` shows the system font
until Allo arrives.

Allo has no Greek, Arabic, Hebrew, Indic, or CJK glyphs. Those characters fall
back to the system font, as they already do with Geist. Someone who writes
mostly in those scripts gains little from the experiment.

## Limits

- Allo's true obliques ship only as static files, so italic text in the
  variable font is synthesized.
- Optical size is fixed, so large zoomed titles use Text spacing rather than
  Display. Keeping `opsz` would roughly double each file.
- Monospace text stays Geist Mono. Geist Mono has no stylistic sets, so the
  letter styles leave it alone.
- The Focus session's floating window mirrors the page root's classes and CSS
  variables, so it shows the same Allo knobs.
- The typed-arrow ligature renders `->` as an arrow. The saved text is
  unchanged.
