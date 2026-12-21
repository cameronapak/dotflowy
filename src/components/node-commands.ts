import type { PointerEvent } from "react";

import type { NodeKind } from "../data/schema";

/**
 * The per-bullet command set the editor hands to every row (OutlineRow, the
 * zoomed title, the mobile bar facade). Keeping them as a single object avoids
 * each row importing mutations + focus logic directly. Must be referentially
 * stable, or every row re-renders on every keystroke (ADR 0014).
 */
export interface NodeCommands {
  onTextChange: (id: string, text: string) => void;
  // Ordered SOURCE offsets: replace the selection and split at its start.
  onEnter: (id: string, selection: { start: number; end: number }) => void;
  onIndent: (id: string) => void;
  onOutdent: (id: string) => void;
  // Move a bullet (and its subtree) up/down among siblings; at the edge it
  // reparents into the parent's adjacent sibling. See ADR 0009.
  onMoveUp: (id: string) => void;
  onMoveDown: (id: string) => void;
  // Reorder within the current sibling group, never reparenting at an edge.
  onMoveToEdge: (id: string, edge: "top" | "bottom") => void;
  // Delete a bullet and its entire subtree, then focus a neighbor.
  onDeleteNode: (id: string, onApplied?: () => void) => void;
  // Backspace at the start of a paragraph that HAS text: merge it into the row
  // visibly above (the inverse of onEnter's mid-split). Takes the INSTANCE id,
  // like onDeleteNode -- the row disappears, and position is local to where it
  // sits (ADR 0022); the text lands on the TARGET's content id. Bullet-only:
  // the zoomed title and the quick-add mini editor don't bind Backspace at all
  // (the three-path trap), and joining a zoom root into a node outside the view
  // is incoherent. Refuses -- with a shake, and a toast when the reason isn't
  // on screen -- rather than reparenting children or merging across anything
  // hidden.
  onJoinPrevious: (id: string) => void;
  onToggleCompleted: (
    ids: string | readonly string[],
    completed: boolean,
  ) => void;
  /** Arrays convert eligible sources in one transaction and undo step. */
  onSetTask: (ids: string | readonly string[], isTask: boolean) => void;
  onSetKind: (
    ids: string | readonly string[],
    kind: NodeKind,
    text?: string,
  ) => void;
  // Set direct owner lock intent on the node's true source (ADR 0067).
  onSetLocked: (id: string, locked: boolean) => void;
  // Open the `/move` destination picker for this bullet.
  onRequestMove: (id: string, onApplied?: () => void) => void;
  // Open the `/mirror` destination picker for this bullet (ADR 0022): same
  // picker, but a pick creates a live mirror under the destination.
  onRequestMirror: (id: string, onApplied?: () => void) => void;
  // Replace a just-pasted standalone node link, only if it is still unchanged.
  onReplaceWithMirror: (
    id: string,
    sourceId: string,
    expectedText: string,
    activeKey: string,
  ) => void;
  onToggleCollapsed: (id: string, collapsed: boolean) => void;
  // `x` is the caret's viewport x at the moment of the keypress, so the
  // landing node can drop the caret at the same column. Omitted for horizontal
  // snaking: up lands at the previous row's end, down at the next row's start.
  onMoveFocus: (id: string, direction: "up" | "down", x?: number) => void;
  // Zoom the outline so this node becomes the temporary root.
  onZoom: (id: string) => void;
  // Drag-to-reorder, hung off the bullet dot. pointerdown arms a drag; click
  // zooms only when no drag happened. See ADR 0010.
  onBulletPointerDown: (id: string, e: PointerEvent) => void;
  onBulletClick: (id: string) => void;
  // Queue focus (and a caret offset within it) for a row that hasn't rendered
  // yet -- the seam bullet a multi-line markdown paste just created (ADR 0044).
  // The editor owns the pendingFocus refs; this is the one command that lets a
  // row hand a caret to a node it doesn't render.
  setPendingFocus: (key: string, offset: number) => void;
}
