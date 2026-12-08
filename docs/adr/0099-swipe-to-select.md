---
status: proposed
---

# Swipe a row to select it

**What.** On touch, swiping an outline row sideways, in either direction,
selects it (ADR 0018) and opens the touch selection actions. Craft swipes left;
right is the habit from Mail, so both count. With a selection open, a swipe on
another row adds it, as tap-to-add does, and a swipe on a selected row takes it
back out. The selection stays one sibling run, so unselecting cuts the run at
that row and keeps the part on the anchor's side; unselecting the last row
clears it. Swipes never restructure the outline. Mouse and pen do not swipe.

**Gesture ownership.** A row already serves vertical scrolling, tap-to-edit
(ADR 0029), native long-press text selection, the bullet's 350 ms hold to
reorder (ADR 0010, ADR 0069), and tap-to-add selection. The swipe claims a touch
only when all of these hold:

- The finger moves at least 10px, mostly sideways (|dx| ≥ 1.2·|dy|), within
  350 ms of touching down. Later movement belongs to the long press, and a
  mostly vertical move is a scroll.
- The touch starts at least 24px from either screen edge, which iOS Safari
  keeps for back and forward.
- The touch does not start on a chevron, link, input, embed frame, or another
  control inside the row. The bullet counts as row surface.
- The row holds no non-collapsed text selection.

On coarse pointers `.outline-row` sets `touch-action: pan-y pinch-zoom`, so
the browser keeps vertical scrolling and pinch zoom and hands sideways moves to
pointer events. This amends ADR 0069: horizontal canvas panning now starts from
the indent gutter or from space outside rows, not from row text. The cost: a
top-level row has no gutter, so with the canvas panned right and only shallow
rows on screen, nothing visible pans it back. Scrolling back to a deeper row's
gutter recovers. We accept that for now because sideways panning
is rare on a phone and the swipe is not; a pan handle or a
pan-back-on-scroll rule can follow if it bites.

**Commit and feedback.** A right swipe moves the row with the finger for 32px,
then slows down; a left swipe moves it only 14px, so its bullet stays on
screen. No icon shows: icons beside the row read as task completion next to
checkboxes. At 56px of finger travel the row's resting slot takes the
selection's own fill, or loses it when unselecting, so releasing changes no
color: the row glides back into a slab that is already there. A swipe never
focuses a row's text, so the keyboard stays closed, and a tap that starts
right after a swipe is still a tap. The actions keep it closed too: Delete
leaves the caret off the surviving neighbor, and Move and Mirror open their
picker without focusing its search box. A selection that began with the
caret in a row, as Shift+arrow and the toolbar's Select do, still gets its
caret back.

**Circles.** While a selection is open, every row shows a circle at its right
end in place of the chevron, filled on selected rows (Craft). A tap on a circle
toggles its row: an empty one adds it, as tap-to-add does, and a filled one
takes it out. A press on an empty circle that slides up or down selects the
run from the pressed row to the row under the finger, as in Photos. A slide
from a filled circle takes its mode from the first row it reaches: an
unselected row grows the selection that way, keeping the run's far end; a
selected row unselects the stretch the finger covers, the pressed row
included. The selection stays one sibling run, so a stretch cut from the middle
keeps the anchor's side. Unselecting every row ends the selection on release.
The outline does not scroll during either slide.

**Nothing moves on release.** Selecting opens the selection bar in the
subheader band, which used to push the outline down by its height under the
finger. The band now scrolls the outline by each change in its height while a
`data-subheader-anchor-rows` child opens or closes it, so rows stay put. A
sliding row clips to its slot, so it never widens the canvas and the selection
actions' scroll-into-view never pans the outline sideways.

**Why not ui-sdk.** `@ui-sdk/core` has `createSwipeActions`, an iOS Mail-style
swipe that reveals action buttons. Adopting it would mean rebuilding rows as
ui-sdk parts, the same blocker as its lasso. It also captures the pointer.

**Not chosen.**

- Swipe right to indent, left to outdent (the first prototype). It worked,
  but Cameron preferred selecting on his phone: selection reaches every bulk
  action, including Move, Move up and down, Complete, and Delete.
- Swipe left to delete with a confirm. Delete is already in the selection
  actions, one swipe and one tap away.
- An icon while swiping, beside the row or in a bubble at the screen edge.
  Every icon tried (check, list, cursor) competed with task checkboxes.
- Swipe to reveal action buttons (Indent, Outdent, Complete, Delete). It is
  slower for the common move and duplicates the row ⋯ menu (ADR 0094).
- Depth scrubbing, where one swipe can cross several levels. The hold-to-drag
  reorder already sets arbitrary depth with a drop line; one level per swipe
  stays predictable.
- Bullet-only swipe. It is easier to keep apart from text gestures, but it is a
  small target, and the 350 ms rule already separates swipes from long presses.
