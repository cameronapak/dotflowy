# Field edits: serialize, coalesce, ignore echoes on the caret

**The symptom.** Typing into a bullet scrambled characters and jumped the caret mid-word — the
outline felt unusable under fast input. (Real report: "characters jumble up while I'm typing.")

**The mechanism.** A field edit is direct (`setText` → `nodesCollection.update` → `onUpdate` →
PATCH), one transaction PER KEYSTROKE, and the bullet is a manually-managed `contentEditable` whose
store-sync effect repaints the DOM whenever `node.text` differs from what it last wrote. The
per-keystroke text path is correct in isolation but exposed to the same two races `runStructural`
closes for structural writes (see [ADR 0009: Atomic structural writes](./0009-atomic-structural-writes.md)) — only here they land on the DOM you're actively typing into:

- **Out-of-order persistence (the field-edit twin of P3).** Each keystroke fires its own PATCH, and
  separate fetches have no ordering guarantee (HTTP/2 muxing, Worker dispatch). `PATCH("ab")` can
  reach the DO _after_ `PATCH("abc")`; last-writer-wins persists the stale `"ab"` and broadcasts it
  as the newest `seq`. The echo overwrites the live row with older text and the `"c"` is lost — and
  it survives refresh. This is genuine data loss, not just a flicker.
- **The overlay/echo gap (the field-edit twin of P2).** A direct `collection.update` overlay drops
  on the PATCH's HTTP ack, which is a _separate_ channel from the WS echo that carries the same text.
  If the ack lands first, the readable value momentarily falls back to the synced base (an older
  echo), the sync effect repaints the focused bullet to that stale text and re-clamps the caret, then
  the echo arrives and it snaps forward. That round trip is the visible scramble.

**The cure — two independent halves, both shipped:**

- **Serialize + coalesce the field PATCH (`api.ts`, `updateNodes`).** Field edits share the
  queue with `persistBatchE`. Until a flush starts or a structural write seals the generation,
  callers merge into one pending map (last write wins per field) and receive the same promise.
  One PATCH settles that promise, so all merged transactions succeed or roll back together. Order is
  guaranteed (one request at a time), so the out-of-order race is gone. **This is also the cost
  lever:** a burst of N keystrokes costs ~1 Worker+DO round trip per RTT instead of N — a 40-char
  bullet bills a handful of requests, not 40. There is **no artificial debounce latency**: the
  optimistic overlay is already on screen, and we only ever batch what is already in flight.
- **Ignore echo-driven repaints on the focused bullet (`collection.ts` `echoedText` +
  `editor-decoration.ts` `useStoredTextDecoration`).** Only this page's own frames set `echoedTextFor`.
  A peer frame clears it so the focused row can display the peer's text before the next keystroke.
  While THIS bullet is focused the `contentEditable` is the source of truth, so the effect skips its
  repaint when the incoming `node.text` equals that last echo — i.e. the network reflecting your own
  (possibly stale/out-of-order) keystrokes back. The discriminator works because a LOCAL change
  (undo/redo restore, a slash insert) writes a value that does NOT match the latest echo and so still
  repaints; the echo only matches AFTER the local change has itself echoed. Reconciliation for the
  skipped case resumes on blur (`onBlur` re-reads the DOM).

**Reconnect after a peer edit.** A queued text PATCH can overwrite a peer's saved split before
Undo runs. For each edited bullet the browser keeps the first `expectedText` and the last desired
text in the generation. Before writing any rows the DO checks that the stored text still matches
the starting value or already equals the desired value (a retry after a lost reply). Otherwise
it rejects the generation with 409 and the browser rolls back. Edits to other bullets or other
fields do not invalidate that text comparison.

**Retry after a lost reply.** A peer can deliberately restore the starting text, or change
only a checkbox. Comparing text cannot identify a duplicate request. Each field generation
sends a fresh receipt UUID and its last known sequence, unchanged across transport attempts.
The DO stores the UUID on the last changelog frame in the same transaction as the edit.
If no target exists, it records an empty frame so a retry cannot edit a restored bullet.
A retry returns that sequence without writing or broadcasting again. If the UUID is missing
and the changelog no longer covers the interval, reject the request as stale. This bounds
receipt storage to the replay window. Older clients without receipts retain the text check
but need a reload for duplicate protection.

**Recovery after rejection.** Once a text PATCH fails (including exhausted retries), keep the
nonempty text from the failed generation in this browser's local storage under the signed-in
account. Contiguous edits to the same draft replace its intermediate text. Blocked or full
storage leaves a tab-only copy with a warning. Review lets the user copy, discard, or append a
new Home bullet with a stable ID and a sequence check. Never replay the rejected edit over the
original. Remove the draft after confirmed persistence, explicit discard, or account deletion
on this device. Clearing site data also removes it. This isn't an offline queue: closing the
tab before failure, structural operations and session Undo history aren't covered.

**A third race, found later: the superseded render.** The store-sync effect runs after a render,
not with it. A keystroke can land between a render's commit and that render's effect. By then the
DOM and the store hold the newer text, but the effect still holds the older text it rendered with.
It repainted the DOM back to the older text, and the next render painted the newer text again with
the caret one place back, so the rest of the word landed before the last typed character. A browser
test caught it once in 48 runs on a loaded CI runner: typing `Keep #urg` produced `Kep #urge`. The
effect now reads the store's current text (`getLiveNode`) and leaves the DOM alone when the store
has already moved past its render; the newer render reconciles. `keepsFocusedDom` in
`focused-repaint.ts` holds the two reasons a focused editor is not repainted, with a unit test
for each.

Rows and zoomed titles share that effect. History restoration bypasses the
focused-echo guard. A shorter stored prefix can be a peer deletion, so titles
and rows both repaint it unless the live store has moved on or it is an own
echo. Otherwise the next keystroke restores deleted text. Quick-add keeps its
separate draft adoption path rather than applying stored text over its live draft.

**A fourth race, for fields the caret guard cannot cover.** TanStack DB keeps a completed direct
update's overlay only until the next sync commit, and the synced row still held the pre-PATCH
values until the PATCH echoed. So an echo of an OLDER keystroke rolled a newer field change back on
screen. Typing `[` then `]` on existing text made a task, and about a second later the `[` echo
(still a plain bullet) removed the checkbox until the `]` echo restored it. The same applies to any
`kind`, `isTask`, or `completed` change that follows a text PATCH in flight. The cure: when a field
PATCH is acknowledged, `collection.ts` writes its changes into the synced row (`ackedFields`) and
lays them over every frame older than that PATCH's `seq`; its own echo, a later frame, or a snapshot
that covers the `seq` retires them. Track the sequence per field: acknowledging a bookmark
must never extend an older text overlay past a peer's edit. Echoed text (`echoedTextFor`) and `syncedNodes` still record
only what the server sent. A snapshot replaces the synced base and clears old echo
markers: a peer can restore an earlier value while this tab misses changes. The
focused editor must repaint that value before building its next PATCH.

When a snapshot moves the applied cursor backwards, discard acknowledged overlays
and reset the write queue to the restored sequence. Reject queued writes and late
replies from the old timeline through the normal conflict path. A snapshot behind
an HTTP acknowledgement alone is not a rewind: its echo can still arrive.

**This does NOT walk back "field edits must not await an echo."** The overlay still drops on the
PATCH ack (snappy typing, no `waitForSeq`); the focused-bullet guard is what makes the surviving
ack/echo gap harmless, instead of holding the transaction open per keystroke. Field edits stay
_direct_ (they never join `runStructural`) — they are now serialized and coalesced, not made atomic
or echo-held.

**Don't:** send one PATCH per keystroke again ("each field edit is already one frame") — true
per-call, but rapid calls race out of order and bill one DO write per character; debounce the text
PATCH on a timer (adds latency and can lose the last edit on unload — coalescing gets the same
savings with neither); or remove the focused-bullet echo guard ("the store is the source of truth")
— it is, except for the one node whose caret the user owns, where repainting an echo is the scramble.
