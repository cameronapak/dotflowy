---
version: alpha
name: Dotflowy
description: A text-first outliner with solid, softly raised controls. Base Dotflowy palette and shared geometry.
colors:
  primary: "oklch(0.205 0 0)"
  primary-foreground: "oklch(0.985 0 0)"
  background: "oklch(0.98 0 0)"
  foreground: "oklch(0.27 0 0)"
  dark:
    primary: "oklch(0.922 0 0)"
    primary-foreground: "oklch(0.205 0 0)"
    background: "oklch(0.205 0 0)"
    foreground: "oklch(0.92 0 0)"
typography:
  reading-small:
    fontFamily: Geist Variable
    fontSize: 15px
    lineHeight: 1.5
  reading:
    fontFamily: Geist Variable
    fontSize: 17px
    lineHeight: 1.5
  reading-large:
    fontFamily: Geist Variable
    fontSize: 19px
    lineHeight: 1.5
rounded:
  menu-row: 12px
  menu: 18px
  sheet: 28px
  full: 9999px
spacing:
  menu-inset: 6px
  sheet-inset: 8px
  phone-gutter: 16px
motion:
  touch-selection:
    duration: 150ms
    timingFunction: ease-out
components:
  outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    typography: "{typography.reading}"
  outline-dark:
    backgroundColor: "{colors.dark.background}"
    textColor: "{colors.dark.foreground}"
    typography: "{typography.reading}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.full}"
  button-primary-dark:
    backgroundColor: "{colors.dark.primary}"
    textColor: "{colors.dark.primary-foreground}"
    rounded: "{rounded.full}"
  desktop-menu:
    rounded: "{rounded.menu}"
    padding: "{spacing.menu-inset}"
  desktop-menu-row:
    rounded: "{rounded.menu-row}"
  phone-sheet:
    rounded: "{rounded.sheet}"
---

# Dotflowy

## Overview

The outline is the page. People come here to finish a thought. Let them see their words first, where they are in the tree second, and how to get back third.

Before adding a control, ask: what did the writer just do that makes this useful now? When they finish, give the space back. Put occasional actions in a menu near their target and keep the same action reachable by keyboard. If their words are at risk, say so even if it breaks the quiet.

This guide covers the app. The [brand guide](https://dotflowy.com/brand-guide) covers the public identity. The tokens above describe the default theme and shared measurements. Use the live variables in [styles.css](./src/styles.css) and the [shared controls](./src/components/ui/) in code. When those defaults change, update the matching tokens here and run `npx @google/design.md lint DESIGN.md` ([format specification](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)).

Start with the [shared control catalog](./src/components/ui/INDEX.md). Use `ResponsiveMenu` when the same action needs a desktop dropdown and a phone sheet. Before adding a variant, compare the same task on both devices at rest, in use and after dismissal. Include failure and recovery if the action changes writing. Record what must stay true in this guide and keep the examples with the change.

## Colors

Change the theme without changing what draws the eye first. Use `--background` and `--foreground` for reading, `--muted-foreground` for supporting detail and `--primary` with `--primary-foreground` for the main action.

A bright primary can work on a button and still be wrong for a line of text. Use the app's derived roles rather than copying colors from a [theme](./src/themes.css): `--link` for links, `--primary-ink` for text in node-link chips, `--accent` for quiet menu highlights and `--chrome-selected` for selection on a Soft surface.

Keep Mountain Lake visible behind the outline without letting the image determine text or control contrast. Check the lightest and darkest parts of the image. Pair a highlight swatch with its color name and a selected state with a visible mark or fill and an accessible state.

## Typography

Use the app font so the Allo experiment works alongside the Geist default. The landing site uses Geist only. Let the reading size change the outline independently of toolbar labels. Align bullets, checkboxes and plugin marks to the first line via `--reading-line-box`, including on wrapped rows.

## Layout

**Desktop:** Keep the path on the left and group Today, Search, View options and account controls on the right. Home needs no button back to itself. Give Search the same visual weight as its neighbors. Keep view actions separate from account actions. Settings comes first in the account menu, with occasional links under About Dotflowy.

**Below 768px:** Keep Today, Search and More together, without a header rule or persistent bottom bar. Omit Today when Daily is off or the editor is in a narrow inline embed. Back returns to Home one level down. Deeper in the tree, put Home first in the ancestor menu. More → Quick add captures a thought; the inline + adds a row in place. Keep the keyboard toolbar independent of navigation.

Quick add opens a phone sheet with the destination and Done above the draft. Focus the draft during the opening tap. Keep Save & add another above the keyboard and leave focus in the editor between captures. Swiping down or tapping outside keeps nonempty text. Desktop keeps its keyboard shortcuts.

Give temporary context, such as Back to search with its query, a subheader outside the editable tree. On short screens, collapse the week strip for the keyboard and keep the Focus timer compact. Leave room for the caret, safe areas and installed window controls. In presentation mode, keep links usable and hide edit pencils.

## Elevation & Depth

Use **Soft** for raised controls. One container paints the surface and casts `--chrome-shadow`. Keep the contents transparent. In Find, the input area, filters and results should read as one sheet even when the list is empty.

- Light: `--chrome-surface` uses the page background. `--chrome-selected` mixes in 8% foreground in Oklab.
- Dark: mix 10% foreground into the background in sRGB, then 12% foreground into that raised surface for selection. This keeps three visible levels even on black.
- Phone menus use the theme popover in light mode and the raised surface in dark mode. Dim the page behind the sheet without blurring it. Preserve a visible edge in increased contrast and forced colors, where shadows may disappear.

Soft is the only navigation style, even where older class names still say `glass`. Opening More with glass missed 25 frames versus 6 with solid controls in Chromium at 3× CPU slowdown. A separate Glisse trial still dropped frames. These were simulated conditions, not a phone benchmark.

## Shapes

Use [pill buttons](./src/components/ui/button-variants.ts) for text and circles for icon actions, including the row ⋯. Use free Hugeicons at their default stroke and give icon buttons accessible names. Keep [inputs](./src/components/ui/input.tsx) rounded with visible focus and error states.

Nest curves: an 18px desktop menu with 6px padding leaves a 12px row radius. Rows are at least 36px high. Apply the same geometry to `/`, suggestions and action menus. Phone sheets float with an 8px inset and four 28px corners. Aim for 44px touch targets. Expand the hit area of small marks without inflating the bullet or stealing taps from the text.

## Motion & Micro-interaction

When a row refuses an action, keep focus in place and give feedback on that row. Use `rejectRow` for a brief shake, or a tint pulse with reduced motion. If the reason is visible, the row alone is enough. If the user can’t see what blocked the action, add a short explanation in a toast. Reuse one toast ID per reason so holding a key never stacks messages.

A bullet with a file or image is never empty. Editing or cutting its text leaves the attachments in place. Backspace on an attachment-only bullet shakes the row without a toast. Give each attachment an explicit Remove action with Undo. Deleting the whole bullet intentionally still removes its contents together.

Keep scrolling and text entry responsive while controls change. The touch selection token describes the row background transition, not a duration for every animation. Swipe selection should leave the reader at the same place and preserve vertical scrolling and pinch zoom. Respect reduced motion and make the final state clear without movement. Check menu opening and dismissal under CPU slowdown as well as idle scrolling.

## Voice & Content Strategy

Use sentence case and name the outcome: “Show in outline”, “Back to search”, “Report a bug”. Give empty states a way out. For a filter with no matches, show what removing a condition would reveal and offer to clear it. For recent edits show relative time with the exact date and time available on hover. A source app identifies where a node originated. It cannot tell us who edited it last.

### When writing is at risk

Keep ordinary saves silent. Seeing text in the outline doesn't mean the server saved it. Never infer save status from the connection or show a permanent sync indicator.

While editing offline, keep a short subheader visible through typing. Use the [glossary](./ux-writing.json) to distinguish saving on this device from syncing with other devices. Say “Saved on this device” only after a local write succeeds. Explain whether sync starts automatically or the writer needs to reopen Dotflowy online. If a save fails, remove that reassurance and let the recovery notice explain what to do.

Say what happened, where the words are and what the writer can do next. Keep one [recovery notice](./src/data/save-failure.ts) available while a draft needs attention. Never promise a copy you don't have.

Keep a scrolled bullet in place when the connection changes. At the top of the outline, make room for the notice so it never covers the first bullet. Keep Review above the phone keyboard, even while the editing toolbar closes. Open the review at the beginning of the draft, never on Discard. Escape returns to Review without removing the draft.

| What the editor knows                              | What to say and offer                                                                                                                                                                                            |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The device holds a draft                           | “Your text is on this device.” Offer [Review text](./src/components/recovery-drafts.tsx), then Copy or Save as new bullet. Explain that the new bullet goes at the bottom of Home and leaves the original alone. |
| Only this tab holds the draft                      | “Your text is only in this tab. Copy it before closing or reloading.”                                                                                                                                            |
| The edit was undone and there's no draft to review | “Your recent edits were undone. Check your connection and try again.”                                                                                                                                            |

## Components

### Writing and selecting

On desktop, a caret is enough for typing. Show formatting when someone selects words. On touch, use the space above the software keyboard for editing actions. Replace those actions with formatting while words are selected. When the keyboard closes, hide the strip even if the bullet still has focus. Screen width alone can't tell you when to show it.

Teach one useful next move when the writer can use it. While selecting bullets, keep the row under the finger and show the count, “Tap bullets to add” and Done. Done removes the hint and controls without opening the keyboard. Keep an alternative to swiping in plain sight: Select in the editing strip.

### Node actions

Clicking the bullet zooms. Right-click, the row ⋯ and `Mod+Shift+.` open the same actions. On desktop, View options → Node actions targets the zoomed node even with the caret in a child. Keep Copy as Markdown above Collapse all and Expand all. Leave Present in the toolbar rather than repeating it in View options.

### Find and filters

Start with bookmarks and a short set of useful actions. Keep the full catalog behind Commands. For plain words, show up to three matching commands above the notes. Highlight the first literal note match so typing “lake” and pressing Enter opens the note. Pressing ↑ reaches the Mountain Lake theme action.

Without a literal note match, select the first enabled matching command if available. Only check command labels for typos after literal matching fails on queries of at least four characters. Require literal matches for Delete and Sign out so a typo cannot select either by default. Hide commands for structured queries.

Expose Yes and No directly for binary filters. Tap the selected answer again to unset it. Use pickers for tags and highlights. Stack filters on phones and summarize active choices when collapsed. Keep Show in outline (`Shift+Enter`) beside the desktop query and reserve the footer for navigation hints.

### Settings, plans and feedback

Open Settings on Appearance with a desktop sidebar or phone section picker. Preview a nested outline so people can judge indentation, contrast and selection together. Make the free default theme clear. Compare Pro and Founding side by side where space allows. Return billing flows to Plan & billing and keep redemption on its dedicated link.

Separate bugs from ideas. Every plan can report a bug without a subscription prompt. Keep technical details opt-in, one close control and Review within reach. Keep Free membership messaging on the idea path with a public GitHub alternative. For longer tasks like CLI setup, use the full phone height and reveal instructions as needed.

## Do's and Don'ts

- Check Home, a deep path and a zoomed note at 1128 × 657. Tab through the toolbar and open a menu. Keep focus visible and return it to the trigger on dismissal.
- Try Find at 390px wide with filters open, empty results and a long list. At 466 × 288, check that the keyboard leaves the current row and sheet actions reachable. Avoid fixed heights based only on the unoccluded screen.
- Compare the same wrapped, nested bullet with a link, tag and highlight at rest, selected and under an open menu. Try default light and dark, Mountain Lake and a vivid custom theme with different primary and accent colors at small and large reading sizes.
- Check hover, selection, focus and disabled states. Don't depend on a shadow, blur or color alone to distinguish them.
- Try reduced motion, reduced transparency, increased contrast and forced colors. Check touch and the installed title bar on real devices before drawing conclusions from emulation.
