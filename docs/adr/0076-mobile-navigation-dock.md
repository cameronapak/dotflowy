---
status: accepted
---

# Mobile outline navigation

## Header-only navigation (December 2026)

Below 768px, the solid toolbar now groups Today, Search and More. Today uses
Daily's existing header action and shows the current page with a quiet fill.
Higher contrast adds a ring. Daily off and narrow inline embeds omit Today.
Back leads to Home at the top level. From deeper pages the breadcrumb menu
lists Home first. At Home there is no leading control.

The body already reserves the device's safe area for the entire outline.
The toolbar adds 12px on each side inside that area so it doesn't count
the space for system controls twice.

The installed iPhone Duo app places the same actions below the system
controls on the outer display and the landscape inner display. Search sits
120pt above the bottom with all three actions present. The keyboard hides
the group. The portrait inner display, Safari (which owns its own sidebar)
and unrecognized window sizes keep the usual header.

Use the known standalone outer window sizes, not the editor breakpoint.
On iOS 27.2 WebKit excludes the 84pt column from the layout viewport and
reports zero side inset. Extend the paint area without widening the editor,
keep the scale stable across folds and forward document taps only when
they land on a visible action. When WebKit includes the column as a safe
inset, use ordinary fixed buttons instead. [Duet](https://github.com/JayFarei/duet)
doesn't handle the excluded column for us, so we don't need its runtime.

Quick add is the first action in More. It opens within the tap so a phone
can focus the draft. The + in the outline still adds a row in place.
Home from a deep page and Quick add each cost an extra tap. In exchange the
bottom stays free for writing, selection and suggestions. No dock, scroll
listener, extra bottom spacing or header divider is needed. The keyboard
editing bar stays independent.

## Previous decision (superseded)

The original dock design, performance measurements and tradeoffs follow.

The [embedded editor](./0101-embedded-outline.md) omits the dock and its bottom padding in an inline card. Expanding to fullscreen restores normal navigation without replacing the editor or its session. The keyboard editing toolbar is independent.

Below 768px, the outline puts **Home** and **Today** in a centered bottom dock.
Both keep visible labels. The top of the page is a toolbar in the iOS
shape: the way back on the leading edge, then **Search** and **More** sharing
one rounded group, then **Quick-add** as the one prominent action. Desktop keeps
its existing controls. This is a width decision, like narrow-screen sheets
([ADR 0066](./0066-narrow-screen-menu-drawers.md)), not the pointer-type decision
that controls the editing toolbar ([ADR 0030](./0030-mobile-actions-bar.md)).

Cameron approved this separation after trying a prototype. The detached Search
and Add circles were removed because they competed with navigation. Apple's
[tab-bar guidance](https://developer.apple.com/design/human-interface-guidelines/tab-bars)
separates navigation from actions, but explicitly permits a separate Search tab.
Putting Search and Quick-add at the top is our choice, not an Apple requirement.
The tradeoffs are poorer thumb reach and an extra tap for Filter.

## Toolbar and breadcrumb

At Home the toolbar has no leading content; the dock owns navigation. On a
zoomed page the leading edge is **Back to the direct parent**, labelled with the
parent's name, or a Home glyph at the top level. A chevron beside it opens the
existing breadcrumb sheet, listing Home first and then every other ancestor.
The focused node is not repeated; it is the page title below.

Cameron chose this over a restyle of the old trail, Home › … › parent,
after comparing both in a live lab. The old trail lost the Home button and the
parent name at 320px, and the restyle lost the parent name at 360px. Back +
chevron keeps a truncated parent name at both. Apple's
[toolbar guidance](https://developer.apple.com/design/human-interface-guidelines/toolbars)
puts the way back and the title on the leading edge, one prominent action on the
trailing edge, and at most three groups; this toolbar has three.

Space is the reason for the **More menu**: one sheet with the View menu's
items, then an Account and help section with the App menu's. This amends the
two-menu split in [ADR 0072](./0072-split-header-view-and-app-menus.md) on
narrow screens only. The accepted cost is a long sheet that scrolls to Sign out.
The unread-release dot moves to the More trigger, and its name gains
"(new releases available)". Search this view stays first in the View section.
Plugin header slots without a dock tab, such as Scribble's off-switch, join
Search and More in their group; the Spotlight indicator stays outside it.

## Existing behavior and plugin ownership

Find + filter ([ADR 0083](./0083-find-and-filter.md)) keeps Search opening the
shared Find palette. Below 768px its sheet opens at full height (`fullHeight`) and
follows the visible viewport, so the input, query chips, and results remain
usable above a docked keyboard. Search
this view, which opens Find on the current node ([ADR 0089](./0089-one-search-box.md)),
remains first in More; no toolbar icon is added.

Home uses `/`. Today shares the existing header action, including seed-entry,
focus-last, and in-stream scrolling; `/today` remains its normal link destination
for modified clicks and opening a new tab. Search opens the command center, not the
view filter. Quick-add opens the existing capture overlay; it does not navigate
to its destination. Capture's write timing and destination rules are unchanged.
There is no floating Quick-add button ([ADR 0049](./0049-quick-add-capture-surface.md)).

`HeaderSlotSpec.mobileTab` optionally projects a header destination into the dock.
The plugin supplies its label, icon, existing href, active-state predicate, and
optional same-tab `onSelect` handler; core owns layout and SPA links. Daily owns
Today, including the distinction between a day note, another scaffold node, and
a Day stream section. Turning Daily notes off removes Today and with it the
whole dock, without changing stored nodes: Home alone duplicates Back and the
breadcrumb sheet, so Cameron chose no dock over a one-button dock. The dock stays
unmounted until the account's editor preferences settle, then rises in once with
its final tabs; before this, it painted Home alone and grew a Today tab a moment
later.
Other zoomed pages select neither tab. No invented destinations or Node fields.

## Solid chrome, no glass

The header controls, dock, and editing toolbar use an opaque `--chrome-surface`
with a soft shadow (`--chrome-shadow` in `styles.css`). Light mode uses the
page background. In dark mode a shadow can disappear against the page, so we
mix in 10% foreground, then another 12% for the current dock tab. Mixing in
sRGB keeps both steps visible even on a pure black theme. No narrow-screen
chrome uses `backdrop-filter`. This replaces
the `@onlymoein/liquidglass` TabBar, Toolbar, and Button the dock and header
first used, and the shared check that swapped them for bordered controls.

Issue #581 asked for a lighter option on older phones. Measured in Chromium at
phone size with a throttled CPU, glass left scrolling at 60 fps but cost frames
whenever it animated: on one core slowed 3x, opening More ran at 27 fps with 25
missed frames on glass against 46 fps with 6 missed solid. Following the OS
alone could not reach iPhone users, because Safari never reports reduced
transparency. Cameron compared glass, frost, the bordered fallback, and this
soft style live on his phone and chose the soft style for everyone, removing
the package rather than offering it as a setting. A follow-up experiment with
Glisse in the editor still dropped frames opening More, even with a solid
sheet over a glass dock. We kept Soft as the only style.

The current dock tab is a quiet fill. Increased contrast and forced colors add
a 1px foreground ring to it and replace the soft shadow with a foreground edge.
The header is a native `role="toolbar"`: arrow keys, Home, and End move between
its controls. Quick-add's fill is `--primary`. Narrow-screen menus use the
shadcn Drawer, as amended in [ADR 0066](./0066-narrow-screen-menu-drawers.md).
Labels and native link semantics remain available to keyboard and
assistive-technology users. Header and dock targets are at least 44 CSS pixels.

The header pads its sides with `max(12px, env(safe-area-inset-*))`; the
body's existing padding keeps the top inset.
The dock includes safe-area insets and reserves bottom editor space so the
last node can scroll clear. [ADR 0077](./0077-screen-height-editor-shell.md)
positions the dock absolutely within the screen-height shell rather than fixed
against the viewport. A visual-viewport reduction greater than 100 CSS
pixels hides it, normalized for pinch zoom, leaving editing controls in charge.
This shares the existing docked-keyboard heuristic, not a universal keyboard API:
floating keyboards and engines without Visual Viewport cannot be detected.
Overlays retain the app's existing focus handling and modal layering.

## Stepping aside

Cameron asked for issue #610, which amends this ADR's earlier "the dock never
auto-minimizes" rule. The dock slides below the screen once the reader
scrolls the outline down by 24px, and returns after 24px of scrolling up, at
either end of the outline, on navigation, and when keyboard focus enters it.
Only scrolling that follows a finger or wheel counts, and only in the direction
that input asks for. The virtualizer re-seating rows, caret reveals, Spotlight
tweens, and drag autoscroll therefore never move it, and an iOS rubber band
past either end keeps it shown. It does not follow scroll velocity.

The dock also steps aside while a sheet or dialog is open, such as Quick-add or
More, while the touch selection's actions occupy the bottom edge
([ADR 0099](./0099-swipe-to-select.md)), and while the caret sits where the dock
would cover it, as with a hardware keyboard. The software keyboard still hides
it outright. Stepping aside uses the `translate` property, leaving `transform`
to the dock's entrance animation. Reduced motion fades instead of sliding.
A dock that has stepped aside takes no taps but stays in the accessibility
tree.

## Verification and limits

Browser journeys cover navigation, selection, search, real capture persistence
through the app API contract, Filter focus, Back and the breadcrumb sheet, the
More menu, Daily-off, reduced-motion fallback, keyboard geometry, target sizes,
and the 767px/768px boundary. Check rendered
light, dark, increased-contrast, narrow, and editing states, plus existing header, capture,
Day stream, and editing-toolbar journeys. Run the real Worker app before delivery.

Neither desktop emulation nor Linux WebKit
proves real iPhone keyboard animation, safe-area reporting, screen-reader
behavior, or battery/GPU cost. Keep those on the physical-device checklist.
No automated monitoring is implied.
