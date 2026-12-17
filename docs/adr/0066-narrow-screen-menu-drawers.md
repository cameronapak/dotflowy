---
status: accepted
---

# Narrow-screen sheets and typing suggestions

Below 768px, the View and App menus ([ADR 0072](./0072-split-header-view-and-app-menus.md)), breadcrumb overflow, the calendar month picker,
Quick-add destinations, and the Settings theme menu use the shadcn Drawer (Base UI Drawer). The narrow-screen link form uses
the same owner. Typing suggestions (`/`, `#`, and
`[[`) use a compact results panel above the keyboard instead. At 768px and above,
the existing anchored menus and popovers remain unchanged except for typing
suggestions on coarse-pointer screens up to 500px tall. Landscape phones use
the keyboard panel there too. When only one line fits, the panel takes the
toolbar's place beside the caret ([ADR 0077](./0077-screen-height-editor-shell.md)).

This supersedes the original Base UI drawers, the later React Aria Sheet, and
the Liquidglass Sheet Cameron chose after trying a lab. In December 2026 he
chose to remove Liquidglass entirely for the solid chrome of issue #581
([ADR 0076](./0076-mobile-navigation-dock.md)), with shadcn's Drawer as the
sheet. A modal sheet is not suitable for suggestions that must leave focus in
an external editor.

## Modal sheets use the shadcn Drawer

`src/components/ui/drawer.tsx` is shadcn's `base-nova` Drawer, on Base UI's
Drawer, which the app already depended on. `menu-sheet-content.tsx` is the one
owner every narrow-screen sheet goes through. The sheet floats 8px above the
screen's bottom edge with all corners rounded. It uses the theme's popover
color in light mode and the [raised chrome surface](../../DESIGN.md#elevation--depth) in dark mode. The backdrop
dims the page without blurring it during the slide. The sheet sizes to its
content, up to the screen height less the top safe
area. Find opens at that full height because its results grow while typing.
There are no medium and large detents: the accepted cost against the
Liquidglass Sheet is that a long menu, such as More, opens at full height
instead of half height. The handle swipes the sheet closed; content scrolls
inside it. The sheet rests on the visible viewport from `useKeyboardViewport`,
so a docked keyboard that shrinks or pans it keeps the whole sheet and the
focused field in view, replacing the Bun patch on the old package.
Each sheet has a visually hidden title for its accessible name. There is no
app-made title bar or X button.

Pointer opening focuses the sheet, not the first menu item; keyboard opening
focuses the first enabled item, and `data-sheet-autofocus` fields win in both
cases, without scrolling the page. Tab reaches the controls after a pointer
opening. Base UI restores focus to the trigger. After pointer dismissal, only
the restored trigger's ring is suppressed; keyboard use restores it.
`onOpenChangeComplete(false)`, after the exit animation, runs link submissions
and menu-to-dialog handoffs: menu actions that need a new focus target use
`onAfterClose`; clipboard writes and new tabs stay in the original click to
retain browser user activation. Destination selection also waits for that
boundary before returning focus to the Quick-add draft. Nested sheets, such as
Quick-add's destinations inside the capture dialog, close one level per
Escape through Base UI's dialog tree.

App separators keep 10px by 16px spacing in the border color. Safe-area
spacing keeps controls clear of screen edges. Increased contrast and forced
colors replace the soft shadow with a foreground edge.

Header toggles stay open. One-shot actions, radio choices, and navigation close
the sheet.
Header and breadcrumb menus share open state across the width breakpoint and
focus their first enabled item for keyboard opening. Arrow keys skip disabled items.
Calendar month navigation stays open; selecting a day closes it.

Quick-add's destination sheet stays inside the capture dialog's focus
boundary. Escape, handle swipe, and outside press dismiss the destination sheet
independently.
The draft and capture engine are unchanged. This supersedes the narrow-screen
anchored-popover choice in [ADR 0049](./0049-quick-add-capture-surface.md).

## Typing suggestions remain part of editing

The keyboard-attached results panel has no dialog, backdrop, title, handle, or
close button. It shows up to three 44px rows, scrolling additional results,
with a brief enter/exit transition and no animation on each filtered row.
Mobile commands show labels; desktop retains descriptions. While suggestions
are present, they replace the editing toolbar rather than stack above it.
Pointer type still controls whether that toolbar exists ([ADR 0030](./0030-mobile-actions-bar.md)).

Opening, scrolling, selecting, and Escape dismissal preserve the editor's
caret and keyboard. An outside tap dismisses suggestions and may move focus
naturally. Dismissal leaves the typed trigger and query intact. The same input,
filtering, replacement, and keyboard handlers serve outline rows, zoomed
titles, and Quick-add. The toolbar still inserts a literal `/`.

The panel follows the visual viewport without moving the outline. Only a
covered caret requests a minimal smooth page scroll, using the actual panel
height, not its maximum. If a full line cannot fit above the panel, wait for
the outline to resize before scrolling. The keyboard can shrink the viewport
before the daily calendar collapses. Active-option navigation scrolls only the result
list. Editing space and nonsticky chrome last for the editing session, not
the menu's lifetime, so filtering and dismissal do not clamp the page's scroll
position. Quick-add budgets space for suggestions and scrolls its draft
internally when text wraps. Exiting suggestions are inert; reduced motion
removes the panel transition and smooth caret scroll.

## Safe areas and verification

The app opts into `viewport-fit=cover`. Page content, sticky chrome, sheets,
typing suggestions, the editing toolbar, and the capture button account for
safe-area insets. Keyboard-attached controls add bottom spacing only when the
visible viewport reaches the layout viewport's bottom.

Playwright covers focus, selection, nested dismissal, scrolling and handle swipe
reversal, reduced motion, synthetic keyboard viewports, and the 767px/768px
boundary. A WebKit regression covers touch selection: preventing touch
`pointerdown` suppresses its click, so suggestions prevent only `mousedown`
focus changes. Real iPhone keyboard animation, momentum, rubber banding, safe-area
reporting, and Safari/PWA focus behavior still require a device check.
