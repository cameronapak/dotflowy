import { isString } from "./predicates.js";
// Blood's occurrence keys, array offsets and wire IDs are different namespaces.
// Resolve a position against the physical preorder *before* mutation.
function preorder(nodes) {
  const lists = new Map();
  for (const node of nodes) {
    if (!lists.has(node.parentId)) lists.set(node.parentId, new Map());
    const list = lists.get(node.parentId);
    if (list.has(node.prevSiblingId)) return [];
    list.set(node.prevSiblingId, node);
  }
  const rows = [],
    seen = new Set();
  function walk(parent) {
    const list = lists.get(parent);
    for (let row = list?.get(null); row; row = list.get(row.id)) {
      if (seen.has(row.id)) return;
      seen.add(row.id);
      rows.push(row);
      walk(row.id);
    }
  }
  walk(null);
  return rows.length === nodes.length ? rows : [];
}

// Only new lab copies carry this journal. It is part of the sealed IndexedDB
// revision, not part of a .dfo, JSON export or a restored Recovery Center copy.
export function ordered(initial, read) {
  let journal = initial,
    undone,
    completing;
  // These checkpoints, like Blood's Undo stack, live only for this session.
  // A null between captures is one actual text Undo, not one keystroke.
  const captures = [],
    future = [];
  let previous = read();
  const pending = () => journal.steps.find((step) => step.kind !== "text");
  // These commands replay against the same confirmed prefix. A picker move
  // (no beforeId) or outdent still requires a text-only prefix and suffix.
  const canExtend = () =>
    !journal.invalid &&
    journal.steps.length < 128 &&
    journal.steps.every(
      (step) =>
        step.kind === "text" ||
        step.kind === "insert" ||
        step.kind === "mirror" ||
        step.kind === "complete" ||
        step.kind === "split" ||
        (step.kind === "move" &&
          (step.beforeId === null || isString(step.beforeId))),
    );
  const canComplete = (id) =>
    canExtend() &&
    previous.some(
      (row) =>
        row.id === id &&
        row.kind === null &&
        row.mirrorOf === null &&
        !row.locked,
    );
  // Return either appends a sibling after a cut plain source or, at the end of
  // an expanded plain parent, adds an empty first child and relinks the old
  // first child. Blood's wire marks lock coverage on every covered row, so
  // check the ancestor chain as well as the row itself.
  function splitBase(nodes, sourceId) {
    const rows = preorder(nodes),
      byId = new Map(rows.map((row) => [row.id, row]));
    const covered = (row) => {
      const seen = new Set();
      for (let at = row; at;) {
        if (seen.has(at.id)) return true;
        seen.add(at.id);
        if (at.locked) return true;
        at = at.parentId === null ? undefined : byId.get(at.parentId);
      }
      return false;
    };
    const source = rows.find((row) => row.id === sourceId);
    if (
      !source ||
      source.mirrorOf !== null ||
      source.completed ||
      (source.kind !== null && source.kind !== "paragraph") ||
      covered(source)
    )
      return null;
    const parent = source.parentId === null ? null : byId.get(source.parentId);
    if (
      source.parentId !== null &&
      (!parent || parent.mirrorOf !== null || covered(parent))
    )
      return null;
    return { rows, source, covered };
  }
  // A sibling split appends one ordinary bullet after its source and relinks
  // the source's old follower. A protected sibling blocks only this path.
  function splitSource(nodes, sourceId) {
    const base = splitBase(nodes, sourceId);
    if (!base) return null;
    const { rows, source, covered } = base;
    if (source.isTask || source.kind !== null) return null;
    const followers = rows.filter(
      (row) =>
        row.parentId === source.parentId && row.prevSiblingId === sourceId,
    );
    if (followers.length > 1) return null;
    const follower = followers[0] ?? null;
    if (follower && (follower.mirrorOf !== null || covered(follower)))
      return null;
    return { source, follower };
  }
  // A first-child split needs an expanded parent and a writable old
  // first child to relink. Its siblings are untouched.
  function firstChildSource(nodes, sourceId) {
    const base = splitBase(nodes, sourceId);
    if (!base) return null;
    const { rows, source, covered } = base;
    if (source.collapsed) return null;
    const children = rows.filter(
      (row) => row.parentId === sourceId && row.prevSiblingId === null,
    );
    if (children.length !== 1) return null;
    const child = children[0];
    if (child.mirrorOf !== null || covered(child)) return null;
    return { source, child };
  }
  // With no second argument either exact Return shape may proceed. Pass true
  // or false when replaying a known step so its shape is checked precisely.
  const canSplit = (id, firstChild) =>
    isString(id) &&
    canExtend() &&
    (firstChild === true
      ? firstChildSource(previous, id) !== null
      : firstChild === false
        ? splitSource(previous, id) !== null
        : splitSource(previous, id) !== null ||
          firstChildSource(previous, id) !== null);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // An outdent's destination is local history, never a picker argument.
  // `before` is private text history. Only beforeId designates a wire follower.
  // A split's optional firstChild marker belongs to the wire command.
  const project = ({ before: _before, from: _from, beforeId, ...command }) =>
    command.kind === "outdent"
      ? { kind: "outdent", id: command.id }
      : beforeId === undefined
        ? command
        : { ...command, before: beforeId };
  function verifyPosition(nodes, step) {
    const current = new Map(nodes.map((row) => [row.id, row]));
    const indent = step.beforeId === null;
    const anchor = previous.find(
      (row) => row.id === (indent ? step.to : step.beforeId),
    );
    const source = previous.find((row) => row.id === step.id);
    if (
      !canExtend() ||
      !anchor ||
      !source ||
      source.prevSiblingId !== anchor.id ||
      source.parentId !== anchor.parentId ||
      (indent
        ? previous.some((row) => row.parentId === anchor.id)
        : anchor.parentId !== step.to) ||
      nodes.length !== previous.length ||
      previous.some((row) => {
        if (indent) {
          const expected =
            row === source
              ? { ...row, parentId: anchor.id, prevSiblingId: null }
              : row.prevSiblingId === source.id
                ? { ...row, prevSiblingId: anchor.id }
                : row;
          return !same(expected, current.get(row.id));
        }
        const prevSiblingId =
          row === source
            ? anchor.prevSiblingId
            : row === anchor
              ? source.id
              : row.prevSiblingId === source.id
                ? anchor.id
                : row.prevSiblingId;
        return !same({ ...row, prevSiblingId }, current.get(row.id));
      })
    )
      throw Error("Unexpected outline position");
  }
  function verifyInsert(nodes, step) {
    const current = new Map(nodes.map((row) => [row.id, row])),
      child = current.get(step.id);
    const rows = preorder(previous),
      parent = rows.find((n) => n.id === step.parentId);
    const tail = rows.findLast((n) => n.parentId === step.parentId);
    // The fallback is a snapshot at this step, not the source's final text.
    const mirror = step.kind === "mirror",
      source = mirror && rows.find((n) => n.id === step.sourceId);
    if (mirror && (source?.mirrorOf !== null || source.locked))
      throw Error("Unexpected mirror source");
    if (
      !child ||
      nodes.length !== previous.length + 1 ||
      previous.some((row) => !same(row, current.get(row.id))) ||
      (!(mirror && step.parentId === null) &&
        (parent?.mirrorOf !== null || parent.locked)) ||
      child.prevSiblingId !== (tail?.id ?? null) ||
      child.id !== step.id ||
      child.parentId !== step.parentId ||
      child.text !== (mirror ? source.text : step.text) ||
      child.mirrorOf !== (mirror ? source.id : null) ||
      child.createdAt !== step.createdAt ||
      child.updatedAt !== step.createdAt ||
      child.bookmarkedAt !== null ||
      child.origin !== null ||
      child.kind !== null ||
      [child.locked, child.collapsed, child.completed, child.isTask].some(
        (flag) => flag !== false,
      ) ||
      previous.some((n) => n.id === step.id)
    )
      throw Error("Unexpected insertion");
  }
  // A sibling split appends the new row after the source's branch, relinks
  // the old follower to it and cuts the source's text. A first-child split
  // instead adds an empty first child, relinks the old first child to it and
  // leaves the source's text alone. The old rows keep their timestamps; only
  // the new row carries createdAt. A start split that inserts above the
  // source, a task or a marked row do not match and must not become a step.
  function verifySplit(nodes, step) {
    const { id, sourceId, leftText, text, createdAt, firstChild } = step;
    const current = new Map(nodes.map((row) => [row.id, row]));
    const childFirst = firstChild === true;
    const found = childFirst
      ? firstChildSource(previous, sourceId)
      : splitSource(previous, sourceId);
    const child = current.get(id);
    if (
      step.kind !== "split" ||
      (firstChild !== undefined && firstChild !== true) ||
      !found ||
      !isString(id) ||
      !isString(leftText) ||
      !isString(text) ||
      leftText.length > 16384 ||
      text.length > 16384 ||
      /[\ud800-\udfff]/u.test(leftText) ||
      /[\ud800-\udfff]/u.test(text) ||
      found.source.text !== leftText + text ||
      (childFirst && text !== "") ||
      !Number.isSafeInteger(createdAt) ||
      createdAt <= 0 ||
      previous.some((row) => row.id === id) ||
      nodes.length !== previous.length + 1 ||
      !child ||
      previous.some((row) => {
        const expected = childFirst
          ? row.id === found.child.id
            ? { ...row, prevSiblingId: id }
            : row
          : row.id === sourceId
            ? { ...row, text: leftText }
            : row.id === found.follower?.id
              ? { ...row, prevSiblingId: id }
              : row;
        return !same(expected, current.get(row.id));
      }) ||
      child.id !== id ||
      child.parentId !== (childFirst ? sourceId : found.source.parentId) ||
      child.prevSiblingId !== (childFirst ? null : sourceId) ||
      child.text !== text ||
      child.createdAt !== createdAt ||
      child.updatedAt !== createdAt ||
      child.mirrorOf !== null ||
      child.bookmarkedAt !== null ||
      child.origin !== null ||
      child.kind !== found.source.kind ||
      child.isTask !== (found.source.kind === null && found.source.isTask) ||
      [child.completed, child.collapsed, child.locked].some(
        (flag) => flag !== false,
      )
    )
      throw Error("Unexpected split");
    return child;
  }
  function verifyCompletion(nodes, step) {
    const current = new Map(nodes.map((row) => [row.id, row]));
    if (
      !canComplete(step.id) ||
      nodes.length !== previous.length ||
      previous.some((row) =>
        row.id === step.id
          ? step.completed !== !row.completed ||
            !same({ ...row, completed: step.completed }, current.get(row.id))
          : !same(row, current.get(row.id)),
      )
    )
      throw Error("Unexpected completion");
  }
  function checkpoint(nodes, step) {
    captures.push({ step, before: previous, prefix: journal });
    previous = nodes;
    undone = null;
    future.length = 0;
    journal = { ...journal, steps: [...journal.steps, step] };
  }
  function record(action, submitted) {
    if (journal.invalid) return;
    // Small lab books only. Observe each accepted edit (including editing via
    // a mirror and native Undo), not just the last coalesced IDB write.
    const nodes = read();
    if (action === 3) {
      verifyCompletion(nodes, completing);
      checkpoint(nodes, completing);
      return;
    }
    const current = new Map(nodes.map((node) => [node.id, node]));
    const toggled = previous.some(
      (row) =>
        current.has(row.id) && current.get(row.id).completed !== row.completed,
    );
    const swapped =
      captures.at(-1)?.step.kind === "move" &&
      previous.some(
        (row) => current.get(row.id)?.prevSiblingId !== row.prevSiblingId,
      );
    if (
      action === 9 &&
      (nodes.length < previous.length || toggled || swapped)
    ) {
      const capture = captures.pop();
      if (!capture || !same(nodes, capture.before))
        throw Error("Unexpected journal Undo");
      future.push(capture);
      // Only a verified Undo of a submitted placement proves why a mirror
      // vanished. Keep that evidence across further Undos and reloads.
      const late = [...(journal.lateMirrorUndo ?? [])];
      if (capture.step.kind === "mirror" && submitted?.(capture.step.id))
        late.push(capture.step.id);
      journal = late.length
        ? { ...capture.prefix, lateMirrorUndo: late }
        : capture.prefix;
      previous = nodes;
      return;
    }
    if (action === 10 && future.at(-1)) {
      const capture = future.pop();
      if (!same(previous, capture.before))
        throw Error("Unexpected journal Redo");
      if (capture.step.kind === "complete")
        verifyCompletion(nodes, capture.step);
      else if (capture.step.kind === "move")
        verifyPosition(nodes, capture.step);
      else if (capture.step.kind === "split") verifySplit(nodes, capture.step);
      else verifyInsert(nodes, capture.step);
      captures.push(capture);
      journal = { ...journal, steps: [...capture.prefix.steps, capture.step] };
      previous = nodes;
      return;
    }
    if (nodes.length !== previous.length || toggled)
      throw Error("Unexpected edit");
    if (action === 9 && future.length) future.push(null);
    if (action === 10) future.pop();
    if (action === 0) future.length = 0;
    const steps = journal.steps.slice();
    const move = pending();
    // History may cancel or reinstate an existing structural command, never
    // manufacture one. Blood clears Redo on the next edit.
    if (
      action === 9 &&
      move &&
      "from" in move &&
      current.get(move.id)?.parentId === move.from
    ) {
      if (steps.at(-1) !== move) throw Error("Unexpected move history");
      undone = steps.pop();
    } else if (
      action === 10 &&
      undone &&
      current.get(undone.id)?.parentId === undone.to
    ) {
      steps.push(undone);
      undone = null;
    } else if (action === 0) undone = null;
    for (const row of previous) {
      const next = current.get(row.id);
      if (row.text === next.text) continue;
      if (row.mirrorOf !== null || next.mirrorOf !== null)
        throw Error("Unexpected mirror fallback edit");
      // Coalesce consecutive typing on the same source, never across a move.
      const last = steps.at(-1);
      const before =
        last?.kind === "text" && last.id === row.id
          ? steps.pop().before
          : row.text;
      if (before !== next.text)
        steps.push({ kind: "text", id: row.id, text: next.text, before });
    }
    previous = nodes;
    journal = { ...journal, steps };
  }
  return {
    get journal() {
      return journal;
    },
    get pending() {
      return pending();
    },
    get canInsert() {
      return canExtend();
    },
    get canPosition() {
      return canExtend();
    },
    position(id, beforeId, to, apply) {
      if (!canExtend()) return false;
      const indent = beforeId === null;
      const source = previous.find((row) => row.id === id),
        anchor = previous.find((row) => row.id === (indent ? to : beforeId));
      if (
        !source ||
        !anchor ||
        source.parentId !== anchor.parentId ||
        (indent
          ? previous.some((row) => row.parentId === to)
          : anchor.parentId !== to) ||
        source.prevSiblingId !== anchor.id ||
        source.locked ||
        anchor.locked ||
        source.mirrorOf !== null ||
        anchor.mirrorOf !== null ||
        !apply()
      )
        return false;
      const step = { kind: "move", id, to, beforeId };
      try {
        const nodes = read();
        verifyPosition(nodes, step);
        checkpoint(nodes, step);
      } catch {
        journal = { ...journal, invalid: true };
      }
      return true;
    },
    get redoesStep() {
      return future.at(-1)?.step ?? null;
    },
    canComplete,
    canSplit,
    complete(id, apply) {
      if (!canComplete(id)) return false;
      completing = {
        kind: "complete",
        id,
        completed: !previous.find((row) => row.id === id).completed,
      };
      // bookEdit calls record(3) synchronously, before the IndexedDB write.
      try {
        return apply();
      } finally {
        completing = null;
      }
    },
    insert(step, physicalId) {
      try {
        if (!canExtend() || physicalId !== step.id)
          throw Error("Unexpected insertion");
        const nodes = read();
        verifyInsert(nodes, step);
        checkpoint(nodes, step);
      } catch {
        journal = { ...journal, invalid: true };
      }
    },
    // Call after Blood's Return/Split and before the save that records it.
    // `step` is the wire command; `physicalId` is the new row's wire ID.
    split(step, physicalId) {
      try {
        if (!canExtend() || step?.kind !== "split" || physicalId !== step.id)
          throw Error("Unexpected split");
        const nodes = read();
        verifySplit(nodes, step);
        checkpoint(nodes, step);
      } catch {
        journal = { ...journal, invalid: true };
      }
    },
    get commands() {
      if (!pending()) return undefined;
      return journal.steps.map(project);
    },
    // A retry can outlive Undo or coalesced typing. Trust only the identical
    // prefix, even if a later edit happens to have the same ID and final text.
    reviewBefore(base, commands) {
      const before = [];
      if (journal.invalid || journal.base !== base) return before;
      for (const [i, step] of journal.steps.entries()) {
        if (!same(project(step), commands[i])) break;
        before.push(step.before);
      }
      return before;
    },
    outdent(row, apply) {
      if (
        journal.invalid ||
        pending() ||
        journal.steps.length >= 128 ||
        !row.parent
      )
        return false;
      const rows = preorder(previous),
        source = rows[row.index],
        parent = rows[row.parent.index];
      const follower = rows[row.parent.end];
      if (
        !source ||
        !parent ||
        source.parentId !== parent.id ||
        follower?.parentId !== parent.parentId ||
        follower.prevSiblingId !== parent.id ||
        !apply()
      )
        return false;
      const step = {
        kind: "outdent",
        id: source.id,
        from: parent.id,
        to: parent.parentId,
      };
      journal = { ...journal, steps: [...journal.steps, step] };
      undone = null;
      future.length = 0;
      return true;
    },
    pick(row, parent, apply) {
      if (journal.invalid || pending() || journal.steps.length >= 128)
        return false;
      const rows = preorder(previous),
        source = rows[row.index],
        target = parent && rows[parent.index];
      if (
        source?.mirrorOf !== null ||
        source.locked ||
        (parent && (target?.mirrorOf !== null || target.locked))
      )
        return false;
      const to = target?.id ?? null;
      if (source.parentId === to || source.id === to || !apply()) return false;
      const step = { kind: "move", id: source.id, to, from: source.parentId };
      journal = { ...journal, steps: [...journal.steps, step] };
      undone = null;
      future.length = 0;
      return true;
    },
    record(action) {
      try {
        record(action, this.submittedMirror);
      } catch {
        journal = { ...journal, invalid: true };
      }
    },
  };
}
