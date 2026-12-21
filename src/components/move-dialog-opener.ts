/** What the destination picker DOES on pick: reparent the run (`move`) or create
 *  a live mirror of each under the destination (`mirror`, ADR 0022). The picker
 *  UI is shared; only the completion + candidate-exclusion root differ. */
export type MoveMode = "move" | "mirror";

/** Told how the picker closed: `true` after a pick, `false` when dismissed. */
export type MoveDialogClose = (picked: boolean, changed?: boolean) => void;

let opener:
  | ((
      nodeIds: string[],
      mode: MoveMode,
      onClose?: MoveDialogClose,
      focusSearch?: boolean,
    ) => void)
  | null = null;

export function setMoveDialogOpener(fn: typeof opener) {
  opener = fn;
}

/** Open the destination picker for one node (the `/move` // `/mirror` commands)
 *  or several (node multi-selection's Move / Mirror action -- ADR 0018). A single
 *  id is normalized to a one-element run; `mode` defaults to a plain move.
 *  `focusSearch: false` opens it without focusing the search box, so a phone
 *  whose keyboard is closed keeps it closed until the person taps the box. */
const isSingleNode = (ids: string | string[]): ids is string =>
  typeof ids === "string";

export function openMoveDialog(
  nodeIds: string | string[],
  mode: MoveMode = "move",
  onClose?: MoveDialogClose,
  focusSearch = true,
) {
  opener?.(
    isSingleNode(nodeIds) ? [nodeIds] : nodeIds,
    mode,
    onClose,
    focusSearch,
  );
}
