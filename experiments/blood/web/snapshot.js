import { attach, openImage } from "./attachments.js";
import { icons } from "./creators.js";
import { glyphs } from "./glyphs.js";
import { pickHighlight } from "./highlight.js";
import { inlineAttachments } from "./inline.js";
import { recoveryCenter } from "./local.js";
import { focusSessions, installScribble, offerPlayer } from "./modes.js";
import {
  calendarDate,
  copyDraft,
  dateBadge,
  dateTarget,
  dayKey,
  draftRecovery,
  emptyDate,
  foldActions,
  iso,
  labCopy,
  linkPicker,
  longDate,
  markdownAction,
  markdownItem,
  markdownNotice,
  observeLocalDay,
  pageScope,
  sheetDismissal,
  today,
  trustedActivation,
  weekStrip,
} from "./navigation.js";
import { isString } from "./predicates.js";
import {
  disabledPlugins,
  locked,
  plugins,
  pluginSettings,
} from "./preferences.js";
import { pagePresentation } from "./presentation.js";
import { savedFilters } from "./saved.js";
import { installSpotlight } from "./spotlight.js";
import { outline, sheet, transfer } from "./transfer.js";

// Each editable run owns its exact slice of the source, including folded
// punctuation. Generated labels and controls contribute no UTF-16 offsets.
const ranges = new WeakMap();
const editorSelector = 'textarea,[contenteditable="plaintext-only"]';
const rowEditor = `:scope > .rowText > :is(${editorSelector})`;
const valueOf = (field) => field.value ?? field.textContent;
function rangeOf(field, blurring = false) {
  if (field instanceof HTMLTextAreaElement)
    return {
      a: field.selectionStart,
      b: field.selectionEnd,
      direction: field.selectionDirection,
    };
  const sel = getSelection();
  if (
    (blurring || document.activeElement === field) &&
    sel.rangeCount &&
    field.contains(sel.anchorNode) &&
    field.contains(sel.focusNode)
  ) {
    const r = sel.getRangeAt(0),
      pre = document.createRange();
    pre.selectNodeContents(field);
    pre.setEnd(r.startContainer, r.startOffset);
    const a = pre.toString().length,
      b = a + r.toString().length;
    const backward =
      !r.collapsed &&
      sel.anchorNode === r.endContainer &&
      sel.anchorOffset === r.endOffset;
    ranges.set(field, { a, b, direction: backward ? "backward" : "forward" });
  }
  // A modal takes the document selection with it. Retain the endpoints on
  // the physical field, not the source (which may have several mirrors).
  return ranges.get(field) ?? { a: 0, b: 0 };
}
function place(field, { a, b, direction }) {
  if (field instanceof HTMLTextAreaElement)
    return field.setSelectionRange(a, b, direction);
  function point(offset) {
    let index = 0;
    for (const run of field.childNodes) {
      const length = run.textContent.length;
      if (offset <= length) {
        if (run.nodeType === Node.TEXT_NODE) return [run, offset];
        if (run.contentEditable === "false" || !run.firstChild)
          return [field, index + Number(offset > 0)];
        return [run.firstChild, offset];
      }
      index++;
      offset -= length;
    }
    return [field, index];
  }
  const back = direction === "backward";
  getSelection().setBaseAndExtent(
    ...point(back ? b : a),
    ...point(back ? a : b),
  );
}

// Keys identify occurrences; index and end are positions in Blood's preorder.
// Share a mutable visible window with the host, not a second editable tree.
export function snapshotEditor(w, book, host) {
  const {
    add,
    button,
    storage,
    tree,
    status,
    rowText,
    bookEdit,
    byId,
    activate,
  } = host;
  const controls = !storage.readonly && !storage.ordered && !labCopy();
  const homeOutline =
    storage.key === "home" || storage.key.startsWith("home:copy:");
  const home = storage.key === "home" && controls;
  const touch = matchMedia("(pointer: coarse)");
  const expedition = storage.key === "expedition";
  const sample = expedition || storage.key.startsWith("expedition:copy:");
  const portableMarks =
    controls &&
    (!!storage.copy || expedition || homeOutline) &&
    !new URLSearchParams(location.search).has("sync");
  const rows = [],
    visible = [],
    visits = [];
  let count = 0,
    capacity = 0,
    indexPtr = 0,
    root,
    branches;
  let emptyDay = 0,
    calendarView,
    session;
  // Six words per row, also reused for picker hits. Grow before committing
  // a creation; replay can never exceed the previous high-water mark.
  function reserve(size) {
    if (size <= capacity) return true;
    const next = Math.max(size, Math.min(200000, capacity * 2), 32);
    const buffer = w.blood_alloc(next * 24, 16);
    if (!buffer) return false;
    if (indexPtr) w.blood_free(indexPtr, capacity * 24);
    indexPtr = buffer;
    capacity = next;
    return true;
  }
  function indexRows(created, inserted) {
    const previous = count;
    branches = undefined;
    count = w.blood_ios_index(book, 0, 0);
    if (!reserve(count))
      throw Error("Not enough memory to open this snapshot.");
    w.blood_ios_index(book, indexPtr, count * 6);
    const data = new Uint32Array(w.memory.buffer, indexPtr, count * 6);
    const ancestors = [];
    for (let index = 0; index < count; index++) {
      const id = data[index * 4],
        depth = data[index * 4 + 1];
      const old = byId.get(id);
      const row = {
        id,
        depth,
        index,
        folded: !!data[index * 4 + 2],
        end: data[index * 4 + 3],
        done: !!data[count * 4 + index],
        ordinal: data[count * 5 + index],
        height: old?.height ?? (touch.matches ? 44 : 36),
      };
      if (old?.uuid) row.uuid = old.uuid;
      else if (!old && created)
        row.uuid = created instanceof Map ? created.get(id) : created;
      if (!old && inserted) inserted.push(row);
      row.revealed = row.folded && old?.folded && old.revealed;
      if (old?.previewOpen) row.previewOpen = true;
      if (old?.previewLimit) row.previewLimit = old.previewLimit;
      row.parent = ancestors[depth - 1];
      ancestors[depth] = row;
      // Don't retain mounted controls: their labels, locks, places and
      // callbacks were built against the previous physical positions.
      rows[index] = row;
      byId.set(id, row);
    }
    rows.length = count;
    let removed;
    if (count < previous) {
      // A whole branch can disappear, including unmounted descendants. Keep
      // only UUIDs for replay; activate still needs the previous active entry.
      removed = new Map();
      for (const row of byId.values())
        if (rows[row.index] !== row) removed.set(row.id, row.uuid);
      calendarView?.forget(removed);
      // Undoing the first entry removes the physical date, not the page
      // being browsed. Preserve its Back frame and render the placeholder.
      if (removed.has(root?.id) && calendarView?.selected) {
        emptyDay = calendarView.selected;
        root = undefined;
      }
      while (removed.has(root?.id)) root = byId.get(visits.pop()?.root);
      for (let i = visits.length - 1; i >= 0; i--) {
        const frame = visits[i];
        if (removed.has(frame.root)) visits.splice(i, 1);
        else if (removed.has(frame.from)) frame.from = frame.root;
        if (removed.has(frame.links?.id)) frame.links.id = 0;
        if (removed.has(frame.links?.mirror)) frame.links = null;
      }
    }
    root = byId.get(root?.id);
    return removed;
  }
  indexRows();
  // Page-lifetime scratch for one mounted row, metadata, flags/format
  // output and two link fields (each at most 2048 UTF-16 units).
  const ptr = w.blood_alloc(32768 + 20 + 32768 + 8192, 16),
    flagsPtr = ptr + 32768 + 20;
  if (!ptr) throw Error("Not enough memory to open this snapshot.");
  const decode = new TextDecoder("utf-16le", { ignoreBOM: true });
  function read({ id, index }) {
    if (w.blood_ios_row(book, index, false, ptr, 16384, ptr + 32768, 5) !== id)
      throw Error("Could not read snapshot row.");
    const [length, , folded, done] = new Uint32Array(
      w.memory.buffer,
      ptr + 32768,
      5,
    );
    return {
      text: decode.decode(new Uint16Array(w.memory.buffer, ptr, length)),
      folded: !!folded,
      done: !!done,
    };
  }

  const $ = (s) => document.querySelector(s);
  document.body.classList.add("navigator", "snapshot");
  document.body.classList.toggle("savedHome", home);
  const homeTitle =
    storage.key === "home"
      ? "Home"
      : expedition
        ? "Expedition"
        : "Synthetic snapshot";
  document.title =
    (storage.copy ? "Local snapshot" : homeTitle) + " · Dotflowy Blood";
  // Unlike the single-note pilot, only explicit Embed rows can offer a player.
  // Restore Scribble before any local pixels can be painted.
  const modes = $("#modes");
  installScribble();
  const completedKey = "dotflowy:show-completed",
    legacyKey = "dotflowy-oss:show-completed";
  function readCompleted() {
    let stored = null;
    try {
      stored = localStorage.getItem(completedKey);
      if (
        stored === null &&
        (stored = localStorage.getItem(legacyKey)) !== null
      ) {
        localStorage.setItem(completedKey, stored);
        localStorage.removeItem(legacyKey);
      }
    } catch {
      /* A blocked store still allows an in-page preference. */
    }
    return stored === null || stored === "true";
  }
  const filterCompletion = controls || !!storage.ordered;
  let showing = !filterCompletion || readCompleted(),
    returning = 0;
  const completedToggle =
    filterCompletion &&
    button(modes, "Show completed", () => setCompleted(!showing));
  if (completedToggle) {
    modes.prepend(completedToggle);
    completedToggle.ariaPressed = String(showing);
    // Hugeicons Free CheckmarkCircle01, as in Dotflowy's Display menu.
    completedToggle.insertAdjacentHTML(
      "afterbegin",
      '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12Z M8 12.75C8 12.75 9.6 13.6625 10.4 15C10.4 15 12.8 9.75 16 8"/></svg>',
    );
    let pending = false;
    function restore() {
      if (!pending || composing || $("dialog[open]")) return;
      pending = false;
      setCompleted(readCompleted(), false);
    }
    addEventListener("storage", (e) => {
      if (e.key === completedKey || e.key === legacyKey || e.key === null) {
        pending = true;
        restore();
      }
    });
    // Don't detach a composing field or invalidate a modal's target mid-action.
    document.addEventListener("close", restore, true);
    document.addEventListener("compositionend", restore);
  }
  host.previews = inlineAttachments(host);
  const header = $("main>header");
  header.replaceChildren();
  const mode = add(
    header,
    "strong",
    storage.readonly
      ? "Local · Read-only"
      : controls
        ? "Local copy"
        : "Local · Text only",
  );
  const trail = add(header, "div");
  trail.id = "trail";
  trail.hidden = true;
  const back = button(trail, "Back", () => goBack());
  const homeButton = button(trail, "Home", () => goBack(true));
  $("h1").textContent = homeTitle;
  if (home) mode.hidden = $("h1").hidden = true;
  $("details").remove();
  const hint = add(
    $("main"),
    "p",
    storage.readonly
      ? "Earlier local copy. Restore a copy in Recovery Center to edit."
      : controls
        ? "Tap a bullet to zoom in. Mirrors share text and completion."
        : "Editing a mirror changes its source and all other mirrors. Locked rows are read-only.",
  );
  tree.before(hint);
  // Keep each row's actions next in Tab order, but draw them below the
  // scroller. Expanding virtual rows would move the next tap target on blur.
  const main = $("main");
  let activePreview, lastEditor;
  tree.addEventListener("focusin", ({ target }) => {
    // Only mounted controls can activate a key. In particular a delayed
    // focus from an abandoned editor must not select its replacement.
    const line = target.closest(".line");
    if (!line || byId.get(+line.dataset.id)?.line !== line) return;
    if (target.isContentEditable) lastEditor = target;
    // A lab preview has focusable links, not inline editors. More must
    // never turn focus on a projected child into removal of its owner.
    activePreview = target.closest(
      storage.ordered ? ".mirrorPreview" : ".inlineChildren>div",
    );
    const guard = tree.querySelector(".mirrorGuard");
    if (guard && guard.parentNode !== activePreview) guard.remove();
    if (line.ariaCurrent !== "true") activate(+line.dataset.id);
    // Opening the mirror footer during a tap can move Load out from under
    // the finger before WebKit dispatches the trusted click.
    const info =
      !activePreview &&
      !target.closest(".embedBody") &&
      line.querySelector(".rowInfo");
    if (!info) {
      delete main.dataset.rowInfo;
      return;
    }
    main.dataset.rowInfo = info.querySelector("button+button")
      ? "pair"
      : "single";
    if (
      !info.contains(target) &&
      target.getBoundingClientRect().bottom >
        main.getBoundingClientRect().bottom
    )
      target.scrollIntoView({ block: "nearest" });
  });
  tree.addEventListener("focusout", (e) => {
    if (!tree.contains(e.relatedTarget)) delete main.dataset.rowInfo;
  });
  new ResizeObserver(() => {
    tree.style.setProperty(
      "--actions-top",
      main.getBoundingClientRect().bottom + "px",
    );
    const field = document.activeElement;
    if (
      localState?.dataset.failure &&
      tree.contains(field) &&
      field.isContentEditable &&
      !composing
    )
      revealCaret(field, getSelection());
  }).observe(main);
  const actions = add(header, "div");
  actions.id = "actions";
  const undo = button(actions, "Undo", () => replay(9)),
    redo = button(actions, "Redo", () => replay(10));
  let placeHistory = () => actions.prepend(undo, redo);
  // Hugeicons Undo02 and its reflection keep both actions one tap away on phones.
  if (controls)
    for (const action of [undo, redo]) {
      action.title = action.ariaLabel;
      action.className = "snapshotHistory";
      action.innerHTML =
        '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 21C16.97 21 21 16.97 21 12S16.97 3 12 3C8.67 3 5.76 4.81 4.2 7.5M3 3V4.28C3 6.47 3 7.57 3.71 8.17C4.41 8.76 5.5 8.58 7.66 8.22L9 8"/></svg>';
      if (action === redo) action.firstChild.style.transform = "scaleX(-1)";
      add(action, "span", action.title);
    }
  let composing = false;
  const more = add(document.body, "dialog");
  more.id = "more";
  more.className = "sheet mode";
  more.ariaLabel = "More";
  more.setAttribute("closedby", "any");
  // A pointer or touch opening focuses the menu itself, not its first command.
  more.tabIndex = -1;
  const activeRow = () =>
    byId.get(
      Number(tree.querySelector(".line[aria-current=true]")?.dataset.id),
    );
  const movable = (row, picker = false) =>
    row &&
    byId.get(row.id) === row &&
    (controls ||
      (picker &&
        storage.canMove?.() &&
        w.blood_ios_linked_appendable(book, row.id))) &&
    (controls && picker
      ? !!w.blood_ios_can_detach(book, row.id)
      : (w.blood_ios_row_policy(book, row.id) & 7) === 1);
  const commands = new WeakMap();
  const bulletActions = controls && add(more, "section");
  const labActions = storage.ordered && add(more, "section");
  const positionLocal = () => localOutline() && (homeOutline || sample);
  const hasMedia = !!(
    w.blood_ios_display &&
    w.blood_ios_embed &&
    positionLocal()
  );
  // Blood resolves the physical neighbor. The view may have hidden it.
  function adjacent(row, down) {
    if (
      !row ||
      row === root ||
      tree.hidden ||
      storage.stale ||
      composing ||
      calendarView?.blocked() ||
      !(storage.ordered ? storage.canPosition?.() : positionLocal()) ||
      !w.blood_ios_swap_neighbor ||
      visible[row.slot] !== row ||
      byId.get(row.id) !== row
    )
      return;
    const other = byId.get(w.blood_ios_swap_neighbor(book, row.id, down));
    if (other && visible[other.slot] === other) return other;
  }
  function positionKeys(item, down) {
    const key = down ? "ArrowDown" : "ArrowUp";
    item.ariaKeyShortcuts = `Control+Shift+${key} Meta+Shift+${key}`;
    const modifier = navigator.platform.startsWith("Mac")
      ? "⇧⌘"
      : "Ctrl+Shift+";
    add(item, "kbd", modifier + (down ? "↓" : "↑")).ariaHidden = "true";
  }
  function siblingEdges(row) {
    if (
      row === root ||
      outlineSearch ||
      tree.hasAttribute("data-filtered") ||
      showing !== readCompleted() ||
      !w.blood_ios_group_edges ||
      !w.blood_ios_move_edge
    )
      return 0;
    new Uint32Array(w.memory.buffer, ptr, 1)[0] = row.id;
    return w.blood_ios_group_edges(book, ptr, 1, Number(!showing));
  }
  // More, Find and the editor all commit the exact pair offered. In particular
  // Down lifts the next branch; history must still focus the chosen editor.
  async function reposition(
    row,
    down,
    other,
    { current, editor, dialog = null, notice = status, expire, edge },
  ) {
    const revision = storage.edits,
      view = root,
      route = location.href;
    const field = row.line?.querySelector(rowEditor);
    if (
      !row.line?.isConnected ||
      (editor && editor.field !== field) ||
      activeRow() !== row ||
      !current()
    )
      return;
    const selection =
      editor?.range ?? (field ? rangeOf(field) : { edit: false });
    const changed =
      "The saved outline changed. Reload before moving this bullet.";
    let problem;
    try {
      await storage.checkRevision(revision, changed);
    } catch (error) {
      problem = error?.message || "Check the saved copy first.";
    }
    if (
      !current(problem) ||
      composing ||
      $("dialog[open]") !== dialog ||
      activeRow() !== row ||
      view !== root ||
      Number(tree.dataset.root) !== currentPage() ||
      route !== location.href ||
      revision !== storage.edits ||
      row.line?.querySelector(rowEditor) !== field ||
      (field && valueOf(field) !== field.parentNode.dataset.value)
    )
      return;
    if (
      problem ||
      (edge ? !(siblingEdges(row) & edge) : adjacent(row, down) !== other)
    ) {
      notice.textContent = problem
        ? "Nothing moved. " + problem
        : "This bullet can’t move here.";
      // A newer head isn't a failed save. Never replace Retry or Back up.
      const local = $("#localState");
      if (problem === changed && local.dataset.state === "saved") {
        local.dataset.state = "outdated";
        local.textContent = "This tab is out of date.";
      }
      expire?.(problem === changed);
      return;
    }
    if (edge) {
      // The single selected root is still in scratch from siblingEdges.
      const key = w.blood_ios_move_edge(
        book,
        ptr,
        1,
        edge,
        Number(!showing),
        selection.a,
      );
      if (!key) {
        notice.textContent = "Could not move this bullet.";
        return;
      }
      storage.save();
      remember({ batch: 1, first: key, key, selection });
      indexRows();
      finishStructure(key, selection);
      return;
    }
    const source = down ? other : row,
      anchor = down ? row : other;
    const apply = () =>
      w.blood_ios_move(book, source.id, source.id, anchor.id, 1) === source.id;
    const ok = storage.ordered
      ? storage.ordered.position(
          physical(source.id),
          physical(anchor.id),
          row.parent ? physical(row.parent.id) : null,
          apply,
        )
      : apply();
    if (!ok) {
      notice.textContent = "Could not move this bullet.";
      return;
    }
    dialog?.close();
    storage.save();
    remember({ id: row.id, source: source.id, selection });
    indexRows();
    finishStructure(row.id, selection);
  }
  function positionActions(section, row, up, down) {
    const revision = storage.edits,
      view = root;
    for (const [other, lower, label] of [
      [up, false, "Move up"],
      [down, true, "Move down"],
    ]) {
      if (!other) continue;
      const item = button(section, label, () =>
        reposition(row, lower, other, {
          current: () =>
            item.isConnected && view === root && revision === storage.edits,
        }),
      );
      positionKeys(item, lower);
    }
  }
  function moveAction(section, row) {
    const move = button(
      section,
      w.blood_ios_mirror_source(book, row.id)
        ? "Move this mirror…"
        : "Move bullet…",
      () => chooseMove(row),
    );
    move.ariaHasPopup = "dialog";
    move.ariaKeyShortcuts = "Control+Shift+m Meta+Shift+m";
  }
  const todayActions = [
    [27, false, "Send to Today"],
    [28, true, "Mirror to Today"],
  ];
  const todayEnabled = () => daily && calendarView && w.blood_ios_today_actions;
  function placements(row) {
    if (
      !todayEnabled() ||
      !localOutline() ||
      storage.stale ||
      composing ||
      outlineSearch ||
      !row ||
      byId.get(row.id) !== row ||
      row !== activeRow() ||
      visible[row.slot] !== row ||
      !row.line?.isConnected ||
      row.line.contains(activePreview) ||
      document.documentElement.classList.contains("scribble")
    )
      return [];
    const mask = w.blood_ios_today_actions(book, row.id, today());
    return todayActions.filter(
      ([id, mirror]) => (mirror || row !== root) && mask & (1 << id),
    );
  }
  async function placeToday(row, mirror, event, dialog, current) {
    if (
      !(dialog ? trustedActivation(event) : slashActivation(event)) ||
      !lockReady() ||
      !current()
    )
      return;
    const revision = storage.edits,
      view = root,
      route = location.href,
      line = row.line;
    const prior = ranges.get(line.querySelector(rowEditor));
    let problem;
    try {
      await storage.checkRevision(revision);
    } catch (error) {
      problem = error.message;
    }
    // A closed menu or changed search cancels the request. Never substitute
    // the next active editor for the physical occurrence that was offered.
    if ($("dialog[open]") !== dialog || !current()) return;
    dialog?.close();
    if (problem)
      return notify(
        (mirror ? "Nothing mirrored. " : "Nothing moved. ") + problem,
      );
    if (
      revision !== storage.edits ||
      view !== root ||
      currentPage() !== Number(tree.dataset.root) ||
      route !== location.href ||
      row.line !== line ||
      !placements(row).some(([, live]) => live === mirror) ||
      !lockReady()
    )
      return notify("The outline changed. Try again.");
    const day = today(),
      batch = prepareCapture(day);
    if (batch.error) return notify(batch.error);
    const { label, batchPtr, bytes, stamp } = batch;
    const key = w.blood_ios_to_today(
      book,
      row.id,
      day,
      Number(mirror),
      flagsPtr,
      label.length,
      batchPtr,
      bytes,
      stamp,
    );
    if (!key)
      return notify(
        mirror ? "Can’t mirror that into Today." : "Can’t move that to Today.",
      );
    storage.save();
    // Blood ensures the date before the placement's undo point. Only the
    // mirror is a new occurrence in that step; Send preserves its identity.
    const uuid = indexInserted();
    notify("");
    if (mirror) {
      remember({
        size: 1,
        uuid: uuid.get(key),
        mirrorFrom: row.id,
        prior,
        today: day,
      });
      afterMirror(key, row, prior, day);
    } else {
      remember({
        id: key,
        source: w.blood_ios_mirror_source(book, key) || key,
        move: true,
        parent: row.parent?.id,
        today: day,
      });
      project();
      refresh();
      afterMove(byId.get(key), row.parent?.id, false, day);
    }
  }
  const batchLimit = 200;
  function canSelect(row) {
    return (
      markdown &&
      w.blood_ios_selected_roots &&
      w.blood_ios_selected_markdown &&
      lockReady() &&
      !outlineSearch &&
      !tree.hasAttribute("data-filtered") &&
      row === activeRow() &&
      visible[row.slot] === row &&
      row.line?.isConnected &&
      !row.line.contains(activePreview) &&
      !document.documentElement.classList.contains("scribble")
    );
  }
  function dailyAvailable() {
    if (!todayEnabled()) return false;
    // The in-memory plugin state can outlive a change in another tab.
    try {
      return localStorage.getItem("dotflowy:pilot:plugin:daily") !== "off";
    } catch {
      return false;
    }
  }
  const batchToday = () =>
    !!(
      w.blood_ios_today_batch_actions &&
      w.blood_ios_today_batch &&
      dailyAvailable()
    );
  function selectionSnapshot(row, revision) {
    const view = root,
      route = location.href,
      line = row.line;
    return () =>
      view === root &&
      revision === storage.edits &&
      location.href === route &&
      currentPage() === Number(tree.dataset.root) &&
      row.line === line &&
      activeRow() === row;
  }
  function selectionKey(event) {
    if (!w.blood_ios_select_range || !event.isTrusted || event.defaultPrevented)
      return;
    if (
      event.ctrlKey !== event.metaKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "a"
    )
      return 3;
    if (event.shiftKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "ArrowUp") return 1;
      if (event.key === "ArrowDown") return 2;
    }
  }
  // The editing host includes touch padding above and below its text.
  function edgeColumn(field, up) {
    // null enters at the neighbor's edge; undefined keeps native line motion.
    if (!field.textContent) return null;
    const caret = getSelection().getRangeAt(0);
    const box = field.getBoundingClientRect(),
      style = getComputedStyle(field);
    const top = box.top + parseFloat(style.paddingTop),
      bottom = box.bottom - parseFloat(style.paddingBottom);
    let rect = caret.getBoundingClientRect();
    if (!rect.height) rect = caret.getClientRects()[0];
    if (rect?.height) {
      if ((up ? rect.top - top : bottom - rect.bottom) < rect.height / 2)
        return rect.left;
    } else return null;
  }
  function walkRows(event, row, field) {
    const sel = getSelection();
    if (visible[row.slot] !== row || field !== document.activeElement) return;
    const back = event.key === "ArrowLeft" || event.key === "ArrowUp";
    const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
    let x;
    if (field.isContentEditable) {
      if (!sel.isCollapsed || !field.contains(sel.focusNode)) return;
      if (vertical) {
        x = edgeColumn(field, back);
        if (x === undefined) return;
      } else if (rangeOf(field).a !== (back ? 0 : field.textContent.length))
        return;
    }
    event.preventDefault();
    // An expanded mirror has several physical editors under one visible key.
    const editors = [...row.line.querySelectorAll('[role="textbox"]')];
    const step = back ? -1 : 1;
    let next = editors[editors.indexOf(field) + step];
    if (!next) {
      const neighbor = visible[row.slot + step];
      if (!neighbor) return;
      activate(neighbor.id);
      next = [...neighbor.line.querySelectorAll('[role="textbox"]')].at(
        back ? -1 : 0,
      );
    }
    if (!next) return;
    next.focus({ preventScroll: true });
    if (!next.isContentEditable)
      return next.scrollIntoView({ block: "nearest" });
    const offset = back ? next.textContent.length : 0;
    place(next, { a: offset, b: offset });
    revealCaret(next, sel);
    if (x == null) return;
    const box = next.getBoundingClientRect(),
      style = getComputedStyle(next);
    const half = parseFloat(style.lineHeight) / 2;
    const y = back
      ? box.bottom - parseFloat(style.paddingBottom) - half
      : box.top + parseFloat(style.paddingTop) + half;
    const column = Math.max(box.left + 1, Math.min(x, box.right - 1));
    const hit = document.caretPositionFromPoint?.(column, y);
    const range = hit ? null : document.caretRangeFromPoint?.(column, y);
    const node = hit?.offsetNode ?? range?.startContainer;
    if (
      node &&
      next.contains(node) &&
      !node.parentElement?.closest('[contenteditable="false"]')
    )
      sel.collapse(node, hit?.offset ?? range.startOffset);
  }
  function enterSelection(event, row, field) {
    const action = selectionKey(event);
    if (
      !action ||
      row === root ||
      menu ||
      field !== document.activeElement ||
      $("dialog[open]") ||
      !canSelect(row)
    )
      return;
    const sel = getSelection();
    if (
      !sel.rangeCount ||
      !field.contains(sel.anchorNode) ||
      !field.contains(sel.focusNode)
    )
      return;
    const range = rangeOf(field);
    if (action === 3) {
      // Keep native Select All for text. Supply the same first rung for the
      // other platform's modifier. Empty bullets skip directly to rung two.
      if (range.a !== 0 || range.b !== field.textContent.length) {
        if (
          event.metaKey !== /^(Mac|iPhone|iPad|iPod)/.test(navigator.platform)
        ) {
          event.preventDefault();
          sel.selectAllChildren(field);
        }
        return;
      }
    } else if (
      !sel.isCollapsed ||
      edgeColumn(field, action === 1) === undefined
    )
      return;
    const current = selectionSnapshot(row, storage.edits);
    event.preventDefault();
    event.stopPropagation();
    field.blur();
    sel.removeAllRanges();
    if (current() && canSelect(row)) selectBullets(row, current, true);
  }
  const markerNames = ["Bullet", "To-do", "Paragraph", "Numbered list"];
  function changeCounts(word) {
    return {
      word,
      action: word & 255,
      changed: (word >>> 8) & 255,
      skipped: (word >>> 16) & 255,
      details: word >>> 24,
    };
  }
  function trashPage() {
    // The preference can change in another tab while the selection modal
    // defers repainting. Never price a removal against a filtered view.
    return (
      showing &&
      readCompleted() &&
      !emptyDay &&
      !outlineSearch &&
      !tree.hasAttribute("data-filtered") &&
      localOutline() &&
      !document.documentElement.classList.contains("scribble")
    );
  }
  function selectBullets(anchor, current, keyboard = false) {
    const day = today(),
      offerToday = batchToday();
    // The visible preorder contains physical occurrences, not inline mirror
    // previews. Keep the rows themselves: a recycled key isn't the same pick.
    let revision = storage.edits,
      choices = visible.slice(),
      selected = new Set([anchor]);
    const dialog = add(document.body, "dialog");
    dialog.id = "selectBullets";
    dialog.className = "sheet";
    dialog.ariaLabel = "Select bullets";
    const head = add(dialog, "header"),
      info = add(head, "div");
    const summary = add(info, "strong");
    summary.role = "status";
    summary.ariaAtomic = "true";
    const total = add(info, "small");
    total.ariaLive = "polite";
    const feedback = add(info, "span");
    feedback.ariaLive = "polite";
    const all =
      w.blood_ios_select_range &&
      button(head, "Select all on page", (event) => {
        if (trustedActivation(event)) selectRange(3);
      });
    if (all) {
      all.className = "selectionAll";
      all.ariaKeyShortcuts = "Control+A Meta+A";
      all.ariaDescription =
        "Select visible top-level bullets on this page, not the page title.";
      all.title = `Select all on page (${navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl+"}A)`;
      dialog.ariaKeyShortcuts = "Shift+ArrowUp Shift+ArrowDown";
    }
    // Each change of selection ends this run. Never consume an unrelated
    // edit from the document's history while the selection is still open.
    let run = {};
    const historyButtons = [undo, redo].map((original, i) => {
      const label = (i ? "Redo" : "Undo") + " selection move";
      const item = button(
        head,
        "",
        (event) => commit(event, { history: 9 + i }),
        label,
      );
      item.className = "selectionHistory";
      item.title = label;
      item.hidden = true;
      item.append(original.querySelector("svg").cloneNode(true));
      return item;
    });
    dialog.addEventListener("keydown", (event) => {
      if (
        !event.isTrusted ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.defaultPrevented ||
        event.target.isContentEditable ||
        event.target.closest("input,textarea,select")
      )
        return;
      const key = selectionKey(event);
      if (key) {
        event.preventDefault();
        selectRange(key);
        return;
      }
      if (event.metaKey === event.ctrlKey) return;
      // Tab and Shift+Tab still traverse the controls of this modal.
      const stepping =
        steps.length &&
        event.shiftKey &&
        (event.key === "ArrowUp" || event.key === "ArrowDown");
      if (
        stepping ||
        (nesting.length &&
          !event.shiftKey &&
          (event.key === "[" || event.key === "]"))
      ) {
        event.preventDefault();
        if (pending || event.repeat) return;
        const action = event.key === "]" || event.key === "ArrowUp" ? 1 : 2;
        if (arrangements.hidden)
          setArrange(true, footer.contains(event.target));
        const item = (stepping ? steps : nesting)[action - 1];
        delete alert.dataset.guidance;
        if (item.disabled)
          alert.textContent = `${item.ariaLabel}: ${item.ariaDescription}`;
        else commit(event, stepping ? { move: action } : { nest: action });
        return;
      }
      if (event.key.toLowerCase() !== "z") return;
      event.preventDefault();
      const control = historyButtons[Number(event.shiftKey)];
      if (control.hidden || control.disabled)
        alert.textContent = "Choose Done to use the outline’s Undo and Redo.";
      else if (!event.repeat)
        commit(event, { history: event.shiftKey ? 10 : 9 });
    });
    const arrange = button(head, "Arrange", (event) => {
      if (!pending && trustedActivation(event))
        setArrange(arrangements.hidden, true);
    });
    arrange.ariaExpanded = "false";
    arrange.setAttribute("aria-controls", "selectionArrange");
    const arrangeHint =
      "Move up or down, indent, outdent or move to the top or bottom";
    arrange.ariaDescription = arrangeHint;
    button(head, "Done", () => dialog.close());
    sheetDismissal(dialog, () => dialog.close());
    const compact = matchMedia(
      "(max-height:360px), (max-width:439px) and (max-height:620px)",
    );
    // Another tab can turn on privacy mode while this sheet owns focus.
    function preferenceChanged() {
      if (dialog.open && (!canSelect(anchor) || offerToday !== batchToday()))
        dialog.close();
    }
    addEventListener("storage", preferenceChanged);
    dialog.onclose = () => {
      removeEventListener("storage", preferenceChanged);
      compact.removeEventListener("change", layoutActions);
      resized.disconnect();
      dialog.remove();
      if (dialog.returnValue === "caret" || !current() || $("dialog[open]"))
        return;
      if (reordered) show(anchor.id, { edit: false });
      else
        (anchor === root ? open : anchor.line.querySelector(".bullet")).focus({
          preventScroll: true,
        });
    };
    const instructions =
      "Copy and Move include hidden children. Copy includes spoilers. Complete and Turn into affect checked bullets and mirrors only.";
    const help = add(dialog, "p", instructions);
    help.id = "selectBulletsHelp";
    dialog.setAttribute("aria-describedby", help.id);
    const list = add(dialog, "section");
    list.role = "group";
    list.ariaLabel = "Bullets";
    // Taps don't always focus buttons on WebKit. Keep the last choice in
    // view when the sheet changes height or the titles wrap differently.
    let cursor,
      reordered = false,
      blockEnd;
    function revealChoice() {
      if (!cursor) return;
      cursor.scrollIntoView({ block: "center" });
      if (!blockEnd && cursor.ariaChecked !== "true") return;
      const picks = blockEnd
        ? [cursor, blockEnd]
        : list.querySelectorAll("[aria-checked=true]");
      const first = picks[0].getBoundingClientRect(),
        last = picks[picks.length - 1].getBoundingClientRect();
      const box = list.getBoundingClientRect();
      // Show all picks when they fit. Otherwise keep the last choice or,
      // after an arrangement, the start of the moved block in view.
      if (!blockEnd && last.bottom - first.top > box.height) return;
      list.scrollTop +=
        first.top -
        box.top -
        Math.max(0, (box.height - (last.bottom - first.top)) / 2);
    }
    const resized = new ResizeObserver(revealChoice);
    resized.observe(list);
    const alert = add(dialog, "output");
    alert.role = "alert";
    // One dedicated row of structural actions replaces the usual footer.
    // Keep history and Done available without opening another modal.
    const arrangements = add(dialog, "div");
    arrangements.id = "selectionArrange";
    arrangements.hidden = true;
    arrangements.tabIndex = -1;
    arrangements.role = "group";
    arrangements.ariaLabel = "Arrange bullets";
    const steps =
      w.blood_ios_group_steps && w.blood_ios_step_group
        ? ["Up", "Down"].map((label, i) => {
            const item = button(
              arrangements,
              label,
              (event) => commit(event, { move: i + 1 }),
              "Move " + label.toLowerCase(),
            );
            item.ariaKeyShortcuts = `Control+Shift+Arrow${label} Meta+Shift+Arrow${label}`;
            item.title = `${item.ariaLabel} (${navigator.platform.startsWith("Mac") ? "⌘⇧" : "Ctrl+Shift+"}${i ? "↓" : "↑"})`;
            return item;
          })
        : [];
    const nesting =
      w.blood_ios_group_nesting && w.blood_ios_nest_group
        ? ["Indent", "Outdent"].map((label, i) => {
            const item = button(arrangements, label, (event) =>
              commit(event, { nest: i + 1 }),
            );
            const key = i ? "[" : "]";
            item.ariaKeyShortcuts = `Control+${key} Meta+${key}`;
            item.title = `${label} (${navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl+"}${key})`;
            return item;
          })
        : [];
    const edges =
      w.blood_ios_group_edges && w.blood_ios_move_edge
        ? ["top", "bottom"].map((edge, i) =>
            button(
              arrangements,
              edge,
              (event) => commit(event, { edge: i + 1 }),
              "Move to " + edge,
            ),
          )
        : [];
    arrange.hidden = !edges.length && !nesting.length && !steps.length;
    const footer = add(dialog, "footer");
    const copy = button(footer, "Copy as Markdown", copySelection);
    copy.setAttribute("aria-describedby", help.id);
    const complete =
      w.blood_ios_group_completion &&
      w.blood_ios_complete_group &&
      button(footer, "Complete", (event) => commit(event));
    const turn =
      w.blood_ios_group_format &&
      w.blood_ios_format_group &&
      button(footer, "Turn into", chooseFormat);
    if (turn) {
      footer.dataset.format = "";
      turn.ariaHasPopup = "dialog";
      turn.ariaDescription = help.textContent;
    }
    const locks =
      w.blood_ios_group_locks &&
      w.blood_ios_lock_group &&
      button(footer, "Locks…", chooseLocks);
    if (locks) {
      footer.dataset.locks = "";
      locks.ariaHasPopup = "dialog";
      locks.ariaDescription =
        "Review and confirm locking or unlocking selected branches and their mirrors.";
    }
    const places =
      w.blood_ios_group_destinations && w.blood_ios_place_group
        ? ["Move to…", "Mirror to…"].map((label, i) => {
            const action = button(footer, label, (event) => choose(event, !!i));
            action.ariaHasPopup = "dialog";
            return action;
          })
        : [];
    const buttons = (offerToday ? todayActions : []).map(
      ([id, mirror, label]) => {
        const action = button(footer, label, (event) =>
          commit(event, { id, mirror }),
        );
        action.ariaDescription = mirror
          ? "Keep the originals and edit in both places"
          : "Move the selected bullets and their children";
        return action;
      },
    );
    // Swap one row of controls rather than covering the last visible bullet.
    // Keep the actual buttons (and their eligibility/gesture checks) intact.
    let pending, completionPlan;
    const extra =
      complete && places.length && (buttons.length || turn)
        ? button(footer, "More", () => {
            if (!pending) layoutActions(extra.ariaExpanded !== "true");
          })
        : null;
    // A separate target, not another cell beside Copy or Move. On a short
    // screen only the secondary actions expose the destructive command.
    const hasTrash = w.blood_ios_group_trash && w.blood_ios_trash_group;
    const remove =
      hasTrash && trashPage() && button(dialog, "Move to Trash…", chooseTrash);
    const trashHelp =
      hasTrash &&
      (!showing || !readCompleted()) &&
      add(dialog, "p", "For Trash: Done → More → Show completed.");
    if (trashHelp) trashHelp.className = "trashHelp";
    if (remove) {
      remove.className = "selectionTrash";
      remove.ariaHasPopup = "dialog";
    }
    function layoutTrash() {
      const last = remove || trashHelp;
      if (last)
        last.hidden =
          footer.hidden ||
          (compact.matches && extra && extra.ariaExpanded !== "true");
    }
    function layoutActions(expand = false) {
      footer.toggleAttribute("data-compact", compact.matches);
      copy.textContent = compact.matches ? "Copy" : "Copy as Markdown";
      if (!extra) return;
      const open = compact.matches && expand === true;
      extra.hidden = !compact.matches;
      extra.ariaExpanded = String(open);
      layoutTrash();
      extra.ariaLabel = extra.textContent = open ? "Back" : "More";
      for (const item of [copy, complete, places[0]]) item.hidden = open;
      for (const item of [turn, locks, places[1], ...buttons])
        if (item) item.hidden = compact.matches && !open;
      if (open)
        (footer.querySelector("button:not([hidden]):enabled") || extra).focus({
          preventScroll: true,
        });
    }
    compact.addEventListener("change", layoutActions);
    layoutActions();
    function setArrange(open, focus = false) {
      arrangements.hidden = !open;
      footer.hidden = open;
      layoutTrash();
      arrange.ariaExpanded = String(open);
      arrange.ariaLabel = arrange.textContent = open ? "Actions" : "Arrange";
      arrange.ariaDescription = open
        ? "Return to selection actions"
        : arrangeHint;
      update();
      if (focus)
        (
          (open && arrangements.querySelector("button:enabled")) ||
          arrange
        ).focus({ preventScroll: true });
    }
    dialog.oncancel = (event) => {
      if (!arrangements.hidden) {
        event.preventDefault();
        setArrange(false, true);
        return;
      }
      if (extra?.ariaExpanded === "true") {
        event.preventDefault();
        pending = null;
        layoutActions();
        extra.focus();
        return;
      }
      if (!keyboard) return;
      // The close event is deferred. Restore the moving edge before the
      // next keystroke, without ever restoring a Select All text range.
      event.preventDefault();
      dialog.close("caret");
      // WebKit can still have focus inside the closing dialog.
      if (
        document.activeElement !== document.body &&
        !dialog.contains(document.activeElement)
      )
        return;
      if (
        $("dialog[open]") ||
        !live() ||
        showing !== readCompleted() ||
        $("#localState").dataset.state === "outdated"
      )
        return;
      const row = directed ? byId.get(directed.focus) : [...selected].at(-1);
      if (!row || row === root || !selected.has(row)) return;
      // Mount just this physical occurrence; show() may unfold a branch or
      // resolve a projected mirror child, neither of which is a range edge.
      activate(row.id);
      const field = row.line?.querySelector(rowEditor);
      const target = field?.isContentEditable
        ? field
        : row.line?.querySelector(".bullet");
      if (!target?.isConnected) return;
      target.focus({ preventScroll: true });
      if (document.activeElement !== target) return;
      if (target === field) {
        const end = valueOf(field).length;
        place(field, { a: end, b: end });
      }
      revealWhenMeasured(target, () =>
        target.scrollIntoView({ block: "nearest" }),
      );
    };
    const inside = (row, parent) =>
      row.index > parent.index && row.index < parent.end;
    function plan() {
      const size = selected.size;
      if (!size) return { roots: [], mask: 0 };
      // Reuse row scratch for two non-overlapping arrays. The label and
      // 205 UUIDs fit separately in the flag and 8 KiB link regions.
      const out = ptr + batchLimit * 4;
      new Uint32Array(w.memory.buffer, ptr, size).set(
        Array.from(selected, (row) => row.id),
      );
      const n = w.blood_ios_selected_roots(book, ptr, size, out, size);
      if (!n || n > size) return { roots: [], mask: 0 };
      const roots = Array.from(new Uint32Array(w.memory.buffer, out, n));
      // A parent replaces the earlier picks in its branch. Unchecking it
      // later must not bring those picks back, even on a different page.
      if (n < size) {
        for (const row of selected)
          if (!roots.includes(row.id)) selected.delete(row);
        new Uint32Array(w.memory.buffer, ptr, n).set(
          Array.from(selected, (row) => row.id),
        );
      }
      let mask = offerToday
        ? w.blood_ios_today_batch_actions(book, ptr, n, day)
        : 0;
      if (selected.has(root)) mask &= ~(1 << 27); // Never move the page being read.
      return { roots, mask };
    }
    function edgeMask(n) {
      return n && edges.length && !selected.has(root)
        ? w.blood_ios_group_edges(book, ptr, n, Number(!showing))
        : 0;
    }
    function nestingMask(n) {
      return n && nesting.length && !selected.has(root)
        ? w.blood_ios_group_nesting(
            book,
            ptr,
            n,
            Number(!showing),
            currentPage(),
          )
        : 0;
    }
    function stepMask(n) {
      return n && steps.length && !selected.has(root)
        ? w.blood_ios_group_steps(book, ptr, n, Number(!showing), currentPage())
        : 0;
    }
    function selectionName(row) {
      const title = readableText(read(row).text, true).trim().split("\n", 1)[0];
      return "“" + prefix(title || "Untitled", 28) + "”";
    }
    // Blood's preview order is Up, Down, Outdent, Indent. Nesting's mask
    // and commit order instead start with Indent. Keep the masks authoritative.
    const reasons = {
      2: "Choose bullets with the same parent.",
      3: "Select the bullets in between, too.",
      4: "Expand hidden branches or turn on Show completed.",
      5: "Select bullets below the page title or zoom out.",
      6: "Unlock the parent first.",
      7: "Leave Daily headings in place.",
      9: "Zoom out to move beyond this page.",
      10: "Unlock the destination first.",
      11: "A mirror can’t be a parent. Try Actions → Move to…",
      12: "Turn on Show completed to see the destination.",
      13: "Deselect mirrors to change levels.",
      14: "Choose a destination outside the branch and its mirrors.",
      15: "Not enough space. Select fewer bullets.",
    };
    const boundaries = [
      "No earlier position.",
      "No later position.",
      "Already at the top level.",
      "No preceding bullet to indent under.",
    ];
    function updateArrange(n) {
      const moves = stepMask(n),
        levels = nestingMask(n),
        directions = edgeMask(n);
      const blocked = [];
      function describe(item, enabled, action, description) {
        item.disabled = !enabled;
        if (enabled) {
          item.ariaDescription = description;
          return;
        }
        const code =
          n &&
          w.blood_ios_arrange_reason?.(
            book,
            ptr,
            n,
            action,
            Number(!showing),
            currentPage(),
          );
        item.ariaDescription = !n
          ? "Select a bullet first."
          : code === 8
            ? boundaries[action - 1]
            : reasons[code] || "This move is unavailable.";
        blocked.push({ code, item });
      }
      steps.forEach((item, i) =>
        describe(
          item,
          moves & (i + 1),
          i + 1,
          "Move one position. At a list boundary this can change the parent.",
        ),
      );
      nesting.forEach((item, i) =>
        describe(
          item,
          levels & (i + 1),
          4 - i,
          i
            ? "Move after the parent, leaving other children in place."
            : "Move under the preceding sibling.",
        ),
      );
      // Top and Bottom share the selection guards, not the destination
      // checks. Blood doesn't expose a separate edge-specific reason.
      const selection = blocked.find(({ code }) => code >= 2 && code <= 7);
      edges.forEach((item, i) => {
        item.disabled = !(directions & (i + 1));
        item.ariaDescription = !item.disabled
          ? "Move consecutive visible siblings. Hidden siblings stay behind."
          : selection?.item.ariaDescription ||
            "No available position in this list.";
        item.title = item.disabled ? item.ariaDescription : item.ariaLabel;
      });
      // Read both keys before formatting either title: caption projection
      // shares scratch memory with the physical selection passed to Blood.
      const parents = steps.map(
        (item, i) =>
          !item.disabled &&
          w.blood_ios_step_parent &&
          byId.get(
            w.blood_ios_step_parent(
              book,
              ptr,
              n,
              i + 1,
              Number(!showing),
              currentPage(),
            ),
          ),
      );
      const hints = [];
      parents.forEach((parent, i) => {
        if (!parent) return;
        steps[i].ariaDescription =
          `${i ? "Down" : "Up"} moves under ${selectionName(parent)}.`;
        hints.push(steps[i].ariaDescription);
      });
      const remedy = blocked.find(({ code }) => reasons[code]);
      alert.dataset.guidance = "";
      alert.textContent = "";
      if (!levels && !directions && !moves && n) {
        alert.textContent =
          remedy?.item.ariaDescription ||
          "No available moves. Try another selection.";
      } else if (!hints.length && remedy) {
        alert.textContent = `${remedy.item.ariaLabel}: ${remedy.item.ariaDescription}`;
      }
      help.textContent =
        hints.join(" ") ||
        (remedy?.code === 13
          ? "Move mirrors within their list."
          : "Move adjacent visible siblings. Hidden siblings stay behind.");
    }
    function update() {
      pending = null;
      delete alert.dataset.guidance;
      const { roots, mask } = plan();
      const targets = roots.map((id) => byId.get(id));
      summary.textContent = `${roots.length} selected`;
      const size =
        roots.length && w.blood_ios_selected_total?.(book, ptr, roots.length);
      total.textContent = size > roots.length ? `${size} with children` : "";
      copy.disabled = !roots.length;
      if (turn) turn.disabled = !roots.length;
      if (locks) locks.disabled = !roots.length;
      if (remove) remove.disabled = !roots.length;
      feedback.textContent = "";
      const locked = targets.filter(
        (row) => w.blood_ios_row_policy(book, row.id) & 2,
      ).length;
      help.textContent = instructions;
      // Blood counts distinct sources that need a change, not physical picks.
      // Keep the full plan across the revision check, but commit only its action.
      if (complete) {
        const word =
          roots.length && w.blood_ios_group_completion(book, ptr, roots.length);
        completionPlan = changeCounts(word);
        complete.ariaLabel = complete.textContent =
          completionPlan.action === 2 ? "Mark incomplete" : "Complete";
        complete.disabled = !completionPlan.changed;
        if (!showing && completionPlan.details)
          help.textContent +=
            " With Show completed off, Complete also hides children.";
      }
      // Lock counts describe the selection, not eligibility. A locked source
      // may be mirrored or already done, and an unlocked branch can hide locks.
      places.forEach((button, i) => {
        button.disabled =
          !roots.length ||
          (!i && selected.has(root)) ||
          !groupDestinations(roots.length, i).includes(1);
      });
      if (places.length) {
        const reason = !places[0].disabled
          ? null
          : !roots.length
            ? "Select a bullet first."
            : selected.has(root)
              ? "Zoom out to move the page title."
              : size === count
                ? "Move needs a destination outside the selection."
                : "No available destination. Select fewer bullets to move.";
        places[0].ariaDescription = reason;
        if (reason && roots.length) help.textContent += " " + reason;
      }
      const skipped = completionPlan?.skipped;
      alert.textContent = skipped
        ? (locked ? `${locked} locked. ` : "") +
          `${complete.textContent} skips ${skipped} protected ${skipped === 1 ? "bullet" : "bullets"}.`
        : locked
          ? `${locked} locked ${locked === 1 ? "bullet is" : "bullets are"} read-only.`
          : offerToday && roots.length && !mask
            ? "This selection can’t go to Today."
            : "";
      if (complete)
        complete.ariaDescription =
          help.textContent + (skipped ? " " + alert.textContent : "");
      buttons.forEach(
        (button, i) => (button.disabled = !(mask & (1 << todayActions[i][0]))),
      );
      if (
        !locked &&
        !skipped &&
        offerToday &&
        roots.length &&
        buttons[0].disabled &&
        w.blood_ios_at_today_end(book, ptr, roots.length, day)
      )
        alert.textContent = "Already at the end of Today.";
      if (!arrangements.hidden) updateArrange(roots.length);
      // Compare the normalized picks against the whole visible page. The
      // planner reuses ptr, so run it after the last mask reads the roots.
      if (all) {
        const pageRoots = planRange(3, 0, 0)?.roots;
        all.disabled =
          pageRoots?.length === selected.size &&
          pageRoots.every((row) => selected.has(row));
      }
      for (const pick of list.querySelectorAll("[role=checkbox]")) {
        const row = choices[+pick.dataset.slot],
          covered = targets.some((parent) => inside(row, parent));
        pick.ariaChecked = String(covered || selected.has(row));
        pick.disabled = covered;
        pick.querySelector(".withParent").hidden = !covered;
        pick.ariaDescription = covered
          ? "With parent for Copy, Move, Trash and Locks, not Complete or Turn into"
          : pick.hasAttribute("data-done")
            ? "Completed"
            : null;
      }
    }
    // The sheet opener owns the revision check, not the range. Keep the
    // directed endpoints by physical ID across a move, Undo or Redo.
    let directed;
    function endMoveRun() {
      run = {};
      historyButtons.forEach((item) => (item.hidden = true));
    }
    function planRange(action, from, to) {
      const n =
        w.blood_ios_select_range(
          book,
          from,
          to,
          action,
          currentPage(),
          Number(!showing),
          ptr,
          batchLimit + 2,
        ) >>> 0;
      if (n > batchLimit) return { overflow: true };
      if (!n) return;
      // plan(), page() and caption reads all reuse ptr.
      const [anchor, focus, ...ids] = new Uint32Array(
        w.memory.buffer,
        ptr,
        n + 2,
      );
      const roots = ids.map((id) => byId.get(id));
      if (roots.every((row) => row && choices[row.slot] === row))
        return { anchor, focus, roots };
    }
    function selectRange(action, target) {
      if (!dialog.open || !live() || (action === 3 && all.disabled)) return;
      let from = directed?.anchor,
        to = directed?.focus;
      if (action !== 3 && !directed) {
        if (!selected.size) {
          alert.textContent = "Select a bullet first.";
          return;
        }
        const picks = [...selected],
          lastPick = picks.at(-1);
        picks.sort((a, b) => a.slot - b.slot);
        from = picks[0].id;
        to = picks.at(-1).id;
        if (picks.length > 1) {
          // Never fill in gaps, switch parents or discard manual picks on
          // Shift. Let Blood check the actual visible run, not the DOM page.
          if (lastPick === picks[0]) [from, to] = [to, from];
          const exact = planRange(5, from, to)?.roots;
          if (
            exact?.length !== picks.length ||
            exact.some((row, i) => row !== picks[i])
          ) {
            alert.textContent =
              "To extend with Shift, select consecutive bullets with the same parent.";
            return;
          }
        }
      }
      const next = planRange(action, from ?? 0, target?.id ?? to ?? 0);
      if (!next || next.overflow) {
        alert.textContent = next
          ? "Select up to 200 bullets at once."
          : "Select visible bullets below the page title.";
        return;
      }
      directed = { anchor: next.anchor, focus: next.focus };
      if (
        selected.size === next.roots.length &&
        next.roots.every((row) => selected.has(row))
      )
        return;
      selected = new Set(next.roots);
      endMoveRun();
      const slot = byId.get(next.focus).slot,
        pick = list.querySelector(`[data-slot="${slot}"]`);
      if (!pick) return page(slot);
      blockEnd = null;
      update();
      pick.focus({ preventScroll: true });
      pick.scrollIntoView({ block: "nearest" });
    }
    function toggle(event, row) {
      if (
        !trustedActivation(event) ||
        !dialog.open ||
        !list.contains(event.currentTarget) ||
        event.currentTarget.disabled
      )
        return;
      if (
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        selected.size &&
        w.blood_ios_select_range
      )
        return selectRange(4, row);
      blockEnd = null;
      cursor = event.currentTarget;
      cursor.focus({ preventScroll: true });
      if (!selected.delete(row)) {
        // At capacity, make room for a parent without sending 201 keys.
        if (selected.size === batchLimit)
          for (const child of selected)
            if (inside(child, row)) selected.delete(child);
        if (selected.size === batchLimit) {
          alert.textContent = "Select up to 200 bullets at once.";
          return;
        }
        selected.add(row);
      }
      directed = null;
      endMoveRun();
      update();
      cursor.scrollIntoView({ block: "nearest" });
    }
    // Bound title reads even for a very large outline. Start on the chosen
    // occurrence, with one Tab stop for the list and arrows between bullets.
    const pageSize = 80;
    let pageOffset = 0;
    function page(slot) {
      const base =
        Math.floor((slot - pageOffset) / pageSize) * pageSize + pageOffset;
      const start = Math.max(0, base),
        end = Math.min(base + pageSize, choices.length);
      blockEnd = null;
      list.replaceChildren();
      if (start) button(list, "Previous bullets", () => page(start - 1));
      for (let i = start; i < end; i++) {
        const row = choices[i],
          policy = w.blood_ios_row_policy(book, row.id);
        const { text, done } = read(row);
        const name = prefix(
          readableText(text, true).replace(/\s+/gu, " ").trim() || "Untitled",
          80,
        );
        const mirror = policy & 4,
          kind = mirror
            ? "Mirror"
            : w.blood_ios_occurrences(book, row.id) > 1
              ? "Source"
              : "";
        const pick = button(
          list,
          "",
          (event) => toggle(event, row),
          name + (kind ? ", " + kind : ""),
        );
        pick.role = "checkbox";
        pick.dataset.slot = i;
        pick.tabIndex = i === slot ? 0 : -1;
        pick.toggleAttribute("data-done", done);
        pick.style.paddingInlineStart =
          10 + Math.min(4, row.depth - (root?.depth ?? 0)) * 14 + "px";
        add(pick, "bdi", name).className = "words";
        if (policy & 2 || kind)
          add(pick, "small", policy & 2 ? "Locked" : kind);
        add(pick, "small", "With parent").className = "withParent";
      }
      if (end < choices.length) button(list, "Next bullets", () => page(end));
      update();
      const focus =
        list.querySelector('[tabindex="0"]:enabled') ||
        list.querySelector("[role=checkbox]:enabled") ||
        list.querySelector("button:enabled");
      focus.tabIndex = 0;
      focus.focus();
      focus.scrollIntoView({ block: "center" });
    }
    list.addEventListener("focusin", ({ target }) => {
      blockEnd = null;
      cursor = target;
      if (target.role !== "checkbox") return;
      for (const item of list.querySelectorAll("[role=checkbox]"))
        item.tabIndex = item === target ? 0 : -1;
    });
    list.onkeydown = (event) => {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      if (w.blood_ios_select_range && event.shiftKey) return;
      const items = [...list.querySelectorAll("button:enabled")],
        i = items.indexOf(event.target);
      const index = {
        ArrowUp: i - 1,
        ArrowDown: i + 1,
        Home: 0,
        End: items.length - 1,
      }[event.key];
      if (index === undefined) return;
      event.preventDefault();
      items[index]?.focus();
    };
    function live() {
      return (
        current() &&
        canSelect(anchor) &&
        [...selected].every(
          (row) => byId.get(row.id) === row && visible[row.slot] === row,
        )
      );
    }
    function chooseTrash(event) {
      if (
        pending ||
        !trustedActivation(event) ||
        remove.disabled ||
        remove.hidden ||
        !dialog.open ||
        !live()
      )
        return;
      if (!trashPage()) {
        alert.textContent =
          "Turn on Show completed and reopen this page first.";
        return;
      }
      const { roots } = plan(),
        view = currentPage();
      if (!roots.length) return update();
      remove.focus({ preventScroll: true });
      const {
        dialog: picker,
        details,
        footer: actions,
        cancel,
      } = sheet(host, "Move to Trash?");
      picker.classList.add("groupTrash");
      const intent = (pending = { picker });
      watchPicker(picker);
      sheetDismissal(picker, () => picker.close());
      details.textContent = "Checking the selection…";
      picker.showModal();
      function refuse(reason) {
        picker.close();
        pending = null;
        alert.textContent = "Nothing moved. " + reason;
        remove.focus({ preventScroll: true });
      }
      const changed = "The saved outline changed.";
      function outdated() {
        // A newer saved head is safe to reload only if this exact tab has
        // stayed clean, including drafts that haven't reached the book yet.
        const state = $("#localState");
        const safe = () =>
          dialog.open &&
          picker.open &&
          pending === intent &&
          live() &&
          !calendarView?.hasDraft &&
          !$("#capture textarea")?.value.trim() &&
          ["saved", "outdated"].includes(state.dataset.state);
        const keep = () =>
          changed +
          " Keep this tab open. " +
          draftWarning() +
          "Back up any edits before reloading." +
          (calendarView?.hasDraft ? " Choose Done, then Review entry." : "");
        if (!safe()) return refuse(keep());
        state.dataset.state = "outdated";
        state.textContent = "This tab is out of date.";
        picker.querySelector("h2").textContent = picker.ariaLabel =
          "Nothing moved to Trash";
        details.replaceChildren();
        const notice = add(
          details,
          "p",
          changed + " Reload the latest copy, then select the bullets again.",
        );
        actions.querySelector(".deleteBranch")?.remove();
        const reload = button(actions, "Reload", (event) => {
          if (!trustedActivation(event) || !reload.isConnected) return;
          if (safe()) return location.reload();
          reload.remove();
          notice.textContent = keep();
          cancel.focus();
        });
        reload.className = "primary";
        cancel.focus();
      }
      async function attempt(offer) {
        try {
          await storage.checkRevision(revision, changed);
        } catch (error) {
          if (!picker.open || pending !== intent) return;
          return error.message === changed ? outdated() : refuse(error.message);
        }
        if (pending !== intent || !dialog.open || !picker.open) return;
        if (
          !live() ||
          !trashPage() ||
          currentPage() !== view ||
          roots.length !== selected.size ||
          roots.some((key) => !selected.has(byId.get(key)))
        )
          return refuse(
            "The page or selection changed. Select the bullets again.",
          );
        // This one-use offer belongs to these exact ordered keys and view.
        // Keep it off shared scratch across caption reads, awaits and growth;
        // a second preview would invalidate the serial the user confirmed.
        const out = ptr + batchLimit * 4;
        new Uint32Array(w.memory.buffer, ptr, roots.length).set(roots);
        if (!offer) {
          const status = w.blood_ios_group_trash(
            book,
            ptr,
            roots.length,
            view,
            0,
            out,
            7,
          );
          const info = new Uint32Array(w.memory.buffer, out, 7).slice();
          const [n, total, folded, key] = info;
          if (status !== 1) {
            const blocker = byId.get(key);
            const reason =
              {
                2: "Select the bullets again.",
                3: "Select visible branches below the page title, or return to Home.",
                4: "Unlock the affected branch or its neighbor first.",
                5: "Select mirrors directly. Leave out their sources and shared branches.",
                6: "Choose branches without links, attachments or imported metadata.",
                7: "Check other notes for references to this branch.",
                8: "This copy has extra data that may reference bullets. Check the original file.",
                9: "Leave Daily headings in place.",
                10: `Select fewer than 30 bullets including children (${total} total).`,
                11: "Leave at least one bullet in the outline.",
                12: "The original position can’t be recovered. Check the surrounding list.",
                13: "There isn’t enough space for recovery. Select fewer branches.",
                14: "A bullet has an unsupported ID. Check the original file.",
              }[status] || "This selection can’t be moved to Trash.";
            return refuse(
              (blocker?.slot !== undefined
                ? selectionName(blocker) + ": "
                : "") + reason,
            );
          }
          details.replaceChildren();
          add(
            details,
            "p",
            `${n} selected · ${total} ${total === 1 ? "bullet" : "bullets"} in this local copy, including children.`,
          );
          const mirrors = roots.filter((id) =>
            w.blood_ios_mirror_source(book, id),
          ).length;
          if (mirrors)
            add(
              details,
              "p",
              mirrors === 1
                ? "Includes one mirror. Its source stays."
                : `Includes ${mirrors} mirrors. Their sources stay.`,
            );
          if (folded)
            add(
              details,
              "p",
              `${folded} ${folded === 1 ? "bullet is" : "bullets are"} hidden in folded branches.`,
            ).className = "warning";
          add(
            details,
            "p",
            "Undo before reloading, or restore branches later in More → Trash.",
          );
          const confirm = button(actions, "Move to Trash", (e) => {
            if (
              !trustedActivation(e) ||
              !picker.open ||
              pending !== intent ||
              confirm.disabled
            )
              return;
            confirm.disabled = true;
            attempt(info);
          });
          confirm.className = "deleteBranch";
          cancel.focus({ preventScroll: true });
          return;
        }
        new Uint32Array(w.memory.buffer, out, 7).set(offer);
        const key = w.blood_ios_trash_group(
          book,
          ptr,
          roots.length,
          view,
          0,
          out,
          7,
        );
        if (!key)
          return refuse("The preview expired. Review the selection again.");
        picker.close();
        dialog.close();
        storage.save();
        const removed = indexRows();
        const step = {
          batch: offer[1],
          first: roots[0],
          key,
          view,
          removal: true,
          uuid: removed,
        };
        remember(step);
        notify("");
        finishStructure(key, null, removed);
        removalNotice(step);
      }
      attempt();
    }
    function chooseLocks(event) {
      if (
        pending ||
        !trustedActivation(event) ||
        locks.disabled ||
        !dialog.open ||
        !live()
      )
        return;
      const { roots } = plan();
      if (!roots.length) return update();
      // Only preview when asked: both plans propagate effective protection
      // through the entire mirror graph, including branches outside this view.
      const offers = [1, 2].map((action) => {
        const word = w.blood_ios_group_locks(book, ptr, roots.length, action);
        return {
          word,
          action,
          changed: word & 255,
          skipped: (word >>> 8) & 255,
          outside: word >>> 16,
        };
      });
      locks.focus({ preventScroll: true });
      const picker = add(document.body, "dialog");
      picker.id = "selectionLocks";
      picker.className = "sheet";
      picker.ariaLabel = "Change locks?";
      const header = add(picker, "header");
      add(header, "strong", "Change locks?");
      button(header, "Cancel", () => picker.close()).autofocus = true;
      const scope = add(
        picker,
        "p",
        `${roots.length} selected. Each source counts once. Locks make branches read-only, including hidden children and mirrors. Other locks stay in place.`,
      );
      scope.id = "lockScope";
      picker.setAttribute("aria-describedby", scope.id);
      for (const offer of offers) {
        const { action, changed, skipped, outside } = offer;
        if (!changed) continue;
        const verb = action === 1 ? "Lock" : "Unlock";
        const item = button(
          picker,
          `${verb} ${changed} ${changed === 1 ? "source" : "sources"}`,
          (event) => commit(event, { lock: offer, picker }),
        );
        const detail = add(
          item,
          "small",
          `Skip ${skipped} ${skipped === 1 ? "source" : "sources"}. ` +
            (outside
              ? `Also ${verb.toLowerCase()} ${outside}${outside === 65535 ? "+" : ""} ${outside === 1 ? "bullet" : "bullets"} outside selected branches through mirrors.`
              : "No changes outside selected branches."),
        );
        detail.id = "lockDetails" + action;
        item.setAttribute("aria-describedby", detail.id);
      }
      if (!offers.some((offer) => offer.changed))
        add(picker, "p", "No locks can be changed for this selection.");
      sheetDismissal(picker, () => picker.close());
      watchPicker(picker);
      picker.showModal();
    }
    function chooseFormat(event) {
      if (
        pending ||
        !trustedActivation(event) ||
        turn.disabled ||
        !dialog.open ||
        !live()
      )
        return;
      const { roots } = plan();
      if (!roots.length) return update();
      const offers = [2, 3, 4].map((action) =>
        changeCounts(w.blood_ios_group_format(book, ptr, roots.length, action)),
      );
      const distinct = new Set(
        roots.map((id) => w.blood_ios_mirror_source(book, id) || id),
      ).size;
      turn.focus({ preventScroll: true });
      const picker = chooseStyle(
        anchor,
        null,
        (action, event) =>
          commit(event, { format: offers[action - 2], picker }),
        { group: { owner: dialog, count: roots.length, distinct, offers } },
      );
      if (picker) watchPicker(picker);
    }
    function watchPicker(picker) {
      const close = () => picker.close();
      dialog.addEventListener("close", close);
      picker.addEventListener(
        "close",
        () => {
          picker.remove();
          dialog.removeEventListener("close", close);
          if (pending?.picker === picker) pending = null;
        },
        { once: true },
      );
    }
    function choose(event, mirror) {
      if (
        pending ||
        !trustedActivation(event) ||
        event.currentTarget.disabled ||
        !dialog.open ||
        !live()
      )
        return;
      const { roots } = plan();
      if (!roots.length || (!mirror && selected.has(root))) return;
      const intent = (pending = {});
      event.currentTarget.focus({ preventScroll: true });
      const picker = chooseMove(anchor, mirror, {
        owner: dialog,
        keys: roots,
        current: () => pending === intent && dialog.open && live(),
        finish: (key) => finish(key, roots, mirror),
      });
      if (!picker) {
        pending = null;
        return;
      }
      const close = () => picker.close();
      dialog.addEventListener("close", close);
      picker.addEventListener(
        "close",
        () => {
          dialog.removeEventListener("close", close);
          if (pending === intent) pending = null;
        },
        { once: true },
      );
    }
    async function copySelection(event) {
      if (
        pending ||
        !trustedActivation(event) ||
        !dialog.open ||
        !selected.size ||
        !live()
      )
        return;
      const { roots } = plan();
      if (!roots.length) return update();
      const intent = (pending = {});
      const same = () =>
        pending === intent &&
        dialog.open &&
        !document.querySelector("dialog[open]:not(#selectBullets)") &&
        live();
      try {
        await markdown.copy(event, dialog, {
          ptr,
          count: roots.length,
          revision,
          current: same,
          notify(message, success) {
            if (!same()) return;
            feedback.textContent = success ? "✓ " + message : "";
            if (message && !success) alert.textContent = message;
          },
        });
      } finally {
        if (pending === intent) pending = null;
      }
    }
    async function commit(
      event,
      { id, mirror, edge, nest, move, history, format, lock, picker } = {},
    ) {
      const offer = lock || format || completionPlan;
      const arranging = edge || nest || move || history;
      const shortcut = arranging && event.type === "keydown" && event.isTrusted;
      const trigger = event.currentTarget;
      if (
        pending ||
        !(shortcut || trustedActivation(event)) ||
        event.currentTarget.disabled ||
        !dialog.open ||
        !selected.size ||
        (id !== undefined ? !offerToday : !arranging && !offer?.changed)
      )
        return;
      const intent = (pending = { picker });
      let problem;
      try {
        await storage.checkRevision(revision);
      } catch (error) {
        problem = error.message;
      }
      // Toggling even twice, canceling or reopening invalidates the exact
      // request. A late check cannot place whatever happens to be selected.
      if (
        pending !== intent ||
        !dialog.open ||
        $("dialog[open]") !== dialog ||
        (picker && !picker.open)
      )
        return;
      pending = null;
      picker?.close();
      if (
        problem ||
        !live() ||
        (id !== undefined && (day !== today() || !batchToday()))
      ) {
        dialog.close();
        return notify(
          problem || "The outline or date changed. Select the bullets again.",
        );
      }
      const { roots, mask } = plan();
      if (arranging) {
        delete alert.dataset.guidance;
        const oldParent = move && byId.get(roots[0])?.parent?.id;
        let key;
        if (history) {
          const [from, to] = history === 9 ? [past, future] : [future, past];
          if (from.at(-1)?.run !== run) return;
          key = bookEdit(anchor.id, history, "", [0, 0, 0, 0])?.[0];
          if (!key) {
            alert.textContent = "Couldn’t restore this move.";
            return;
          }
          to.push(from.pop());
        } else {
          if (move) {
            if (!(stepMask(roots.length) & move)) return update();
            key = w.blood_ios_step_group(
              book,
              ptr,
              roots.length,
              move,
              Number(!showing),
              currentPage(),
            );
          } else if (nest) {
            if (!(nestingMask(roots.length) & nest)) return update();
            key = w.blood_ios_nest_group(
              book,
              ptr,
              roots.length,
              nest,
              Number(!showing),
              currentPage(),
            );
          } else {
            if (!(edgeMask(roots.length) & edge)) return update();
            key = w.blood_ios_move_edge(
              book,
              ptr,
              roots.length,
              edge,
              Number(!showing),
              0,
            );
          }
          if (!key) {
            alert.textContent =
              "Nothing moved. Check the selection and try again.";
            return;
          }
          storage.save();
          remember({ batch: roots.length, first: key, key, run });
        }
        notify("");
        indexRows();
        finishStructure(key, null);
        // Only our own successful exchange may renew these identities. Bind
        // the next action to the new physical positions and saved-head check.
        revision = storage.edits;
        anchor = byId.get(key);
        current = selectionSnapshot(anchor, revision);
        choices = visible.slice();
        selected = new Set(roots.map((id) => byId.get(id)));
        reordered = true;
        // Don't split a short run over a pagination boundary after moving it.
        const last = byId.get(roots.at(-1)).slot;
        pageOffset =
          Math.floor(last / pageSize) === Math.floor(anchor.slot / pageSize)
            ? 0
            : anchor.slot % pageSize;
        page(directed ? byId.get(directed.focus).slot : anchor.slot);
        if (!directed)
          blockEnd = list.querySelector(`[data-slot="${last}"]`) || cursor;
        historyButtons.forEach((item, i) => {
          item.hidden = false;
          item.disabled = (i ? future : past).at(-1)?.run !== run;
        });
        if (history && !shortcut) {
          const i = history - 9;
          historyButtons[historyButtons[i].disabled ? 1 - i : i].focus({
            preventScroll: true,
          });
        }
        if (!history && !shortcut) {
          // Repeated Enter must never undo the move or uncheck a row when
          // this direction runs out. Tab still reaches the next live action.
          (trigger.disabled ? arrangements : trigger).focus({
            preventScroll: true,
          });
        }
        if (move && anchor.parent && anchor.parent.id !== oldParent)
          help.textContent =
            `Now under ${selectionName(anchor.parent)}. ` + help.textContent;
        feedback.textContent = history
          ? history === 9
            ? "Move undone"
            : "Move redone"
          : move
            ? move === 1
              ? "Moved up"
              : "Moved down"
            : nest
              ? nest === 1
                ? "Indented"
                : "Outdented"
              : edge === 1
                ? "Moved to top"
                : "Moved to bottom";
        // Measure after restoring feedback: on narrow screens it can wrap
        // to the same height as before, with no ResizeObserver notification.
        revealChoice();
        return;
      }
      if (id === undefined) {
        const { word, action, changed, skipped } = offer;
        if (
          !roots.length ||
          (lock
            ? w.blood_ios_group_locks(book, ptr, roots.length, action)
            : format
              ? w.blood_ios_group_format(book, ptr, roots.length, action)
              : w.blood_ios_group_completion(book, ptr, roots.length)) !== word
        )
          return update();
        const apply = lock
          ? w.blood_ios_lock_group
          : format
            ? w.blood_ios_format_group
            : w.blood_ios_complete_group;
        const key = apply(book, ptr, roots.length, action);
        if (!key) {
          alert.textContent =
            "Nothing changed. Check the selection and try again.";
          return;
        }
        const step = { batch: changed, first: key, key, skipped };
        if (lock) {
          step.lockAction = action;
          step.outside = lock.outside;
        } else if (format) {
          step.format = markerNames[action - 1];
          step.mirrors = format.details & 1;
        } else step.completionAction = action;
        dialog.close();
        storage.save();
        indexRows();
        remember(step);
        notify("");
        showBatch(step, anchor);
        return;
      }
      if (!(mask & (1 << id))) return update();
      const batch = prepareCapture(day, null, selected.size);
      if (batch.error) {
        alert.textContent = batch.error;
        return;
      }
      const { label, batchPtr, bytes, stamp } = batch;
      const key = w.blood_ios_today_batch(
        book,
        ptr,
        selected.size,
        day,
        Number(mirror),
        flagsPtr,
        label.length,
        batchPtr,
        bytes,
        stamp,
      );
      if (!key) {
        alert.textContent =
          "Nothing changed. Check the selection and try again.";
        return;
      }
      finish(key, roots, mirror, day);
    }
    function finish(key, roots, mirror, date) {
      dialog.close();
      storage.save();
      // A leading run already at the destination's end stays put. Blood returns
      // the first actual move; don't claim we moved those earlier roots.
      const parent = byId.get(key)?.parent?.id;
      const total = mirror ? roots.length : roots.length - roots.indexOf(key);
      const uuid = indexInserted();
      // As with single placement, the ensured date is outside this step.
      const step = {
        batch: total,
        first: roots[0],
        key,
        parent,
        today: date,
        size: mirror ? roots.length : 0,
        uuid,
      };
      remember(step);
      notify("");
      showBatch(step, anchor);
    }
    dialog.showModal();
    page(anchor.slot);
  }
  function showBatch(step, origin) {
    if (step.completionAction || step.format || step.lockAction) {
      returning = 0;
      if (step.lockAction) finishStructure(step.key, null);
      else {
        reconcileVisibility(origin);
        refresh();
      }
      const label = `${step.batch} ${step.batch === 1 ? "bullet" : "bullets"}`;
      moved.replaceChildren();
      const message = add(
        moved,
        "span",
        step.lockAction
          ? `${step.lockAction === 1 ? "Locked" : "Unlocked"} ${step.batch} ${step.batch === 1 ? "source" : "sources"}.`
          : step.format
            ? `Changed ${label} to ${step.format}`
            : step.completionAction === 1
              ? `Completed ${label}`
              : `Marked ${label} incomplete`,
      );
      if (step.outside)
        message.append(
          ` ${step.outside}${step.outside === 65535 ? "+" : ""} ${step.outside === 1 ? "bullet" : "bullets"} outside selected branches changed.`,
        );
      if (step.skipped)
        message.append(
          step.lockAction
            ? ` Skipped ${step.skipped}.`
            : `. Skipped ${step.skipped} protected ${step.skipped === 1 ? "bullet" : "bullets"}.`,
        );
      if (step.mirrors)
        message.append((step.skipped ? " " : ". ") + "Mirrors updated.");
      message.role = "status";
      message.className = "batchResult";
      const undo = button(
        moved,
        "Undo",
        () => {
          if (!moved.hidden && past.at(-1) === step) replay(9);
        },
        step.lockAction
          ? "Undo lock change"
          : step.format
            ? "Undo formatting"
            : "Undo completion",
      );
      moved.hidden = false;
      undo.focus({ preventScroll: true });
    } else if (step.size)
      afterMirror(step.key, origin, null, step.today, step.batch);
    else {
      project();
      refresh();
      afterMove(byId.get(step.key), step.parent, false, step.today, step.batch);
    }
  }
  if (controls) {
    const marks = button(
      home ? more : actions,
      "",
      () => {
        if (home) more.close();
        openBookmarks(home ? open : marks);
      },
      "Bookmarks",
    );
    marks.title = "Bookmarks";
    marks.ariaHasPopup = "dialog";
    // Same Hugeicons bookmark as the ordinary local outline.
    marks.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 17.98V9.71C4 6.07 4 4.26 5.17 3.13S8.23 2 12 2S17.66 2 18.83 3.13S20 6.07 20 9.71V17.98C20 20.29 20 21.44 19.23 21.85C17.73 22.65 14.92 19.99 13.59 19.18C12.82 18.72 12.43 18.48 12 18.48S11.18 18.72 10.41 19.18C9.08 19.99 6.27 22.65 4.77 21.85C4 21.44 4 20.29 4 17.98Z"/></svg>';
    if (home) {
      add(marks, "span", "Bookmarks");
      more.prepend(marks);
    }
  }
  const find =
    controls && w.blood_ios_find && button(actions, "", null, "Find");
  if (find) {
    find.title = "Find (⌘F / Ctrl+F)";
    find.ariaHasPopup = "dialog";
    find.ariaKeyShortcuts = "Control+f Meta+f";
    find.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M17 17L21 21M19 11A8 8 0 1 0 3 11A8 8 0 1 0 19 11Z"/></svg>';
  }
  let priorEditor, pageLock;
  function rememberEditor() {
    const field = document.activeElement;
    priorEditor = null;
    if (!tree.contains(field) || !field.matches(editorSelector)) return;
    const id = +field.closest(".line").dataset.id,
      slot = field.closest("[data-preview-slot]"),
      source = +field.parentNode.dataset.previewKey,
      preview = slot && mirrorPath(id, +slot.dataset.previewSlot, source);
    priorEditor = { field, range: rangeOf(field), id, source, preview };
  }
  const open = button(actions, "More", (event) => {
    if (!event.detail) priorEditor = null;
    showActions();
  });
  if (home) {
    open.title = "More";
    open.textContent = "";
    add(more, "small", "Saved on this device only");
  }
  function actionHints() {
    if (!more.open) return;
    more.toggleAttribute("data-more-up", more.scrollTop > 1);
    more.toggleAttribute(
      "data-more-down",
      more.scrollHeight - more.scrollTop > more.clientHeight + 1,
    );
  }
  more.addEventListener("scroll", actionHints);
  new ResizeObserver(actionHints).observe(more);
  // Keep the same command buttons and trusted clicks as More. In the row
  // menu put the app's copy and structure commands first, in tab order.
  const rowGlyphs = {
    "Copy note link": "Link01",
    "Copy as Markdown": null,
    Indent: "ListIndentIncrease",
    Outdent: "ListIndentDecrease",
    "Move up": "ArrowUp02",
    "Move down": "ArrowDown02",
    Complete: "CheckmarkCircle01",
    Reopen: "Circle",
    Collapse: "ArrowShrink",
    Expand: "ArrowExpand",
    "Move bullet…": "Move01",
    "Move this mirror…": "Move01",
    "Mirror to…": "GitFork",
    "Zoom in": "Maximize01",
    "Open source": "Maximize01",
    "Turn into": "TextAlignLeft",
    "Display as": "LinkSquare02",
    "Send to Today": "CalendarArrowDown",
    "Mirror to Today": "CalendarAdd01",
    "Focus session…": "StopWatch",
    "Lock branch…": "LockKeyhole",
    "Unlock branch…": "LockKeyholeOpen",
    "Select bullets…": "CheckList",
    "Add below": "PlusSign",
    "Add child": "ListIndentIncrease",
    "Attach file…": "Attachment01",
    "Link to note": "Link01",
    "Insert line break": "ArrowTurnBackward",
    Bookmark: "Bookmark01",
    "Remove bookmark": "Bookmark01",
    "Present this bullet": null,
    "Remove this mirror": "Delete02",
    "Remove this mirror…": "Delete02",
    "Delete…": "Delete02",
  };
  function showActions(point, keyboard = false) {
    if (composing || $("dialog[open]")) return;
    if (toast.querySelector(".markdownNotice")) notify("");
    more.toggleAttribute("data-bullet", !!point);
    more.ariaLabel = point ? "Bullet actions" : "More";
    slides?.prepare();
    trash.hidden = !localOutline();
    if (labActions) {
      const row = activeRow();
      const move = movable(row, true),
        capture = canAddChild(row),
        mirror = canMirrorSource(row);
      const removal = mirrorRemoval(row);
      const field = row?.line.querySelector(rowEditor);
      const indent = field && structure(row, 4, field, false);
      const outdent = field && structure(row, 5, field, false);
      const up = adjacent(row, false),
        down = adjacent(row, true);
      const complete =
        canCompleteSource(row) &&
        !row.line.querySelector(":scope > .taskCheck");
      labActions.replaceChildren();
      labActions.hidden =
        !move &&
        !indent &&
        !outdent &&
        !capture &&
        !mirror &&
        !removal &&
        !complete &&
        !up &&
        !down;
      if (!labActions.hidden) {
        add(labActions, "small", shortTitle(row)).dir = "auto";
        if (complete) {
          const toggle = button(
            labActions,
            row.done ? "Reopen" : "Complete",
            () => {
              if (toggle.isConnected && activeRow() === row)
                completeSource(row);
            },
          );
          toggle.ariaKeyShortcuts = "Control+Enter Meta+Enter";
        }
        if (capture) {
          const quick = button(labActions, "Quick add", () => {
            if (quick.isConnected && canAddChild(row)) captureChild(row);
          });
          quick.ariaHasPopup = "dialog";
        }
        if (indent)
          button(labActions, "Indent", () =>
            structure(row, 4, field),
          ).ariaKeyShortcuts = "Tab";
        if (outdent)
          button(labActions, "Outdent", () =>
            structure(row, 5, field),
          ).ariaKeyShortcuts = "Shift+Tab";
        positionActions(labActions, row, up, down);
        if (move) moveAction(labActions, row);
        if (removal) {
          const item = button(labActions, "Remove this mirror…", () => {
            if (item.isConnected && removal.current())
              storage.reviewRemoval(removal);
          });
          item.ariaHasPopup = "dialog";
        }
        if (mirror) {
          const revision = storage.edits;
          const item = button(labActions, "Mirror to…", () => {
            if (item.isConnected && storage.edits === revision)
              chooseMove(row, true);
          });
          item.ariaHasPopup = "dialog";
        }
      }
    }
    if (bulletActions) {
      const row = emptyDay || !visible.length ? null : activeRow();
      const focus = session?.available() && localOutline() && !storage.stale;
      if (pageFocus) pageFocus.hidden = !focus || !root || !!point;
      function offerFocus(target) {
        if (focus && target && (point || target !== root)) {
          button(bulletActions, "Focus session…", () =>
            startFocus(target),
          ).ariaHasPopup = "dialog";
        }
      }
      // The header takes focus before click. Retain the exact child, never
      // substitute commands for its enclosing mirror after blur.
      const entry = row?.line.contains(activePreview) && activePreview;
      if (entry) entry.querySelector(".mirrorGuard")?.remove();
      function offerMarkdown(target, previewEntry = null) {
        if (
          !point ||
          !markdown ||
          !w.blood_ios_selected_markdown ||
          !row?.line ||
          !target
        )
          return;
        const revision = storage.edits,
          view = root,
          route = location.href,
          pageId = currentPage(),
          line = row.line,
          id = target.id,
          preview = previewEntry?.querySelector("[data-preview-key]");
        const same = () =>
          view === root &&
          revision === storage.edits &&
          location.href === route &&
          currentPage() === pageId &&
          currentPage() === Number(tree.dataset.root) &&
          row.line === line &&
          line.isConnected &&
          activeRow() === row &&
          visible[row.slot] === row &&
          byId.get(row.id) === row &&
          byId.get(id) === target &&
          (previewEntry
            ? previewEntry.isConnected &&
              line.contains(previewEntry) &&
              activePreview === previewEntry &&
              previewEntry.querySelector("[data-preview-key]") === preview &&
              preview?.dataset.previewKey === String(id)
            : !line.contains(activePreview));
        const current = () =>
          same() &&
          lockReady() &&
          !document.documentElement.classList.contains("scribble");
        const { item } = markdownItem({ add, button }, bulletActions, {
          description: "Includes hidden children and spoilers",
          id: "markdownBulletScope",
          click(event) {
            if (
              !item.isConnected ||
              !more.contains(item) ||
              !trustedActivation(event) ||
              !same()
            )
              return;
            new Uint32Array(w.memory.buffer, ptr, 1)[0] = id;
            markdown.copy(event, more, {
              ptr,
              count: 1,
              revision,
              current,
              notify,
              success: "Branch copied as Markdown",
              smaller: "Try a smaller bullet.",
            });
          },
        });
      }
      function offerPresentation(target, source) {
        // A filtered deck walks physical rows only. A preview under a
        // mirror is not a filtered occurrence, even if its source matched.
        if (
          !slides ||
          !target ||
          (entry && outlineSearch) ||
          (!point && !entry && row === root)
        )
          return;
        // A retained non-match can disappear between pointerdown and click.
        // Don't transfer the command to whichever row is active after blur.
        if (
          !point &&
          priorEditor &&
          !(entry || row.line).contains(priorEditor.field)
        )
          return;
        const line = row.line,
          view = root,
          filter = outlineSearch,
          route = location.href;
        const preview =
          entry && mirrorPath(row.id, +entry.dataset.previewSlot, source);
        slides.bullet(
          target,
          () =>
            root === view &&
            currentPage() === Number(tree.dataset.root) &&
            location.href === route &&
            outlineSearch === filter &&
            tree.hasAttribute("data-filtered") === !!filter &&
            activeRow() === row &&
            row.line === line &&
            visible[row.slot] === row &&
            (entry
              ? activePreview === entry &&
                line.contains(entry) &&
                preview.at(-1) === target.id &&
                mirrorSlot(row.id, preview) === +entry.dataset.previewSlot
              : !line.contains(activePreview)),
          point ? bulletActions : undefined,
        );
      }
      const editor = commands.get(entry || row?.line);
      bulletActions.replaceChildren();
      bulletActions.hidden = !row;
      pageLock?.remove();
      // Keep the two display switches above long lists of row actions.
      // The row menu itself only shows direct children of More.
      if (point) modes.before(bulletActions);
      else if (!root && !spotlight.enabled)
        spotlight.toggle.after(bulletActions);
      else (pageFocus || modes).after(bulletActions);
      if (!point && root) {
        pageLock = offerLock(root, true);
        if (pageLock) bulletActions.before(pageLock);
      }
      const attachment = editor?.attachment?.();
      if (entry) {
        const body = entry.querySelector("[data-preview-key]");
        const target = byId.get(+body.dataset.previewKey);
        add(bulletActions, "small", shortTitle(target)).dir = "auto";
        const occurrence = byId.get(+entry.dataset.occurrence);
        offerPresentation(occurrence, target.id);
        offerFocus(occurrence);
        offerLock(occurrence, false, entry);
        if (attachment)
          button(bulletActions, "Attach file…", attachment).ariaHasPopup =
            "dialog";
        if (editor && !storage.stale)
          button(bulletActions, "Link to note", editor.link);
        if (!storage.stale && reference(target))
          button(bulletActions, "Copy note link", () => copyLink(target));
        offerMarkdown(target, entry);
        if (editor?.toggle)
          button(
            bulletActions,
            target.done ? "Reopen" : "Complete",
            editor.toggle,
          );
        if (editor)
          button(bulletActions, "Insert line break", editor.breakLine);
        button(bulletActions, "Open source", () => zoom(target, row));
      } else if (row) {
        add(bulletActions, "small", shortTitle(row)).dir = "auto";
        if (point || !priorEditor || row.line.contains(priorEditor.field)) {
          const revision = storage.edits;
          for (const [id, mirror, label] of placements(row)) {
            const item = button(
              bulletActions,
              "",
              (event) =>
                placeToday(
                  row,
                  mirror,
                  event,
                  more,
                  () => item.isConnected && revision === storage.edits,
                ),
              label,
            );
            item.dataset.toToday = "";
            const text = add(item, "span", label);
            const hint = add(
              text,
              "small",
              mirror
                ? "Keep it here and edit it in both places"
                : "Move this bullet and its children",
            );
            hint.id = "todayHint" + id;
            item.setAttribute("aria-describedby", hint.id);
          }
          if (canSelect(row)) {
            const current = selectionSnapshot(row, revision);
            const item = button(bulletActions, "Select bullets…", (event) => {
              if (
                !trustedActivation(event) ||
                !more.open ||
                !item.isConnected ||
                !current() ||
                !canSelect(row)
              )
                return;
              more.close();
              selectBullets(row, current);
            });
            item.dataset.selectBullets = "";
            item.ariaHasPopup = "dialog";
          }
        }
        offerPresentation(row);
        offerFocus(row);
        if (point || row !== root) offerLock(row);
        if (attachment)
          button(bulletActions, "Attach file…", attachment).ariaHasPopup =
            "dialog";
        if (editor && !storage.stale)
          button(bulletActions, "Link to note", editor.link);
        if (!storage.stale && reference(row))
          button(bulletActions, "Copy note link", () => copyLink(row));
        offerMarkdown(row);
        // A protected occurrence can still anchor an insertion in an editable list.
        if (row !== root && w.blood_ios_can_insert(book, row.id, 2) === row.id)
          button(bulletActions, "Add below", () => structure(row, 2));
        if (movable(row)) {
          if (w.blood_ios_can_insert(book, row.id, 3) === row.id)
            button(bulletActions, "Add child", () => structure(row, 3));
          const field = row.line.querySelector(rowEditor);
          for (const [action, label, keys] of [
            [4, "Indent", "Tab"],
            [5, "Outdent", "Shift+Tab"],
          ]) {
            if (field && structure(row, action, field, false))
              button(bulletActions, label, () =>
                structure(row, action, field),
              ).ariaKeyShortcuts = keys;
          }
        }
        positionActions(
          bulletActions,
          row,
          adjacent(row, false),
          adjacent(row, true),
        );
        if (movable(row, true)) moveAction(bulletActions, row);
        // A mirror reads its source, even when the selected place is locked.
        if (
          localOutline() &&
          !storage.stale &&
          w.blood_ios_mirror &&
          w.blood_ios_mirror_destinations
        )
          button(bulletActions, "Mirror to…", () =>
            chooseMove(row, true),
          ).ariaHasPopup = "dialog";
        if (point || !priorEditor || priorEditor.field === editor?.field)
          editor?.displayAs?.();
        if (editor?.turnInto) {
          const turn = button(bulletActions, "Turn into", editor.turnInto);
          turn.className = "turnInto";
          turn.ariaHasPopup = "dialog";
        }
        if (editor?.toggle && !row.line.querySelector(":scope > .taskCheck"))
          button(
            bulletActions,
            row.line.hasAttribute("data-completed") ? "Reopen" : "Complete",
            editor.toggle,
          );
        if (editor)
          button(bulletActions, "Insert line break", editor.breakLine);
        const saved = bookmarked(row);
        const mark = button(
          bulletActions,
          saved ? "Remove bookmark" : "Bookmark",
          () => {
            if (mark.isConnected && !$("dialog[open]"))
              toggleBookmark(row, saved);
          },
        );
        const mirror = !!w.blood_ios_mirror_source(book, row.id);
        if (mirror && localOutline())
          button(bulletActions, "Open source", () => zoom(row, row));
        if (point && !mirror && row !== root) {
          button(bulletActions, "Zoom in", () => zoom(row, row));
          const branch = row.line.querySelector(":scope > .branch");
          if (branch && canFold(row)) {
            const label = branch.ariaLabel;
            button(bulletActions, label, () => {
              if (branch.isConnected && branch.ariaLabel === label)
                branch.click();
            });
          }
        }
        if (
          editor &&
          row !== root &&
          (movable(row) || mirror) &&
          localOutline()
        ) {
          const revision = storage.edits,
            view = root;
          const immediate = mirror && !saved;
          const remove = button(
            bulletActions,
            immediate
              ? "Remove this mirror"
              : mirror
                ? "Remove this mirror…"
                : "Delete…",
            () => {
              if (!more.open || !remove.isConnected) return;
              if (!immediate) more.close();
              removeBranch(row, view, revision, immediate ? remove : null);
            },
          );
          remove.className = "deleteBranch";
          if (!immediate) remove.ariaHasPopup = "dialog";
        }
      }
    }
    if (point && bulletActions) {
      const buttons = new Map(
        Array.from(
          bulletActions.querySelectorAll(":scope > button"),
          (item) => [item.ariaLabel, item],
        ),
      );
      for (const [label, glyph] of Object.entries(rowGlyphs)) {
        const item = buttons.get(label);
        if (!item) continue;
        if (glyph) item.insertAdjacentHTML("afterbegin", glyphs[glyph]);
        bulletActions.append(item);
      }
    }
    more.style.removeProperty("--y");
    more.style.setProperty(
      "--right",
      Math.max(8, innerWidth - actions.getBoundingClientRect().right) + "px",
    );
    // A context click or a long press can open the sheet before pointerup.
    // Only a new press outside the dialog should dismiss it.
    more.setAttribute("closedby", point && !keyboard ? "closerequest" : "any");
    more.showModal();
    if (point && !keyboard) more.focus({ preventScroll: true });
    more.scrollTop = 0;
    actionHints();
    if (point) {
      const x = point.right ? point.right - more.offsetWidth : point.x;
      const below = point.bottom ?? point.y;
      const y =
        below + 4 + more.offsetHeight <= innerHeight - 8 ||
        innerHeight - below >= point.y
          ? below + 4
          : point.y - more.offsetHeight - 4;
      more.style.setProperty(
        "--right",
        Math.max(8, innerWidth - Math.max(8, x) - more.offsetWidth) + "px",
      );
      more.style.setProperty(
        "--y",
        Math.max(8, Math.min(innerHeight - more.offsetHeight - 8, y)) + "px",
      );
    }
  }
  if (controls)
    tree.addEventListener("contextmenu", (e) => {
      const line = e.target.closest(".line");
      // Keep the system clipboard and spelling menu for a text selection.
      if (
        !line ||
        composing ||
        e.defaultPrevented ||
        e.shiftKey ||
        e.pointerType === "touch" ||
        e.target.closest("a,.preview,.mirrorPreview") ||
        !getSelection().isCollapsed ||
        byId.get(+line.dataset.id)?.line !== line
      )
        return;
      e.preventDefault();
      if (line.ariaCurrent !== "true" || line.contains(activePreview))
        line.querySelector(".bullet").focus({ preventScroll: true });
      if (activeRow()?.line === line)
        showActions({ x: e.clientX, y: e.clientY });
    });
  // Phones have no row button. As in the native host, a stationary touch on
  // the bullet dot opens that row's actions while a tap still zooms. Movement,
  // scrolling, another finger or a dialog cancels the hold; text selection on
  // the row itself stays the browser's own gesture.
  if (controls) {
    let hold, heldBullet;
    const cancelHold = () => {
      if (!hold) return;
      clearTimeout(hold.timer);
      hold = null;
    };
    function showHeldActions(holding) {
      if (hold !== holding) return;
      const { bullet, line, id } = holding,
        row = byId.get(id);
      if (
        composing ||
        $("dialog[open]") ||
        row?.line !== line ||
        !line.isConnected ||
        visible[row.slot] !== row
      )
        return cancelHold();
      rememberEditor();
      if (line.ariaCurrent !== "true" || line.contains(activePreview))
        bullet.focus({ preventScroll: true });
      if (activeRow()?.line !== line) return cancelHold();
      heldBullet = bullet;
      const { x, y, bottom } = bullet.getBoundingClientRect();
      showActions({ x, y, bottom });
    }
    more.addEventListener(
      "pointerdown",
      () => more.setAttribute("closedby", "any"),
      true,
    );
    tree.addEventListener(
      "pointerdown",
      (e) => {
        cancelHold();
        heldBullet = null;
        if (
          !e.isPrimary ||
          e.pointerType !== "touch" ||
          composing ||
          $("dialog[open]")
        )
          return;
        const bullet = e.target.closest(".line > .bullet"),
          line = bullet?.closest(".line"),
          id = line && +line.dataset.id,
          row = line && byId.get(id);
        if (!bullet || !row || row.line !== line || visible[row.slot] !== row)
          return;
        const held = {
          bullet,
          line,
          id,
          x: e.clientX,
          y: e.clientY,
          pointer: e.pointerId,
          timer: setTimeout(() => showHeldActions(held), 450),
        };
        hold = held;
      },
      true,
    );
    tree.addEventListener("pointermove", (e) => {
      if (
        hold &&
        !heldBullet &&
        e.pointerId === hold.pointer &&
        Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10
      )
        cancelHold();
    });
    tree.addEventListener("pointercancel", cancelHold);
    tree.addEventListener("pointerup", cancelHold);
    tree.addEventListener("touchend", (e) => {
      if (heldBullet?.contains(e.target) && e.cancelable) e.preventDefault();
    });
    main.addEventListener(
      "scroll",
      () => {
        if (!heldBullet) cancelHold();
      },
      { passive: true },
    );
    tree.addEventListener(
      "click",
      (e) => {
        if (!heldBullet?.contains(e.target) || !e.detail) return;
        e.preventDefault();
        e.stopPropagation();
        heldBullet = null;
      },
      true,
    );
    tree.addEventListener(
      "contextmenu",
      (e) => {
        const bullet = e.target.closest(".line > .bullet");
        if (!bullet) return;
        if (bullet === heldBullet) {
          e.preventDefault();
          e.stopImmediatePropagation();
        } else if (hold && bullet.closest(".line") === hold.line) {
          // Android raises its context menu as the hold itself fires.
          e.preventDefault();
          e.stopImmediatePropagation();
          clearTimeout(hold.timer);
          showHeldActions(hold);
        }
      },
      true,
    );
  }
  open.ariaHasPopup = "dialog";
  const searchBar = add(header, "section");
  searchBar.id = "snapshotSearch";
  searchBar.hidden = true;
  const returnToFind = button(
    searchBar,
    "Back to search ·",
    null,
    "Back to search",
  );
  returnToFind.id = "backToSearch";
  returnToFind.ariaHasPopup = "dialog";
  returnToFind.insertAdjacentHTML(
    "afterbegin",
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 6S9 10.42 9 12S15 18 15 18"/></svg>',
  );
  const searchLabel = add(returnToFind, "span");
  searchLabel.className = "words";
  searchLabel.dir = "auto";
  button(
    searchBar,
    "",
    () => {
      searchBar.hidden = true;
      find.focus({ preventScroll: true });
    },
    "Dismiss search",
  ).innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6L6 18M6 6L18 18"/></svg>';
  let lastSearch;
  const trash = button(more, "Trash…", openTrash);
  trash.ariaHasPopup = "dialog";
  const transferHost = {
    add,
    button,
    storage,
    busy: () => composing,
    localOutline,
    // Saved Home exports its own scope, never a linked lab copy or another
    // local outline's page. Empty dates report a negative root on purpose.
    savedHome: homeOutline && controls,
    root: () => pageRoot() ?? 0,
    row: (id) => {
      const target = byId.get(id);
      return (
        target && {
          ...target,
          value: rowText(target.index, true)?.trim() || "",
        }
      );
    },
    rows: () => rows,
    out: ptr,
    // More takes focus before it opens. Use the selection captured on its
    // pointerdown so selected text still refuses the export.
    positionInView: () =>
      priorEditor?.field.isConnected ? priorEditor.range : { a: 0, b: 0 },
    hasTextSelection: () => false,
    opmlBlocked: () =>
      outlineSearch
        ? "Clear the outline filter first."
        : calendarView?.hasDraft
          ? "Save or clear your daily entry first."
          : "",
    // Blood owns the staged save and history step. Reindex its appended
    // branch, keep the host UUIDs for Undo and Redo, then open it.
    captured() {
      const inserted = [];
      indexRows(null, inserted);
      if (!inserted.length) return;
      const uuid = new Map();
      for (const added of inserted) {
        added.uuid = physical(added.id);
        uuid.set(added.id, added.uuid);
      }
      remember({ size: uuid.size, uuid });
      finishStructure(inserted[0].id, null);
    },
    visit(id) {
      const target = byId.get(id);
      if (target) zoom(target, activeRow() || rows[0]);
    },
    restoreCaret: resume,
  };
  const currentPage = () => pageRoot() ?? 0;
  function notify(message, success) {
    toastTimer = markdownNotice(toast, toastTimer, message, success);
  }
  const markdown = markdownAction(
    w,
    book,
    more,
    transferHost,
    currentPage,
    notify,
  );
  transfer(w, book, transferHost, more);
  more.prepend(modes);
  let spotlight, folds;
  if (markdown || controls) {
    if (markdown) {
      folds = foldActions(
        w,
        book,
        more,
        transferHost,
        currentPage,
        notify,
        resume,
        refreshFolds,
      );
      modes.before(markdown.item, ...(folds?.items ?? []));
    }
    if (controls) {
      spotlight = installSpotlight(modes, button, transferHost.busy, resume);
      modes.prepend(completedToggle);
    }
    // Capture the physical editor before More takes focus. A source and its
    // mirror can have different selections. Keyboard use returns to More.
    open.onpointerdown = (event) => {
      if (composing) return event.preventDefault();
      rememberEditor();
    };
    markdown?.item.addEventListener("click", resume);
  }
  function resume() {
    if (!priorEditor?.field.isConnected || composing) return;
    const { field, range } = priorEditor;
    field.focus({ preventScroll: true });
    place(field, range);
  }
  function startPage() {
    if (spotlight) spotlight.start();
    else main.scrollTop = 0;
  }
  more.append($("#localStrip>button"));
  button(more, "Close", () => more.close());
  more.addEventListener(
    "click",
    (e) => {
      if (!more.open) e.stopImmediatePropagation();
      else if (
        e.target.closest(
          "button:not(.deleteBranch,[data-fold-view],[data-present],[data-to-today],[data-select-bullets])",
        )
      )
        more.close();
    },
    true,
  );

  function refreshFolds(collapsed, changed, prior) {
    const selection = prior || priorEditor;
    const active = byId.get(selection?.id) || activeRow();
    // Only fold flags change. Keep physical identities and the measured
    // window; even a no-op Collapse must retire temporary reveals in scope.
    if (changed) w.blood_ios_index(book, indexPtr, count * 4);
    const index = new Uint32Array(w.memory.buffer, indexPtr, count * 4);
    for (let i = root ? root.index + 1 : 0; i < (root?.end ?? count); i++) {
      if (changed) rows[i].folded = !!index[i * 4 + 2];
      rows[i].revealed = false;
    }
    project();
    let target = active;
    while (target && target.slot === undefined) target = target.parent;
    activate((target || visible[0] || rows[0]).id);
    // Preview panels are not physical branches. Keep their open state, but
    // re-project descendant folds and resolve the exact path, never its old slot.
    const { preview, source, range } = selection || {};
    const slot = preview && mirrorSlot(active.id, preview);
    if (slot && slot > (active.previewLimit || 5)) active.previewLimit = slot;
    if (changed)
      for (const panel of tree.querySelectorAll(".mirrorPreview"))
        drawPreview(panel, byId.get(+panel.closest(".line").dataset.id));
    if (!selection) return;
    const field =
      target === active &&
      (preview
        ? active.line
            .querySelector(
              `[data-preview-slot="${slot}"] [data-preview-key="${source}"]`,
            )
            ?.querySelector(editorSelector)
        : active.line.querySelector(rowEditor));
    if (!field) {
      open.focus({ preventScroll: true });
      return collapsed ? selection : null;
    }
    field.focus({ preventScroll: true });
    place(field, range);
    revealWhenMeasured(field, () => field.scrollIntoView({ block: "nearest" }));
  }

  // Only plain NodeSchema copies and the Expedition seed have an unfiltered
  // preorder. Unknown parameters must not opt another view into deletion.
  function localOutline(allowEmptyDate = false) {
    const params = new URLSearchParams(location.search);
    for (const id of ["daily", "bible", "focus", "embeds"]) {
      if (
        locked(id) &&
        params.getAll(id).length === 1 &&
        params.get(id) === "off"
      )
        params.delete(id);
    }
    return (
      controls &&
      (storage.copy || sample || homeOutline) &&
      storage.book === book &&
      storage.textOnly &&
      (!tree.hidden || (allowEmptyDate && emptyDay)) &&
      !location.hash &&
      params.size ===
        2 + Number(sample || homeOutline) + Number(!!storage.copy) &&
      params.has("expedition") === sample &&
      params.has("home") === homeOutline &&
      params.has("pilot") &&
      params.has("local") &&
      params.get("copy") === storage.copy &&
      !labCopy()
    );
  }
  function lockReady() {
    // Changing a lock remounts every visible editor, not just its owner.
    return (
      !composing &&
      !storage.readonly &&
      !storage.ordered &&
      !storage.stale &&
      localOutline() &&
      !calendarView?.blocked() &&
      [...tree.querySelectorAll(editorSelector)].every(
        (field) => valueOf(field) === field.parentNode.dataset.value,
      )
    );
  }
  function offerLock(target, page = false, entry = null) {
    const command = lockCommand(target, page, entry);
    if (!command) return;
    const item = button(
      page ? more : bulletActions,
      command.verb + (page ? " this page…" : " branch…"),
      () => {
        if (item.isConnected) command.run();
      },
    );
    item.ariaHasPopup = "dialog";
    return item;
  }
  function lockCommand(target, page, entry) {
    if (
      !target ||
      !w.blood_ios_lock_action ||
      !w.blood_ios_set_locked ||
      storage.stale ||
      !localOutline()
    )
      return;
    const action = w.blood_ios_lock_action(book, target.id);
    if (action !== 1 && action !== 2) return;
    const lock = action === 1,
      verb = lock ? "Lock" : "Unlock";
    const revision = storage.edits,
      view = root,
      selected = activeRow();
    const source = w.blood_ios_mirror_source(book, target.id) || target.id;
    const anchor = entry ? selected : target;
    const preview =
      entry && mirrorPath(anchor.id, +entry.dataset.previewSlot, source);
    if (entry && !preview.length) return;
    const field = entry
      ? entry.querySelector(editorSelector)
      : target.line?.querySelector(rowEditor);
    const selection = field && rangeOf(field);
    function run() {
      if ($("dialog[open]") || !lockReady()) return;
      const { dialog, details, problem, footer, cancel } = sheet(
        host,
        verb + " this " + (page ? "page" : "branch") + "?",
      );
      const title = add(
        add(details, "p"),
        "strong",
        document.documentElement.classList.contains("scribble")
          ? "Hidden note"
          : shortTitle(target),
      );
      title.dir = "auto";
      title.className = "words filename";
      const outside = lock && w.blood_ios_lock_reach(book, target.id);
      const detail = add(
        details,
        "p",
        lock
          ? "This branch becomes read-only, including hidden bullets."
          : "This removes the lock from the original and all its mirrors in this copy. Children with their own locks stay protected.",
      );
      if (outside)
        detail.append(
          ` This also locks ${outside} ${outside === 1 ? "bullet" : "bullets"} outside this branch through mirrors in this copy.`,
        );
      const confirm = button(footer, verb, async () => {
        if (!dialog.open || confirm.disabled) return;
        confirm.disabled = true;
        const changed =
          "The saved outline changed. Reload before changing the lock.";
        function refuse(message) {
          confirm.remove();
          detail.remove();
          problem.textContent = message;
          if (
            message === changed &&
            storage.edits === revision &&
            lockReady()
          ) {
            button(footer, "Reload", () => {
              if (storage.edits === revision && lockReady()) location.reload();
              else
                problem.textContent =
                  "Keep this tab open and check your edits before reloading.";
            });
          }
          cancel.textContent = cancel.ariaLabel = "Close";
          cancel.focus();
          problem.scrollIntoView({ block: "nearest" });
        }
        try {
          await storage.checkRevision(revision, changed);
        } catch (error) {
          if (dialog.open) refuse(error.message);
          return;
        }
        if (!dialog.open) return;
        if (
          !lockReady() ||
          storage.edits !== revision ||
          root !== view ||
          byId.get(target.id) !== target ||
          activeRow() !== selected ||
          visible[anchor.slot] !== anchor ||
          (entry &&
            (!anchor.line?.contains(entry) ||
              mirrorSlot(anchor.id, preview) !== +entry.dataset.previewSlot)) ||
          w.blood_ios_lock_action(book, target.id) !== action
        )
          return refuse(
            "The outline or selection changed. Open the menu again.",
          );
        if (!w.blood_ios_set_locked(book, target.id, lock))
          return refuse("Couldn’t change the lock. Nothing changed.");
        storage.save();
        dialog.close();
        // A lock can reach other branches through a mirror. Rebuild all row
        // policies, retaining the exact occurrence for focus and history.
        const hint = { lock: true, id: anchor.id, source, preview, selection };
        remember(hint);
        indexRows();
        finishStructure(anchor.id, selection || {}, null, hint);
      });
      confirm.className = "primary";
      dialog.showModal();
    }
    return { lock, verb, run };
  }
  function removeBranch(row, view, revision, immediate) {
    const field = row.line?.querySelector(rowEditor);
    if (!field || composing || $("dialog[open]") !== (immediate ? more : null))
      return;
    const prior = rangeOf(field);
    const mirror = !!w.blood_ios_mirror_source(book, row.id);
    const mirrorParent =
      mirror && (row.parent ? shortTitle(row.parent) : "Home");
    const n = row.end - row.index,
      label = mirror
        ? "Remove this mirror"
        : `Delete ${n} bullet${n === 1 ? "" : "s"}`;
    // Keep More modal during the revision check: dismissing or rebuilding it
    // cancels this intent, even if the next menu targets the same occurrence.
    const prompt = immediate ? null : sheet(host, label + "?");
    const pending = () =>
      immediate ? more.open && immediate.isConnected : prompt.dialog.open;
    if (prompt) {
      prompt.details.textContent = "Checking this branch…";
      prompt.dialog.showModal();
    }
    let confirm = immediate;
    function refused(message, references) {
      if (immediate) more.close();
      const { dialog, details, problem, cancel, footer } =
        prompt || sheet(host, "Can’t remove this mirror");
      if (prompt) confirm?.remove();
      if (mirror)
        dialog.querySelector("h2").textContent = dialog.ariaLabel =
          "Can’t remove this mirror";
      cancel.textContent = cancel.ariaLabel = "Close";
      details.replaceChildren();
      const description = add(
        problem,
        "span",
        (mirror ? "Nothing removed. " : "Nothing deleted. ") + message,
      );
      description.id = "removalProblem";
      dialog.setAttribute("aria-describedby", description.id);
      if (references) {
        const show = button(footer, "Show references", async () => {
          if (!dialog.open || show.disabled || !show.isConnected) return;
          show.disabled = true;
          let reason;
          try {
            await storage.checkRevision(revision);
          } catch (error) {
            reason = error.message;
          }
          if (!dialog.open || !show.isConnected) return;
          if (
            reason ||
            !localOutline() ||
            composing ||
            root !== view ||
            byId.get(row.id) !== row ||
            activeRow() !== row ||
            !field.isConnected
          ) {
            show.remove();
            cancel.focus();
            description.textContent =
              "Nothing removed. " +
              (reason ||
                "The outline or selection changed. Open the menu again.");
            return;
          }
          dialog.close();
          openBacklinks({ mirror: row.id });
        });
        show.ariaHasPopup = "dialog";
      }
      if (immediate) dialog.showModal();
      cancel.focus();
    }
    async function attempt(commit) {
      if (!pending() || confirm?.disabled) return;
      if (commit) confirm.disabled = true;
      try {
        await storage.checkRevision(revision);
      } catch (error) {
        if (pending()) refused(error.message);
        return;
      }
      if (!pending()) return;
      if (
        !localOutline() ||
        composing ||
        root !== view ||
        activeRow() !== row ||
        visible[row.slot] !== row ||
        (immediate && (!mirror || bookmarked(row))) ||
        !field.isConnected ||
        valueOf(field) !== field.parentNode.dataset.value ||
        storage.edits !== revision ||
        rangeOf(field).a !== prior.a ||
        rangeOf(field).b !== prior.b
      ) {
        refused("The outline or selection changed. Open the menu again.");
        return;
      }
      const pos = ptr + 32768;
      new Uint32Array(w.memory.buffer, pos, 4).set([prior.a, prior.b, 0, 0]);
      const key = w.blood_ios_delete(
        book,
        row.id,
        view?.id || 0,
        commit,
        pos,
        4,
      );
      if (!key) {
        if (mirror) {
          const n = mirrorReferences(row).length;
          if (n)
            return refused(
              `${n.toLocaleString()} ${n === 1 ? "note references" : "notes reference"} this mirror.`,
              true,
            );
          return refused(
            "This copy can’t safely remove the mirror. The original and other mirrors are unchanged.",
          );
        }
        const mirrors = w.blood_ios_occurrences(book, row.id) - 1;
        if (mirrors > 0) {
          prompt.dialog.querySelector("h2").textContent =
            prompt.dialog.ariaLabel = "Source in use";
          refused(
            `${mirrors === 1 ? "One mirror still uses" : mirrors + " mirrors still use"} this source.`,
          );
          const places = row.line.querySelector(".places");
          if (places)
            button(prompt.footer, "Show places", () => {
              if (
                !prompt.dialog.open ||
                composing ||
                !places.isConnected ||
                byId.get(row.id) !== row
              )
                return;
              prompt.dialog.close();
              openPlaces(places, row, row, false);
            }).ariaHasPopup = "dialog";
          return;
        }
        refused(
          "Choose a branch of fewer than 30 bullets without locks, shared items, links or protected content. At least one bullet must remain.",
        );
        return;
      }
      if (!commit) {
        const { details, footer } = prompt;
        details.replaceChildren();
        add(add(details, "p"), "strong", shortTitle(row)).dir = "auto";
        if (mirror) {
          const saved = bookmarked(row);
          const where = add(
            details,
            "p",
            saved ? "Only the bookmarked mirror in " : "Only this mirror in ",
          );
          add(where, "bdi", mirrorParent).className = "words";
          where.append(
            " moves to Trash. The original, its children and other mirrors stay where they are.",
          );
          if (saved)
            add(
              details,
              "p",
              "Restoring this mirror brings its bookmark back.",
            );
        } else {
          add(
            details,
            "p",
            n === 1
              ? "This removes the bullet from this local copy."
              : "This removes the whole branch from this local copy, including folded bullets.",
          );
          if (rows.slice(row.index, row.end).some(bookmarked))
            add(details, "p", "Bookmarks return when you restore this branch.");
        }
        add(
          details,
          "p",
          "Undo before reloading, or choose More → Trash to restore later.",
        );
        confirm = button(footer, label, () => attempt(true));
        confirm.className = "deleteBranch";
        return;
      }
      const [, , a, b] = new Uint32Array(w.memory.buffer, pos, 4);
      if (!mirror) prompt.dialog.close();
      storage.save();
      const previous = count,
        removed = indexRows();
      const step = {
        size: count - previous,
        uuid: removed,
        prior,
        removal: true,
        mirrorParent,
      };
      remember(step);
      if (!mirror) return finishStructure(key, { a, b }, removed);
      // Unmount the old field before native dialog focus restoration on iOS.
      finishStructure(key, null, removed);
      (immediate ? more : prompt.dialog).close();
      removalNotice(step);
    }
    attempt(!!immediate);
  }

  function openTrash() {
    if (composing || !localOutline() || $("dialog[open]")) return;
    const revision = storage.edits,
      view = root,
      route = location.href;
    const { dialog, details, problem, footer, cancel } = sheet(host, "Trash");
    // Each branch has its own action. Don't read the whole list as one alert.
    details.removeAttribute("role");
    dialog.removeAttribute("aria-describedby");
    details.textContent = "Checking this outline…";
    dialog.showModal();
    const selected = new Map(),
      choices = new Map();
    let pending = false,
      select,
      summary,
      together,
      offer,
      needed;
    async function checked(run) {
      if (pending || !dialog.open || problem.textContent) return;
      pending = true;
      try {
        // Drain pending saves without rotating the backup on a preview.
        await storage.checkRevision(revision);
        if (!dialog.open) return;
        if (
          !lockReady() ||
          root !== view ||
          route !== location.href ||
          storage.edits !== revision
        )
          throw Error("The outline changed. Open Trash again.");
        run();
      } catch (error) {
        if (!dialog.open) return;
        if (!details.querySelector("article")) details.replaceChildren();
        for (const button of dialog.querySelectorAll("button"))
          if (button !== cancel) button.disabled = true;
        if (summary) summary.hidden = true;
        problem.textContent = "Nothing restored. " + error.message;
        cancel.focus();
        problem.scrollIntoView({ block: "nearest" });
      } finally {
        pending = false;
      }
    }
    function restore(key, size, mode) {
      if (!reserve(count + size))
        throw Error("Not enough memory to restore this branch.");
      const result =
        mode === "parent"
          ? w.blood_ios_restore_under_parent(book, key, true)
          : w.blood_ios_restore_branch(book, key, mode === "home", true);
      if (result !== key)
        throw Error("This location is no longer available. Open Trash again.");
      restored(key, size, [key]);
    }
    function restored(key, size, keys) {
      dialog.close();
      storage.save();
      // The chosen branches (including folded rows) may come from different removals.
      const uuid = new Map();
      for (const id of keys) {
        const removed = past.findLast(
          (step) => step.removal && step.uuid.has(id),
        );
        if (removed)
          for (const [row, value] of removed.uuid) uuid.set(row, value);
      }
      const prior = activeRow()?.id;
      indexRows(uuid);
      const groupRestore = keys.length > 1 ? keys.length : undefined;
      remember({ size, uuid, restore: true, groupRestore });
      project();
      refresh();
      afterMove(byId.get(key), prior, true, undefined, groupRestore);
    }
    function group(keys, commit) {
      // Never retain shared Wasm scratch across the revision check or a title read.
      new Uint32Array(w.memory.buffer, ptr, keys.length).set(keys);
      return w.blood_ios_restore_group(book, ptr, keys.length, commit);
    }
    const adjust =
      "If a neighbor or parent is in Trash, select it too. Or restore one at a time.";
    function preview() {
      offer = null;
      together.disabled = true;
      needed.hidden = true;
      const keys = [...selected.keys()],
        size = [...selected.values()].reduce((sum, value) => sum + value, 0);
      const count = `${keys.length} selected · ${size} bullet${size === 1 ? "" : "s"}. `;
      if (size > 29)
        summary.textContent =
          count + "Choose at most 29 bullets, including children.";
      else if (keys.length >= 2 && group(keys, 0)) {
        offer = { keys, size };
        summary.textContent = count + "Restore to original positions.";
        together.disabled = false;
      } else {
        summary.textContent =
          count +
          (keys.length < 2
            ? "Select at least two branches."
            : "Original locations unavailable. " + adjust);
        if (!keys.length) return;
        new Uint32Array(w.memory.buffer, ptr, keys.length).set(keys);
        const n =
          w.blood_ios_restore_needed(book, ptr, keys.length, flagsPtr, 29) >>>
          0;
        if (!n) return;
        if (n > 29) {
          summary.textContent =
            count +
            "With missing branches this exceeds the 29-bullet limit. Restore newer branches first.";
          return;
        }
        const extra = Array.from(new Uint32Array(w.memory.buffer, flagsPtr, n));
        // Newer removals precede this one in the list. Never check an unseen page.
        if (!extra.every((key) => choices.has(key))) return;
        summary.textContent = count + "Also select ";
        extra.slice(0, 2).forEach((key, i) => {
          if (i) summary.append(n > 2 ? ", " : " and ");
          add(summary, "bdi", prefix(choices.get(key).name, 24)).className =
            "words";
        });
        summary.append(n > 2 ? ` and ${n - 2} more.` : ".");
        needed.textContent = needed.ariaLabel =
          n === 1 ? "Select needed branch" : `Select ${n} needed branches`;
        needed.hidden = false;
        needed.onclick = (event) => {
          if (
            !trustedActivation(event) ||
            pending ||
            !dialog.open ||
            needed.hidden ||
            together.hidden
          )
            return;
          for (const key of extra) {
            const { pick, size } = choices.get(key);
            selected.set(key, size);
            pick.ariaChecked = "true";
          }
          preview();
          choices.get(extra[0]).pick.focus();
        };
      }
    }
    function restoreTogether(event) {
      if (
        !trustedActivation(event) ||
        !offer ||
        together.disabled ||
        together.hidden
      )
        return;
      const intent = offer;
      checked(() => {
        // Changing even one checkmark cancels a pending request, not just its preview.
        if (offer !== intent) return;
        const { keys, size } = intent;
        if (!reserve(count + size))
          throw Error(
            "Not enough memory. Open Trash again and select fewer branches.",
          );
        const key = group(keys, 1);
        if (!key) {
          offer = null;
          together.disabled = true;
          summary.textContent = "Nothing restored. " + adjust;
          details.querySelector("[aria-checked=true]")?.focus();
          return;
        }
        restored(key, size, keys);
      });
    }
    function trashTitle(key) {
      const info = ptr + 32768;
      if (!w.blood_ios_trash_info(book, key, ptr, 16384, info, 5)) return;
      const units = new Uint32Array(w.memory.buffer, info, 5)[0];
      if (units <= 16384)
        return (
          decode.decode(new Uint16Array(w.memory.buffer, ptr, units)).trim() ||
          "Untitled"
        );
    }
    function branch(list, key) {
      const info = ptr + 32768;
      const size = w.blood_ios_trash_info(book, key, ptr, 0, info, 5);
      const [units, flags, parent, prev, next] = new Uint32Array(
        w.memory.buffer,
        info,
        5,
      );
      if (
        !size ||
        units > 16384 ||
        w.blood_ios_trash_info(book, key, ptr, units, info, 5) !== size
      )
        throw Error("Could not read this branch.");
      const name =
        decode.decode(new Uint16Array(w.memory.buffer, ptr, units)).trim() ||
        "Untitled";
      const item = add(list, "article"),
        label = add(item, "div");
      label.id = "trash-" + key;
      const title = add(label, "strong"),
        description = add(label, "div");
      add(title, "bdi", name).className = "words";
      if (select) {
        const pick = button(item, "", (event) => {
          if (
            !trustedActivation(event) ||
            !dialog.open ||
            together.hidden ||
            pick.disabled
          )
            return;
          if (!selected.delete(key)) selected.set(key, size);
          pick.ariaChecked = String(selected.has(key));
          preview();
          pick.focus({ preventScroll: true });
          item.scrollIntoView({ block: "nearest" });
        });
        pick.role = "checkbox";
        pick.ariaChecked = "false";
        choices.set(key, { name, pick, size });
        title.id = label.id + "-title";
        description.id = label.id + "-details";
        pick.setAttribute("aria-labelledby", title.id);
        pick.setAttribute("aria-describedby", description.id);
        item.prepend(pick);
      }
      const meta = add(
        description,
        "small",
        flags & 16 ? "Mirror" : `${size} bullet${size === 1 ? "" : "s"}`,
      );
      if (flags & 1 && (!parent || byId.has(parent))) {
        meta.append(" · From ");
        if (parent)
          add(meta, "bdi", shortTitle(byId.get(parent))).className = "words";
        else meta.append("Home");
      } else if (parent) {
        const name = trashTitle(parent);
        if (name) {
          const hint = add(description, "small");
          add(hint, "bdi", name).className = "words";
          hint.append(" is also in Trash.");
        }
      }
      // A saved gap alone doesn't establish that this neighbor can reopen it.
      const required = flags & 32 ? prev : flags & 64 ? next : 0;
      const neighbor = required && trashTitle(required);
      if (neighbor) {
        const name = prefix(neighbor, 32);
        const hint = add(label, "small", flags & 128 ? "Select " : "Restore ");
        add(hint, "bdi", name).className = "words";
        hint.append(
          flags & 128
            ? " and its missing neighbors, too."
            : " first or select both branches to keep the order.",
        );
      }
      function choice(container, text, mode) {
        const action = button(container, text, () => {
          if (!together || together.hidden)
            checked(() => restore(key, size, mode));
        });
        action.setAttribute("aria-describedby", label.id);
      }
      if (flags & 2) return choice(item, "Restore", "exact");
      if (!(flags & 12))
        return add(
          label,
          "small",
          "Can’t restore here. Export separately instead.",
        );
      if (flags & 8) {
        const actions = add(item, "section");
        choice(actions, "Add to end of list", "parent");
        if (flags & 4) choice(actions, "Restore to Home", "home");
      } else {
        add(
          label,
          "small",
          (flags & 1
            ? "Original location unavailable."
            : "Original location unknown.") + " Adds to the end of Home.",
        );
        choice(item, "Restore to Home", "home");
      }
    }
    checked(() => {
      const n = w.blood_ios_trash_roots(book, 0, 0);
      details.replaceChildren();
      if (!n) {
        add(details, "p", "Trash is empty.");
        return;
      }
      if (
        !reserve(Math.ceil(n / 6)) ||
        w.blood_ios_trash_roots(book, indexPtr, n) !== n
      )
        throw Error("Could not read Trash.");
      // Copy out before any call can grow memory or reuse the index buffer.
      const keys = new Uint32Array(w.memory.buffer, indexPtr, n).slice();
      const total = w.blood_ios_trash_count(book);
      add(
        details,
        "p",
        `${n} ${n === 1 ? "branch" : "branches"} · ${total} removed bullet${total === 1 ? "" : "s"}`,
      );
      const separate = button(footer, "Export separately…", () => {
        if (
          !dialog.open ||
          pending ||
          composing ||
          !localOutline() ||
          separate.hidden
        )
          return;
        dialog.close();
        outline(transferHost, false, "removed");
      });
      separate.ariaHasPopup = "dialog";
      if (n > 1 && w.blood_ios_restore_group) {
        select = button(details, "Select branches", (event) => {
          if (
            !trustedActivation(event) ||
            !dialog.open ||
            pending ||
            select.disabled
          )
            return;
          const selecting = together.hidden;
          list.classList.toggle("selecting", selecting);
          select.textContent = select.ariaLabel = selecting
            ? "Back to list"
            : "Select branches";
          separate.hidden = selecting;
          summary.hidden = together.hidden = !selecting;
          needed.hidden = true;
          selected.clear();
          offer = null;
          if (selecting) {
            preview();
            list.querySelector("[role=checkbox]").focus();
          } else
            for (const pick of list.querySelectorAll("[aria-checked=true]"))
              pick.ariaChecked = "false";
        });
        select.className = "trashSelect";
        summary = add(footer, "span");
        footer.prepend(summary);
        summary.role = "status";
        summary.id = "trashSelection";
        summary.ariaAtomic = "true";
        needed = add(footer, "button");
        needed.hidden = true;
        needed.className = "trashSelect";
        needed.setAttribute("aria-describedby", summary.id);
        together = button(footer, "Restore together", restoreTogether);
        together.className = "primary";
        together.setAttribute("aria-describedby", summary.id);
        summary.hidden = together.hidden = true;
      }
      const list = add(details, "section");
      list.className = "trashList";
      let at = n;
      function page() {
        const start = at;
        while (at && start - at < 30) branch(list, keys[--at]);
        if (at) {
          const more = button(list, "Show more", () =>
            checked(() => {
              const last = more.previousElementSibling;
              more.remove();
              page();
              const control =
                together && !together.hidden
                  ? "[role=checkbox]"
                  : "button:not([role=checkbox])";
              last.nextElementSibling.querySelector(control)?.focus();
            }),
          );
        }
      }
      page();
    });
  }

  function chooseStyle(row, kind, apply, { group, display } = {}) {
    if (
      composing ||
      byId.get(row.id) !== row ||
      $("dialog[open]") !== (group?.owner ?? null)
    )
      return;
    const dialog = add(document.body, "dialog");
    dialog.id = "snapshotMarker";
    dialog.className = "sheet";
    dialog.ariaLabel = display ? "Display as" : "Turn into";
    dialog.setAttribute("closedby", "any");
    if (group) dialog.dataset.group = "";
    else
      dialog.style.setProperty(
        "--right",
        more.style.getPropertyValue("--right"),
      );
    if (group || display) sheetDismissal(dialog, () => dialog.close());
    if (display) dialog.dataset.display = "";
    const field = !group && row.line.querySelector(rowEditor),
      prior = field && rangeOf(field);
    dialog.onclose = () => {
      dialog.remove();
      if (
        !dialog.returnValue &&
        field?.isConnected &&
        !composing &&
        !$("dialog[open]") &&
        activeRow() === row
      ) {
        field.focus({ preventScroll: true });
        place(field, prior);
      }
    };
    const header = add(dialog, "header");
    add(header, "strong", dialog.ariaLabel);
    button(header, "Cancel", () => dialog.close());
    if (group) {
      const help = add(dialog, "small", `${group.count} selected.`);
      if (
        group.distinct !== group.count ||
        group.offers.some((plan) => plan.details & 1)
      )
        help.append(" Mirrors update together and count once.");
      help.id = "formatHelp";
      dialog.setAttribute("aria-describedby", help.id);
    } else add(dialog, "small", shortTitle(row)).dir = "auto";
    if (display && (display.places > 1 || display.customTitle)) {
      const hint = [];
      if (display.places > 1)
        hint.push(`Changes all ${display.places} places.`);
      if (display.customTitle)
        hint.push(
          "Plain URL and Embed replace the link title. Undo brings it back.",
        );
      add(dialog, "small", hint.join(" ")).id = "displayHelp";
      dialog.setAttribute("aria-describedby", "displayHelp");
    }
    const names = display
      ? ["Plain URL", "Link title", "Embed"]
      : markerNames.slice(group ? 1 : 0);
    const choices = names.map((label, index) => {
      const action = index + (group ? 2 : 1);
      const item = button(dialog, label, (event) => {
        if (!dialog.open) return;
        if (group) return apply(action, event);
        if (display) return apply(action, event, dialog);
        dialog.close("apply");
        apply(action);
      });
      if (group) {
        const plan = group.offers[index];
        item.disabled =
          plan.action !== action || !plan.changed || !!(plan.details & 8);
        const summary = [];
        if (plan.details & 8) summary.push("Not enough space");
        else {
          if (plan.changed)
            summary.push(
              `Change ${plan.changed}` + (plan.details & 1 ? " + mirrors" : ""),
            );
          if (plan.details & 2) {
            const same = group.distinct - plan.changed - plan.skipped;
            const style =
              index === 2
                ? "numbered"
                : same === 1
                  ? `a ${label.toLowerCase()}`
                  : `${label.toLowerCase()}s`;
            summary.push(`${same} already ${style}`);
          }
          if (plan.skipped)
            summary.push(
              `Skip ${plan.skipped} ${plan.details & 4 ? "protected" : "locked"}`,
            );
        }
        const counts = add(item, "span", summary.join(" · "));
        counts.id = "formatCounts" + action;
        item.setAttribute("aria-describedby", counts.id);
      } else {
        item.ariaPressed = String(kind === action);
        if (display) item.disabled = kind === action;
        else item.autofocus = kind === action;
      }
      if (!display) item.dataset.example = ["•", "☐", "¶", "1."][action - 1];
      item.onkeydown = (e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const enabled = choices.filter((choice) => !choice.disabled);
        enabled[
          (enabled.indexOf(item) +
            (e.key === "ArrowDown" ? 1 : -1) +
            enabled.length) %
            enabled.length
        ].focus();
      };
      return item;
    });
    if (group || display)
      choices.find((item) => !item.disabled)?.setAttribute("autofocus", "");
    dialog.showModal();
    return dialog;
  }

  const append = controls && button(main, "", () => {});
  if (append) {
    append.id = "snapshotAppend";
    append.ariaLabel = "Add bullet";
    append.title = "Add bullet";
    tree.after(append);
  }
  const destination = add(main, "div");
  destination.id = "snapshotDestination";
  destination.hidden = true;
  header.after(destination);
  let outlineSearch,
    tagQuery = "";
  const filterStrip = add(header, "section");
  filterStrip.id = "outlineFilter";
  filterStrip.hidden = true;
  const editQuery = button(filterStrip, "", null, "Edit query");
  if (find)
    for (const trigger of [find, returnToFind, editQuery]) {
      // Pointer focus can leave the editor before click, particularly on WebKit.
      // Never use the highlighted (last visited) row as a fallback at Home.
      let captured;
      trigger.onpointerdown = (e) => {
        if (composing) return e.preventDefault();
        captured = captureFindTarget();
      };
      trigger.onpointercancel = () => {
        captured = undefined;
      };
      trigger.onclick = (e) => {
        const target = e.detail ? captured : undefined;
        captured = undefined;
        openFind(
          trigger,
          trigger === returnToFind ? lastSearch : null,
          null,
          target,
        );
      };
    }
  editQuery.ariaHasPopup = "dialog";
  // Hugeicons Free FilterIcon. Only the static icon is markup, never the query.
  editQuery.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8.86 12.51C6.37 10.65 4.6 8.6 3.63 7.45C3.33 7.09 3.23 6.83 3.17 6.37C2.97 4.8 2.87 4.01 3.33 3.51C3.79 3 4.6 3 6.23 3H17.77C19.4 3 20.21 3 20.67 3.51C21.13 4.01 21.03 4.8 20.83 6.37C20.77 6.83 20.67 7.09 20.37 7.45C19.4 8.6 17.63 10.65 15.13 12.51C14.91 12.68 14.76 12.96 14.73 13.26C14.48 15.99 14.26 17.49 14.11 18.24C13.89 19.47 12.15 20.2 11.23 20.86C10.67 21.25 10 20.78 9.93 20.18C9.8 19.03 9.54 16.69 9.26 13.26C9.23 12.95 9.08 12.68 8.86 12.51Z"/></svg>';
  add(editQuery, "span", "Edit");
  const queryLabel = add(editQuery, "bdi");
  queryLabel.className = "words";
  const filterScope = add(editQuery, "small", "in ");
  const scopeLabel = add(filterScope, "bdi");
  const matchCount = add(filterStrip, "output");
  matchCount.ariaLabel = "Direct matches";
  matchCount.ariaLive = "polite";
  const showHidden = button(filterStrip, "Show completed", () => {
    setCompleted(true);
    if (showing) editQuery.focus({ preventScroll: true });
  });
  showHidden.className = "showHidden";
  showHidden.title = showHidden.ariaDescription =
    "Turns on Show completed in More, even after you clear the filter.";
  const filterColor = button(filterStrip, "Tag color", () => {
    const target = tagTarget(filterColor);
    if (target) pickTagColor(target);
  });
  filterColor.id = "filterTagColor";
  filterColor.ariaHasPopup = "dialog";
  filterColor.hidden = true;
  const queryLimit = 512;
  function describeQuery(query) {
    editQuery.title = editQuery.ariaDescription =
      document.documentElement.classList.contains("scribble")
        ? "Hidden search"
        : `${query} in ${scopeLabel.textContent}`;
  }
  const saved =
    portableMarks && w.blood_ios_saved_match
      ? savedFilters(
          host,
          filterStrip,
          queryLimit,
          (text, { name, query }) => {
            // Three non-overlapping 512-unit slices of the synchronous row scratch.
            const namePtr = ptr + queryLimit * 2,
              queryPtr = namePtr + queryLimit * 2;
            writeSource(text);
            writeSource(name, namePtr);
            writeSource(query, queryPtr);
            return (
              w.blood_ios_saved_match(
                ptr,
                text.length,
                namePtr,
                name.length,
                queryPtr,
                query.length,
              ) === 1
            );
          },
          (label, query) => {
            queryLabel.textContent = label;
            describeQuery(query);
          },
          (message) => {
            if (!message) {
              toast.hidden = true;
              return;
            }
            toast.replaceChildren();
            add(toast, "span", message).className = "savedNotice";
            toast.hidden = false;
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => (toast.hidden = true), 3000);
          },
        )
      : null;
  button(
    filterStrip,
    "Clear",
    (e) => clearOutline(!e.detail),
    "Clear outline filter",
  );
  filterStrip.onkeydown = (e) => {
    if (e.key === "Escape") clearOutline();
  };
  const noMatches = add(main, "section");
  noMatches.id = "outlineEmpty";
  noMatches.hidden = true;
  const emptyLabel = add(noMatches, "p");
  emptyLabel.role = "status";
  const recoverCompleted = button(noMatches, "Show completed", () =>
    setCompleted(true),
  );
  const recoverCount = add(recoverCompleted, "small");
  const everywhere = button(noMatches, "Show results in Home", (e) => {
    if (root && outlineSearch && !composing)
      showInOutline({ ...outlineSearch, all: true }, e);
  });
  const homeCount = add(everywhere, "small");
  const alternatives = add(noMatches, "div");
  tree.after(noMatches);
  const picker = linkPicker(
    w,
    book,
    host,
    flagsPtr,
    (id) => byId.has(id) && title(byId.get(id)),
  );
  if (append) picker.icon(append, "add");
  if (home) picker.icon(open, "more");
  const backlinkBar = document.createElement("div");
  backlinkBar.id = "backlinkBar";
  const backlinkButton = button(backlinkBar, "", () => openBacklinks());
  backlinkButton.ariaHasPopup = "dialog";
  picker.icon(backlinkButton, "link");
  const backlinkLabel = add(backlinkButton, "span");
  const backToLinks = button(header, "Back to ", () => goBack());
  backToLinks.id = "backToLinks";
  backToLinks.hidden = true;
  backToLinks.removeAttribute("aria-label");
  const returnTitle = add(backToLinks, "span");
  returnTitle.dir = "auto";
  let sources = [],
    pendingLinks;
  const collapsed = (row) =>
    row !== root && controls && row.folded && !row.revealed;
  function layout(row) {
    const depth = root ? Math.max(0, row.depth - root.depth - 1) : row.depth;
    row.line.toggleAttribute("data-title", row === root);
    row.line.toggleAttribute(
      "data-context",
      row !== root && row.projection === 1,
    );
    const direct = row.projection === 3;
    if (row.line.hasAttribute("data-direct") !== direct) {
      row.line.toggleAttribute("data-direct", direct);
      row.line.role = direct ? "group" : null;
      row.line.ariaLabel = direct ? "Direct match" : null;
    }
    // A status outside the editable text can't shift its UTF-16 offsets.
    // Keep the same live region (and text node) through subsequent input.
    const retained = row.line.querySelector(".retained");
    if (retained) {
      const message =
        row.projection === 4
          ? "No longer matches. Hides when you finish editing."
          : "";
      if (retained.textContent !== message) retained.textContent = message;
    }
    if (row === root) calendarView?.decorate();
    if (row === root && sources.length && backlinkBar.parentNode !== row.line)
      row.line.append(backlinkBar);
    row.line.dataset.depth = depth;
    row.line.style.setProperty(
      "--indent",
      `clamp(0px, ${Math.min(6, depth)} * var(--step), 100% - 244px)`,
    );
  }
  function updateBranch(row) {
    const hidden = !showing && !branches?.[row.index];
    const mirror = row.line?.querySelector(".mirrorToggle");
    if (mirror && mirror.hidden !== hidden)
      renderMirror(row, mirror, !!row.previewOpen);
    const toggle = row.line?.querySelector(".branch");
    if (!toggle) return;
    toggle.hidden = hidden;
    toggle.ariaExpanded = String(!collapsed(row));
    toggle.ariaLabel = collapsed(row) ? "Expand" : "Collapse";
    toggle.title =
      toggle.ariaLabel +
      (row.revealed
        ? " · Temporarily expanded"
        : collapsed(row)
          ? " · Ctrl/⌘ + ↓"
          : " · Ctrl/⌘ + ↑");
  }
  function projected(query, focused, show, exception, scope = root) {
    writeSource(query);
    if (
      w.blood_ios_project_view(
        book,
        scope?.id ?? 0,
        ptr,
        query.length,
        focused,
        Number(show),
        exception,
        indexPtr,
        count,
      ) !== count
    )
      return;
    // Copy the entire physical view before a title read or picker reuses scratch.
    return new Uint32Array(w.memory.buffer, indexPtr, count).slice();
  }
  function matchTotal(query, show = showing, scope = root) {
    // Count only direct hits, never context, retained edits or revealed
    // descendants. With no query, report the bullets that will be shown.
    const role = query ? 3 : 2;
    return (
      projected(query, 0, show, 0, scope)?.reduce(
        (n, word) => n + Number(word === role),
        0,
      ) ?? 0
    );
  }
  function recoveryCount(el, label, n, unit = "match") {
    const suffix = n === 1 ? unit : unit === "match" ? "matches" : "bullets";
    el.parentNode.hidden = !n;
    el.textContent = `${n} ${suffix}`;
    el.parentNode.ariaLabel = `${label}, ${el.textContent}`;
  }
  function project(focused = 0) {
    if (hasMedia && tagQuery !== (outlineSearch?.query ?? "")) revokePlayer();
    let projection;
    // Query context and saved folds cannot tell us whether an expansion
    // has anything to show. Only structure or completion changes this map.
    if (
      !showing &&
      !branches &&
      w.blood_ios_open_branches(book, indexPtr, count) === count
    )
      branches = new Uint32Array(w.memory.buffer, indexPtr, count).slice();
    if (controls) {
      projection = projected(
        outlineSearch?.query ?? "",
        focused,
        showing,
        returning,
      );
      if (!projection) {
        status.textContent =
          "Couldn’t filter this outline. Try another search.";
        outlineSearch = undefined;
        projection = projected("", 0, showing, returning);
      }
    }
    // Keep the host's measured heights and DOM identities, including a live
    // editor. Never let drawWindow pin a now-hidden child as the active row.
    for (const row of visible) row.slot = undefined;
    visible.length = 0;
    let top = 0,
      matches = 0;
    for (let i = root?.index ?? 0; i < (root?.end ?? count);) {
      const row = rows[i];
      row.projection = projection?.[i];
      // Lab copies have no fold controls. Keep their expanded preorder,
      // hiding completed branches except the title and the visited source.
      if (
        !controls &&
        !showing &&
        row !== root &&
        row.id !== returning &&
        row.done
      )
        row.projection = 0;
      if (row.projection === 0) {
        i = row.end;
        continue;
      }
      if (row.projection === 3) matches++;
      row.slot = visible.length;
      visible.push(row);
      row.top = top;
      top += row.height;
      if (row.line) {
        layout(row);
        updateBranch(row);
      }
      // A jump behind a fold temporarily opens just that branch. Project
      // its children as a title, without changing the saved fold or history.
      if (!outlineSearch && row !== root && row.revealed && projection) {
        const branch = projected("", 0, showing, returning, row);
        if (branch) projection.set(branch.subarray(i + 1, row.end), i + 1);
      }
      i++;
    }
    tree.dataset.total = count;
    tree.dataset.visible = visible.length;
    tree.toggleAttribute("data-filtered", !!outlineSearch);
    filterStrip.hidden = !outlineSearch;
    saved?.apply(outlineSearch?.query ?? "");
    if (tagQuery !== (outlineSearch?.query ?? "")) {
      tagQuery = outlineSearch?.query ?? "";
      filterColor.hidden = !tags || !singleTag(tagQuery);
      for (const chip of tree.querySelectorAll(".tag[data-tag-key]"))
        describeTag(chip);
    }
    const allHidden =
      !showing &&
      !emptyDay &&
      visible.length === Number(!!root) &&
      (!root || root.end > root.index + 1);
    hint.hidden =
      allHidden ||
      (homeOutline && controls && !storage.readonly) ||
      !!outlineSearch ||
      ((!!root || !!emptyDay) && !storage.readonly);
    noMatches.hidden =
      !allHidden && (!outlineSearch || visible.length > Number(!!root));
    // Compare direct hits in this scope, not mounted rows or completed flags:
    // an unfinished match can be hidden by a completed ancestor.
    const hidden =
      !showing && outlineSearch
        ? Math.max(0, matchTotal(outlineSearch.query, true) - matches)
        : 0;
    const partial = hidden > 0 && noMatches.hidden;
    if (partial) {
      const label = `Show completed, reveal ${hidden} hidden ${hidden === 1 ? "match" : "matches"}`;
      if (showHidden.ariaLabel !== label) showHidden.ariaLabel = label;
      if (!showHidden.isConnected) matchCount.after(showHidden);
    } else showHidden.remove();
    if (!noMatches.hidden) {
      alternatives.replaceChildren();
      const home =
        root && outlineSearch
          ? matchTotal(outlineSearch.query, showing, null)
          : 0;
      const hits = outlineSearch ? hidden : matchTotal("", true);
      recoveryCount(homeCount, "Show results in Home", home);
      recoveryCount(
        recoverCount,
        "Show completed",
        hits,
        outlineSearch ? "match" : "bullet",
      );
      emptyLabel.textContent = !outlineSearch
        ? "Completed bullets are hidden."
        : root
          ? "No matches below this title."
          : "No matches in Home.";
    }
    if (outlineSearch) {
      // A retained editor can stay visible with zero direct matches. Only
      // announce changes, not every keystroke that reprojects the outline.
      const label = partial
        ? `${matches} shown · ${hidden} hidden`
        : matches === 1
          ? "1 match"
          : `${matches} matches`;
      if (matchCount.textContent !== label) matchCount.textContent = label;
      scopeLabel.textContent = root ? title(root) : "Home";
      scopeLabel.className = root ? "words" : "";
      describeQuery(outlineSearch.query);
      if (!noMatches.hidden) {
        suggestRemovals(
          alternatives,
          outlineSearch.query,
          outlineSearch.conditions,
          matchTotal,
          (item, next, e) => {
            if (!outlineSearch || composing) return;
            outlineSearch.conditions = outlineSearch.conditions.filter(
              (condition) => condition !== item,
            );
            outlineSearch.query = next;
            if (!saved) queryLabel.textContent = next;
            refreshOutline();
            if (!e.detail) editQuery.focus({ preventScroll: true });
          },
        );
      }
    }
    const list = tree.querySelector(".rowWindow");
    if (list) list.style.height = top + "px";
    if (append) {
      let anchor = root || rows.at(-1);
      if (!root) while (anchor.parent) anchor = anchor.parent;
      const place = root ? 3 : 2;
      append.hidden =
        !!outlineSearch ||
        !!emptyDay ||
        w.blood_ios_can_insert(book, anchor.id, place) !== anchor.id;
      append.onclick = () => structure(anchor, place);
    }
  }
  project();
  function focusEmpty() {
    const target = outlineSearch
      ? editQuery
      : append && !append.hidden
        ? append
        : recoverCompleted;
    target.focus();
  }
  function setCompleted(next, persist = true) {
    if (next === showing || composing) return;
    if (hasMedia) revokePlayer();
    showing = next;
    returning = 0;
    completedToggle.ariaPressed = String(next);
    if (persist) {
      try {
        localStorage.setItem(completedKey, String(next));
      } catch {
        status.textContent = "This display change only applies in this tab.";
      }
    }
    const recovering = !noMatches.hidden && !recoverCompleted.hidden;
    // A storage event can arrive mid-edit. The physical owner may survive
    // while the virtual panel is rebuilt. Its unfiltered slot stays stable.
    const field = document.activeElement;
    const slot =
      field.matches(editorSelector) &&
      field.closest("[data-preview-slot]")?.dataset.previewSlot;
    const owner = slot && field.closest(".line"),
      selection = slot && rangeOf(field);
    reconcileVisibility();
    if (owner?.isConnected) {
      const child = owner
        .querySelector(`[data-preview-slot="${slot}"]`)
        ?.querySelector(editorSelector);
      (child || owner.querySelector(rowEditor))?.focus({ preventScroll: true });
      if (child) place(child, selection);
    }
    if (recovering && persist)
      (outlineSearch ? editQuery : open).focus({ preventScroll: true });
  }
  // Only preference and completion changes preserve both scope and order.
  // Capture the actual old window (including temporary expansions), never a
  // projection saved across structural history or a list of source IDs.
  function reconcileVisibility(active = activeRow()) {
    const field = document.activeElement,
      editing = tree.contains(field) && field.matches(editorSelector);
    const before = new Uint32Array(count);
    for (const row of visible) before[row.index] = row.projection || 2;
    project(editing ? +field.closest(".line").dataset.id : 0);
    const views = new Uint32Array(w.memory.buffer, indexPtr, count * 2);
    views.set(before);
    views.fill(0, count);
    for (const row of visible) views[count + row.index] = row.projection || 2;
    const next =
      active &&
      w.blood_ios_project_focus(
        book,
        active.id,
        indexPtr,
        count,
        indexPtr + count * 4,
        count,
      );
    const target = byId.get(next) || visible[0];
    activate((target || rows[0]).id);
    for (const panel of tree.querySelectorAll(".mirrorPreview"))
      drawPreview(panel, byId.get(+panel.closest(".line").dataset.id));
    if (emptyDay || !active || next === active.id || $("dialog[open]")) return;
    if (!next) return focusEmpty();
    const control = target.line.querySelector(
      editing || target === root ? "[role=textbox]" : ".bullet",
    );
    control.focus({ preventScroll: true });
    revealWhenMeasured(control, () =>
      control.scrollIntoView({ block: "nearest" }),
    );
  }
  function refreshOutline() {
    if (!outlineSearch || composing) return;
    const field = document.activeElement;
    const focused =
      tree.contains(field) && field.matches(editorSelector)
        ? +field.closest(".line").dataset.id
        : 0;
    project(focused);
    // With no matches at Home the host still needs a real active ID. Its
    // window stays hidden and no row actions are offered until a row returns.
    const current = activeRow();
    activate(
      current?.slot !== undefined ? current.id : (visible[0] || rows[0]).id,
    );
  }
  tree.addEventListener("focusout", (e) => {
    // Let a tap or Tab reach the next editor before removing the old path.
    // Creator Find borrows focus. Keep a non-matching edit mounted until
    // dismissal can put the caret back, or a result takes us elsewhere.
    function afterBlur(update) {
      requestAnimationFrame(() => {
        const dialog = $("#find[open][data-return-editor]");
        if (dialog) dialog.addEventListener("close", update, { once: true });
        else update();
      });
    }
    if (outlineSearch && e.target.matches(editorSelector))
      afterBlur(refreshOutline);
    const leaving = returning && e.target.closest(".line");
    if (leaving && +leaving.dataset.id === returning)
      afterBlur(() => {
        if (
          returning !== +leaving.dataset.id ||
          leaving.contains(document.activeElement) ||
          composing
        )
          return;
        returning = 0;
        project();
        const current = activeRow();
        activate(
          current?.slot !== undefined ? current.id : (visible[0] || rows[0]).id,
        );
      });
  });
  function clearOutline(refocus = true) {
    if (!outlineSearch || composing) return;
    const { visit, from, top } = outlineSearch;
    outlineSearch = undefined;
    // The filter owns focus when unwinding a temporary Home visit.
    if (visit && visits.at(-1) === visit) goBack(false, false);
    else {
      project();
      const row = resolve(from);
      activate(row?.slot !== undefined ? row.id : (visible[0] || rows[0]).id);
      main.scrollTop = top;
    }
    if (refocus) find.focus({ preventScroll: true });
  }
  const pageRoot = () => (emptyDay ? -emptyDay : root?.id);
  function scope(id, returnTo = 0) {
    if (hasMedia) revokePlayer();
    w.blood_ios_break_run(book);
    returning = returnTo;
    outlineSearch = undefined;
    destination.hidden = true;
    searchBar.hidden = true;
    root = id < 0 ? calendarView.lookup(-id) : byId.get(id);
    emptyDay = id < 0 && !root ? -id : 0;
    tree.hidden = !!emptyDay;
    tree.dataset.root = root?.id ?? 0;
    $("h1").hidden = home || !!root || !!emptyDay;
    // Show can visit a mirror at Home from a zoomed branch. Keep Back in
    // place there, just as when visiting a folded destination.
    trail.hidden =
      !root && !emptyDay && (!visits.length || !!visits.at(-1).links);
    mode.hidden = home || !trail.hidden;
    homeButton.hidden = !root && !emptyDay;
    refreshBacklinks();
    project();
    calendarView?.render();
  }
  // Zoom is navigation, not an expansion edit. Open a mirror's source tree
  // but return to the physical occurrence, without summoning the keyboard.
  function zoom(row, from = rows[0], links, day = 0) {
    if (
      composing ||
      $("dialog[open]") ||
      calendarView?.blocked() ||
      byId.get(from.id) !== from ||
      (row && byId.get(row.id) !== row)
    )
      return;
    const id = day
      ? -day
      : row && (w.blood_ios_mirror_source(book, row.id) || row.id);
    if (!links && id === pageRoot()) return;
    visits.push({
      root: pageRoot(),
      from: from.id,
      top: main.scrollTop,
      links,
    });
    if (visits.length > 64) visits.splice(1, 1);
    scope(id);
    if (day) {
      startPage();
      if (root) activate(root.id);
      return; // openDay chooses between reading the page and writing at its end.
    }
    if (links) {
      // Zoom the physical parent, even Home or the current page. A folded
      // parent is open as a title without changing its saved expansion.
      show(links.id, { edit: false });
      const line = byId.get(links.id).line;
      line.classList.add("backlinkHit");
      setTimeout(() => line.classList.remove("backlinkHit"), 900);
      return;
    }
    if (!row) return; // Show will focus the occurrence, not a Home title.
    startPage();
    activate(id);
    back.focus({ preventScroll: true });
  }
  function goBack(home = false, refocus = true) {
    if (
      !visits.length ||
      composing ||
      calendarView?.blocked() ||
      $("dialog[open]")
    )
      return;
    if (home) visits.length = 1;
    // Empty dates aren't pages when Daily is off, even in a restored Find trail.
    while (!daily && visits.at(-1)?.root < 0) visits.pop();
    const frame = visits.pop() ?? { top: 0 };
    const instance = byId.get(frame.from);
    const returnTo =
      refocus &&
      !showing &&
      root?.done &&
      instance &&
      (w.blood_ios_mirror_source(book, instance.id) || instance.id) === root.id;
    scope(frame.root, returnTo ? instance.id : 0);
    if (emptyDay) return calendarView.focus();
    const row = byId.get(frame.from);
    const target = row?.slot !== undefined ? row : visible[0];
    main.scrollTop = frame.top;
    if (!target) {
      returning = 0;
      activate(rows[0].id);
      if (refocus) focusEmpty();
      return;
    }
    if (target !== row) returning = 0;
    activate(target.id);
    if (refocus)
      (target === root ? back : target.line.querySelector(".bullet")).focus({
        preventScroll: true,
      });
    if (frame.links && !home) openBacklinks(frame.links);
  }
  // Blood classifies the actual source, so escaped text, code and Markdown
  // links don't become references. Never put the labels in the edit buffer.
  const title = (row) => rowText(row.index, true)?.trim() || "Untitled";
  const graphemes = new Intl.Segmenter();
  function shortTitle(row) {
    const label = title(row);
    return label.length > 40
      ? label
          .slice(0, graphemes.segment(label).containing(40).index)
          .trimEnd() + "…"
      : label;
  }
  // Unlike the local pilot, imported IDs already exist. Never create a
  // namespace, synthesize an ID from the transport key or rotate a backup.
  function reference(row) {
    if (byId.get(row.id) !== row) return;
    const size = w.blood_ios_reference(book, row.id, 0n, ptr, 16380);
    if (size)
      return (
        "[[" + decode.decode(new Uint16Array(w.memory.buffer, ptr, size)) + "]]"
      );
  }
  const toast = add(document.body, "div");
  toast.id = "captureToast";
  toast.role = "status";
  toast.hidden = true;
  let copying = false,
    toastTimer;
  async function copyLink(row) {
    if (copying || composing || !controls) return;
    copying = true;
    toast.hidden = true;
    status.textContent = "";
    try {
      const token = reference(row),
        clipboard = navigator.clipboard;
      if (!token || !clipboard) throw Error("Cannot copy note link");
      // A new row may still be saving. WebKit needs the write itself in
      // the click gesture, with the data supplied after the revision check.
      const saved = storage.checkRevision(storage.edits);
      if (clipboard.write && window.ClipboardItem) {
        const data = saved.then(
          () => new Blob([token], { type: "text/plain" }),
        );
        data.catch(() => {});
        await Promise.all([
          data,
          clipboard.write([new ClipboardItem({ "text/plain": data })]),
        ]);
      } else {
        await saved;
        await clipboard.writeText(token);
      }
      toast.replaceChildren("Note link copied · Paste in this outline");
      button(toast, "Dismiss", () => (toast.hidden = true));
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (toast.hidden = true), 3000);
    } catch {
      status.textContent =
        "Link not copied. Check local storage and clipboard access.";
    } finally {
      copying = false;
    }
  }
  function backlinkKeys(row) {
    // indexPtr is also used by Find and Move. Copy the keys, never retain
    // a borrowed view across another WASM call or a memory growth.
    const n = w.blood_ios_backlinks(book, row.id, indexPtr, count);
    return new Uint32Array(w.memory.buffer, indexPtr, n).slice();
  }
  function mirrorReferences(row) {
    // The wire index includes private fallback text. A mirror hit isn't a
    // reference in its displayed source, so don't count it or offer a jump.
    return backlinkKeys(row).filter(
      (id) => byId.has(id) && !w.blood_ios_mirror_source(book, id),
    );
  }
  function refreshBacklinks() {
    clearTimeout(pendingLinks);
    pendingLinks = null;
    const frame = visits.at(-1),
      target = frame?.links && byId.get(frame.links.mirror ?? frame.root);
    backToLinks.hidden = !target;
    if (target)
      returnTitle.textContent = frame.links.mirror
        ? "references"
        : shortTitle(target);
    sources = root && controls ? backlinkKeys(root) : [];
    const n = sources.length;
    if (!n) {
      backlinkBar.remove();
      return;
    }
    backlinkButton.ariaLabel =
      backlinkLabel.textContent = `${n.toLocaleString()} backlink${n === 1 ? "" : "s"}`;
    if (root.line && backlinkBar.parentNode !== root.line)
      root.line.append(backlinkBar);
  }
  function openBacklinks(state) {
    if (composing || $("dialog[open]")) return;
    if (pendingLinks) refreshBacklinks();
    const mirror = state?.mirror,
      target = mirror ? byId.get(mirror) : root;
    const trigger = mirror
      ? target?.line?.querySelector(".bullet")
      : backlinkButton;
    if (
      !target ||
      !trigger?.isConnected ||
      (mirror && !w.blood_ios_mirror_source(book, mirror))
    )
      return;
    const matches = mirror ? mirrorReferences(target) : sources;
    if (!matches.length) return;
    trigger.focus({ preventScroll: true });
    const dialog = add(document.body, "dialog");
    dialog.id = "backlinks";
    dialog.className = "sheet";
    dialog.ariaLabel = mirror ? "Mirror references" : "Backlinks";
    dialog.setAttribute("closedby", "any");
    const head = add(dialog, "header");
    add(head, "h2", mirror ? "Mirror references" : backlinkLabel.textContent);
    button(head, "Close", () => dialog.close());
    add(
      dialog,
      "p",
      mirror ? "Notes that reference this mirror." : "Notes that link here.",
    );
    const selected = Math.max(0, matches.indexOf(state?.id));
    jumpList(
      dialog,
      matches,
      selected,
      (item, id, list) => {
        const row = byId.get(id);
        const jump = button(item, "", () => {
          if (!dialog.open || !list.contains(jump) || byId.get(id) !== row)
            return;
          const scroll = list.scrollTop;
          dialog.close();
          zoom(row.parent, target, { id, scroll, mirror });
        });
        jump.removeAttribute("aria-label");
        const text = add(jump, "span");
        text.className = "words";
        text.dir = "auto";
        // Use the same one-hop, non-interactive chips as a mirror preview.
        preview(text, row, read(row).text);
        const parts = text.querySelector(".reading")?.children;
        if (parts)
          text.textContent =
            Array.from(parts, (el) =>
              el.matches(".fold,.marker,.chip,.pen")
                ? ""
                : el.style.color && el.style.color === el.style.backgroundColor
                  ? "•••"
                  : (el.dataset.label ?? el.textContent),
            )
              .join("")
              .trim() || "Untitled";
        add(add(jump, "small"), "span", path(row.parent)).dir = "auto";
      },
      state?.scroll,
    );
  }
  // The snapshot host never mounts the pilot's #note. Reuse its listbox,
  // but keep the active descendant on the actual physical editor.
  const choices = $("#commands");
  const compact = matchMedia(
    "(max-width:767px), (pointer:coarse) and (max-height:500px)",
  );
  let menu;
  // A wrapped row above the editor can change height after the virtual list
  // positions the popup. Only observe those shifts while a popup is open.
  const followRows = new MutationObserver(() => positionChoices());
  function closeChoices() {
    if (!menu) return;
    followRows.disconnect();
    menu.calendar?.remove();
    menu.field.removeAttribute("aria-controls");
    menu.field.removeAttribute("aria-activedescendant");
    menu.field.removeAttribute("aria-autocomplete");
    menu = null;
    choices.hidden = true;
    choices.replaceChildren();
  }
  function currentChoice(request = menu) {
    if (!menu || menu !== request) return false;
    const { field, row, text, at } = menu,
      sel = getSelection();
    if (
      !composing &&
      !storage.stale &&
      !$("dialog[open]") &&
      byId.get(row.id) === row &&
      document.activeElement === field &&
      (!menu.slashValid || menu.slashValid()) &&
      field.parentNode.dataset.value === text &&
      field.contains(sel.anchorNode) &&
      sel.isCollapsed &&
      field.textContent === text &&
      rangeOf(field).a === at
    )
      return true;
    closeChoices();
    return false;
  }
  function showActive(active, reveal = true) {
    menu.field.setAttribute("aria-activedescendant", active.id);
    if (!reveal) return;
    const list = active.parentElement,
      inset = list === choices ? 8 : list.firstElementChild.offsetHeight;
    const top = active.offsetTop,
      bottom = top + active.offsetHeight;
    if (top < list.scrollTop + inset) list.scrollTop = top - inset;
    else if (bottom > list.scrollTop + list.clientHeight - 8)
      list.scrollTop = bottom - list.clientHeight + 8;
  }
  function highlight(index, reveal = true) {
    const items = choices.children;
    menu.index = (index + items.length) % items.length;
    const active = items[menu.index];
    for (const item of items) item.ariaSelected = String(item === active);
    showActive(active, reveal);
  }
  function choiceHints() {
    // Keep the surface opaque; the pilot's scroll mask also fades the background.
    const up = menu?.slashValid && choices.scrollTop > 1;
    const down =
      menu?.slashValid &&
      choices.scrollHeight - choices.scrollTop > choices.clientHeight + 1;
    choices.toggleAttribute("data-more-up", !!up);
    choices.toggleAttribute("data-more-down", !!down);
  }
  function positionChoices(reveal = false) {
    if (!currentChoice()) return;
    const popup = menu.calendar || choices;
    const caret = getSelection().getRangeAt(0);
    const v = visualViewport,
      start = v?.offsetTop || 0;
    const top = Math.max(header.getBoundingClientRect().bottom, start) + 8;
    const bottom =
      Math.min(
        main.getBoundingClientRect().bottom,
        start + (v?.height || innerHeight),
      ) - 8;
    const dock = compact.matches,
      min = menu.calendar ? 140 : 60;
    // Five full touch targets fit the row conversions, Link and Bold.
    const max = menu.calendar ? 390 : !dock ? 300 : menu.slashValid ? 236 : 214;
    // Leave the entire wrapped editor clear, even when editing mid-line.
    // Only fall back to the caret line for a field taller than the free space.
    function anchor() {
      const box = menu.field.getBoundingClientRect(),
        line = caret.getBoundingClientRect();
      return box.height + min + 8 <= bottom - top || !line.height ? box : line;
    }
    let rect = anchor();
    const crowded = Math.max(rect.top - top, bottom - rect.bottom) < min + 6;
    const limit =
      dock || crowded ? Math.max(top + rect.height, bottom - max - 8) : bottom;
    if (reveal && limit > top) {
      const delta =
        rect.bottom > limit ? rect.bottom - limit : Math.min(0, rect.top - top);
      if (delta) {
        main.scrollBy(0, delta);
        rect = anchor();
      }
    }
    const below = bottom - rect.bottom - 6,
      above = rect.top - top - 6;
    // Wrapped lines can end on a half pixel. Round down before comparing
    // with the integer offsetHeight or a fitting menu can flip over the row.
    const height = Math.floor(Math.min(max, Math.max(above, below)));
    popup.toggleAttribute("data-short", !!menu.calendar && height < 302);
    popup.style.maxHeight = Math.max(min, height) + "px";
    // Choose the side for the full slash list, not the filtered results.
    // Recompute on viewport changes and keep the near edge against the row.
    const down = below >= (menu.slashValid ? height : popup.offsetHeight);
    const y = down ? rect.bottom + 6 : rect.top - popup.offsetHeight - 6;
    popup.style.top =
      Math.max(8, Math.min(Math.max(top, y), bottom - popup.offsetHeight)) +
      "px";
    // Measure the slash itself, even after a folded link or a line wrap.
    // A separate range leaves the editor selection at the end of the query.
    let trigger = caret;
    if (!dock && menu.slashValid) {
      const runs = document.createTreeWalker(menu.field, NodeFilter.SHOW_TEXT);
      let offset = menu.slashStart;
      for (let node; (node = runs.nextNode());) {
        if (offset >= node.length) {
          offset -= node.length;
          continue;
        }
        trigger = document.createRange();
        trigger.setStart(node, offset);
        trigger.setEnd(node, offset + 1);
        break;
      }
    }
    popup.style.left =
      (dock
        ? (innerWidth - popup.offsetWidth) / 2
        : Math.max(
            8,
            Math.min(
              innerWidth - popup.offsetWidth - 8,
              trigger.getBoundingClientRect().left - 16,
            ),
          )) + "px";
    if (reveal) {
      const active = popup.querySelector(
        "[aria-pressed=true],[aria-selected=true]",
      );
      if (active) showActive(active);
    }
    if (popup === choices) choiceHints();
  }
  if (controls) {
    choices.dataset.links = "";
    choices.onmousedown = (e) => e.preventDefault();
    choices.onscroll = choiceHints;
    // WebKit sends pointermove when the list appears or scrolls under a
    // stationary mouse. Remember its position even before the list opens.
    choices.onpointermove = null;
    let mouseX, mouseY;
    // Touch WebKit can deliver a delayed compatibility mouse move at the
    // last tap, over a different command after the next query opens.
    document.addEventListener("pointerup", (e) => {
      if (e.pointerType === "touch") {
        mouseX = e.clientX;
        mouseY = e.clientY;
      }
    });
    document.addEventListener("pointermove", (e) => {
      if (
        e.pointerType !== "mouse" ||
        (e.clientX === mouseX && e.clientY === mouseY)
      )
        return;
      mouseX = e.clientX;
      mouseY = e.clientY;
      if (!menu || !choices.contains(e.target)) return;
      const item = e.target.closest("button");
      if (item && item !== choices.children[menu.index] && currentChoice())
        highlight([...choices.children].indexOf(item), false);
    });
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (menu && !(menu.calendar || choices).contains(e.target))
          closeChoices();
      },
      true,
    );
    window.addEventListener("blur", closeChoices);
    main.addEventListener("scroll", () => positionChoices());
    visualViewport?.addEventListener("resize", () => positionChoices(true));
    visualViewport?.addEventListener("scroll", () => positionChoices());
  }
  function showChoices(request, label) {
    if (!choices.childElementCount) return;
    menu = request;
    followRows.observe(tree, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    choices.ariaLabel = label;
    request.field.setAttribute("aria-controls", choices.id);
    request.field.ariaAutoComplete = "list";
    choices.hidden = false;
    choices.scrollTop = 0;
    positionChoices(true);
    if (menu) highlight(0);
  }
  // Blood ranks the commands. Structural choices also depend on this page,
  // the visible siblings and which actions this browser host can perform.
  const slashLabels = [
    "Bold",
    "Italic",
    "Strikethrough",
    "Underline",
    "Highlight",
    "Spoiler",
    "Link",
    "Quote",
    ...markerNames,
    "Link to node",
    "Date",
    "Tag",
    "Move",
    "Mirror to",
    "Move up",
    "Move down",
    "Move to top",
    "Move to bottom",
    "Collapse",
    "Expand",
    "Zoom in",
    "Select",
    "Lock",
    "Delete",
    ...todayActions.map(([, , label]) => label),
  ];
  const triggers = { 12: "[[", 13: "@", 14: "#" };
  const slashExamples = [
    "b",
    "i",
    "s",
    "u",
    "",
    "",
    "",
    "",
    "•",
    "",
    "¶",
    "1.",
    "",
    "",
    "",
    "→",
    "⧉",
    "↑",
    "↓",
    "⤒",
    "⤓",
    "⌃",
    "⌄",
    "↗",
    "☐",
  ];
  const slashIcons = {
    4: "highlight",
    5: "spoiler",
    6: "link",
    7: "quote",
    9: "check",
    12: "link",
    13: "calendar",
    14: "tag",
    25: "lock",
    26: "trash",
    27: "calendar",
    28: "calendar",
  };
  function slashActivation(event) {
    return (
      trustedActivation(event) ||
      (event.isTrusted &&
        event.eventPhase &&
        !event.isComposing &&
        ((event.type === "keydown" &&
          event.key === "Tab" &&
          !event.repeat &&
          event.keyCode !== 229) ||
          (event.type === "beforeinput" &&
            ["insertParagraph", "insertLineBreak"].includes(event.inputType))))
    );
  }
  function slashTarget(row, bit, start) {
    if (
      visible[row.slot] !== row ||
      row.line.contains(activePreview) ||
      outlineSearch ||
      tree.hasAttribute("data-filtered") ||
      localState.dataset.state === "outdated"
    )
      return;
    switch (bit) {
      case 15:
        return (
          row !== root &&
          movable(row, true) &&
          w.blood_ios_move &&
          moveDestinations(row.id, false).includes(1)
        );
      case 16:
        return w.blood_ios_mirror && moveDestinations(row.id, true).includes(1);
      case 17:
      case 18:
        return adjacent(row, bit === 18);
      case 19:
      case 20:
        return siblingEdges(row) & (bit - 18);
      case 21:
      case 22:
        return canFold(row) && collapsed(row) === (bit === 22);
      case 23:
        return (w.blood_ios_mirror_source(book, row.id) || row.id) !== root?.id;
      case 24:
        return canSelect(row);
      case 25:
        return lockCommand(row, row === root)?.lock;
      case 26: {
        if (row === root || !w.blood_ios_delete) return;
        new Uint32Array(w.memory.buffer, ptr + 32768, 4).set([
          start,
          start,
          0,
          0,
        ]);
        return w.blood_ios_delete(
          book,
          row.id,
          currentPage(),
          0,
          ptr + 32768,
          4,
        );
      }
      case 27:
      case 28:
        return (
          w.blood_ios_to_today &&
          dailyAvailable() &&
          placements(row).some(([id]) => id === bit) &&
          today()
        );
    }
  }
  function runStructuralSlash(row, field, bit, target, event) {
    switch (bit) {
      case 15:
      case 16:
        return chooseMove(row, bit === 16);
      case 21:
      case 22:
        return foldRow(row);
      case 23:
        return zoom(row, row);
      case 24:
        return selectBullets(row, selectionSnapshot(row, storage.edits));
      case 25: {
        const command = lockCommand(row, row === root);
        if (command?.lock) command.run();
        return;
      }
      case 26:
        return removeBranch(row, root, storage.edits, null);
    }
    // Bind the saved-head check to the post-splice caret and revision. A
    // blur, even back to this same field, must cancel the pending command.
    const same = selectionSnapshot(row, storage.edits);
    fromCaret(field, (focused, editor) => {
      const current = () =>
        focused() &&
        same() &&
        !document.hidden &&
        !scribbling() &&
        positionLocal() &&
        lockReady();
      if (bit === 27 || bit === 28)
        return placeToday(
          row,
          bit === 28,
          event,
          null,
          () => current() && target === today() && dailyAvailable(),
        );
      return reposition(row, bit === 18, target, {
        current,
        editor,
        edge: bit >= 19 ? bit - 18 : 0,
      });
    });
  }
  function slashChoices(request, editor, matches, start) {
    const { row, field, at } = request,
      current = selectionSnapshot(row, storage.edits);
    request.slashStart = start;
    // Forward the real activation, not a synthetic click, to slash actions.
    request.pick = (event) => choices.children[request.index].onclick(event);
    request.slashValid = () =>
      current() &&
      positionLocal() &&
      !document.hidden &&
      !scribbling() &&
      !storage.stale &&
      !calendarView?.blocked() &&
      row.line?.querySelector(rowEditor) === field;
    const ready = matches.some((bit) => bit >= 15) && lockReady();
    for (const bit of matches) {
      const target = bit >= 15 && ready && slashTarget(row, bit, start);
      if (bit >= 15 && !target) continue;
      const item = add(choices, "button");
      item.role = "option";
      item.tabIndex = -1;
      item.id = "choice-slash-" + bit;
      if (slashIcons[bit]) picker.icon(item, slashIcons[bit]);
      else {
        const example = slashExamples[bit],
          sample = add(item, "small");
        sample.ariaHidden = "true";
        sample.style.cssText = "width:17px;text-align:center;font-size:1em";
        if (bit < 4) add(sample, example, example.toUpperCase());
        else sample.textContent = example;
      }
      add(item, "span", slashLabels[bit]);
      if (triggers[bit]) {
        const hint = add(item, "small", triggers[bit]);
        hint.ariaHidden = "true";
        hint.style.marginInlineStart = "auto";
        hint.style.marginInlineEnd = "24px";
      } else if (bit >= 8 && bit < 12)
        item.ariaDescription = "Turn into " + slashLabels[bit];
      if ([6, 15, 16, 24, 25, 26].includes(bit)) item.ariaHasPopup = "dialog";
      item.onclick = (event) => {
        if (
          choices.hidden ||
          !choices.contains(item) ||
          !currentChoice(request)
        )
          return;
        closeChoices();
        if (target) {
          if (
            !slashActivation(event) ||
            !lockReady() ||
            slashTarget(row, bit, start) !== target ||
            !editor.consumeSlash(start, at)
          )
            return;
          return runStructuralSlash(row, field, bit, target, event);
        }
        editor.slash(bit, start, at, request.slashValid);
      };
    }
    showChoices(request, "Slash commands");
  }
  function suggest(field, row, commit) {
    closeChoices();
    if (
      !controls ||
      composing ||
      storage.stale ||
      document.activeElement !== field
    )
      return;
    const text = field.textContent,
      links = text.includes("[[") || text.includes("@");
    const editor = commands.get(row.line);
    // A projected child belongs to the preview, not the physical source row.
    const local = editor?.field === field && positionLocal() && !scribbling();
    const slash = local && text.includes("/") && w.blood_ios_row_slash;
    const tags = local && text.includes("#") && w.blood_ios_tag_suggest;
    if (!links && !slash && !tags) return;
    const { a: at, b } = rangeOf(field);
    if (at !== b || text !== field.parentNode.dataset.value) return;
    writeSource(text);
    const request = { field, row, text, at };
    if (slash) {
      if (
        w.blood_ios_row_slash(book, row.id, ptr, text.length, at, flagsPtr, 32)
      ) {
        const [start, ...order] = new Uint32Array(
          w.memory.buffer,
          flagsPtr,
          32,
        );
        const matches = order
          .filter(
            (id) =>
              id && id <= slashLabels.length && (id !== 14 || plugins.daily),
          )
          .map((id) => id - 1);
        if (matches.length)
          return slashChoices(request, editor, matches, start);
      }
    }
    if (tags) {
      const count = w.blood_ios_tag_suggest(
        book,
        row.id,
        ptr,
        text.length,
        at,
        flagsPtr,
        16384,
      );
      if (count) {
        const data = new Uint16Array(w.memory.buffer, flagsPtr, 16384).slice(),
          start = data[0];
        const current = selectionSnapshot(row, storage.edits);
        request.slashStart = start;
        request.slashValid = () =>
          current() &&
          positionLocal() &&
          !document.hidden &&
          !scribbling() &&
          !calendarView?.blocked();
        for (let i = 0, offset = 1; i < count; i++) {
          const size = data[offset++],
            tag = decode.decode(data.subarray(offset, offset + size));
          offset += size;
          const item = add(choices, "button");
          item.role = "option";
          item.tabIndex = -1;
          item.id = "choice-tag-" + i;
          if (i === 0 && tag === text.slice(start, at))
            add(item, "small", "Keep");
          const chip = add(item, "span", tag);
          chip.dir = "auto";
          chip.className = "tag";
          host.tintTag(chip, host.tagColors.get(tag.toLowerCase()));
          item.onclick = () => {
            if (
              choices.hidden ||
              !choices.contains(item) ||
              !currentChoice(request)
            )
              return;
            closeChoices();
            const space =
              text.length - (at - start) + tag.length === 16384 ? "" : " ";
            const end = start + tag.length + space.length;
            commit(
              null,
              text.slice(0, start) + tag + space + text.slice(at),
              { a: end, b: end },
              [at, at],
            );
          };
        }
        return showChoices(request, "Tag suggestions");
      }
    }
    if (!links) return;
    const result = picker.suggest(row.id, ptr, text, at, plugins.daily);
    if (!result) return;
    const { start, items } = result;
    function insert(day, target) {
      if (!currentChoice(request)) return;
      closeChoices();
      if (day && !plugins.daily) return;
      const token = day ? `[[${iso(day)}]]` : reference(target);
      if (!token) {
        status.textContent =
          "Link not inserted. Check the target and try again.";
        return;
      }
      // Don't reject a valid final atom just to add the usual typing space.
      const space =
        at === text.length && start + token.length === 16384 ? "" : " ";
      const end = start + token.length + space.length;
      commit(
        null,
        text.slice(0, start) + token + space + text.slice(at),
        { a: end, b: end },
        [at, at],
      );
    }
    const groups = new Map();
    for (const entry of items) {
      const target = byId.get(entry.id);
      const item = add(choices, "button");
      item.role = "option";
      item.tabIndex = -1;
      item.id = "choice-" + (entry.id || "date-" + choices.childElementCount);
      const name = picker.describeOption(item, entry);
      if (target) {
        name.dir = "auto";
        const key = name.textContent;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ name, target });
      }
      item.onclick = () => {
        if (choices.hidden || !currentChoice(request)) return;
        if (!entry.pick) return insert(entry.day, target);
        const calendar = (request.calendar = add(document.body, "section"));
        calendar.id = "linkDate";
        calendar.role = "dialog";
        calendar.ariaLabel = "Pick a date";
        calendar.onmousedown = (e) => e.preventDefault();
        choices.hidden = true;
        field.setAttribute("aria-controls", calendar.id);
        request.key = picker.pickDate(
          calendar,
          entry.pick,
          insert,
          () => {
            if (menu === request) closeChoices();
          },
          () => {
            if (menu === request) positionChoices(true);
          },
        );
      };
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const paths = group.map(({ target }) => path(target.parent));
      group.forEach(({ name, target }, i) => {
        const same = paths.indexOf(paths[i]) !== paths.lastIndexOf(paths[i]);
        add(
          name,
          "small",
          (same ? `#${target.index + 1} · ` : "") + paths[i],
        ).dir = "auto";
      });
    }
    showChoices(
      request,
      items[0]?.day ? "Date and note suggestions" : "Note suggestions",
    );
  }
  function choiceKey(e, key = e.key) {
    if (!menu || menu.field !== e.target || !e.cancelable || e.defaultPrevented)
      return false;
    const lateral =
      menu.calendar && (key === "ArrowLeft" || key === "ArrowRight");
    if (
      !lateral &&
      !["Escape", "ArrowUp", "ArrowDown", "Enter", "Tab"].includes(key)
    )
      return false;
    // An expired pick must not fall through to split or indent the row.
    const picking = menu.pick && (key === "Enter" || key === "Tab");
    if (!currentChoice()) {
      if (picking) e.preventDefault();
      return !!picking;
    }
    e.preventDefault();
    if (key === "Escape") closeChoices();
    else if (e.repeat && (key === "Enter" || key === "Tab")) return true;
    else if (menu.calendar) menu.key(key);
    else if (key === "ArrowUp" || key === "ArrowDown")
      highlight(menu.index + (key === "ArrowUp" ? -1 : 1));
    else if (menu.pick) menu.pick(e);
    else choices.children[menu.index].click();
    return true;
  }
  function writeSource(text, address = ptr) {
    const input = new Uint16Array(w.memory.buffer, address, text.length);
    for (let i = 0; i < text.length; i++) input[i] = text.charCodeAt(i);
  }
  // Reuse the row, flag and link scratch regions. Blood owns cleaning the
  // original label and serializing the Markdown, including UTF-16 lengths.
  function fileToken(label, key, size) {
    if (label.length > 16384 || key.length > 2048) return "";
    const dest = flagsPtr + 32768;
    writeSource(label);
    writeSource(key, dest);
    const n = w.blood_ios_file(
      ptr,
      label.length,
      dest,
      key.length,
      size,
      flagsPtr,
      16384,
    );
    return n > 0 && n <= 16384
      ? decode.decode(new Uint16Array(w.memory.buffer, flagsPtr, n))
      : "";
  }
  function imageToken(key, width, height) {
    if (!w.blood_ios_image || key.length > 2048) return "";
    writeSource(key);
    const n = w.blood_ios_image(
      ptr,
      key.length,
      width,
      height,
      flagsPtr,
      16384,
    );
    return n > 0 && n <= 16384
      ? decode.decode(new Uint16Array(w.memory.buffer, flagsPtr, n))
      : "";
  }
  function openAttachment(file, original, apply, shared = false, current) {
    if (host.previews.hidden()) {
      status.textContent = "Turn off Scribble to view attachments.";
      return;
    }
    if (file.dataset.kind === "0")
      return openImage(host, file, original, apply, current, imageToken);
    host.openFile(
      file,
      original,
      apply,
      shared,
      current,
      w.blood_ios_file ? fileToken : undefined,
      host.previews,
    );
  }
  function preview(body, row, text, restore) {
    const inline = body.querySelector('[contenteditable="plaintext-only"]');
    const field = body.querySelector("textarea");
    if (field) body.querySelector(".reading")?.remove();
    else if (!inline) body.textContent = text;
    if (!text && !inline) return;
    const focused = inline && document.activeElement === inline;
    const range = focused && (restore || rangeOf(inline));
    const pos = () => new Uint32Array(w.memory.buffer, ptr + 32768, 2);
    writeSource(text);
    if (range) pos().set([range.a, range.b]);
    else pos().fill(0xffffffff);
    if (
      !w.blood_ios_style(
        ptr,
        text.length,
        inline?.previous || 0,
        0,
        ptr + 32768,
        2,
        flagsPtr,
        text.length,
        disabledPlugins(),
      )
    ) {
      if (inline) {
        inline.textContent = text;
        if (range) place(inline, range);
      }
      return;
    }
    const [a, b] = pos();
    if (range) inline.previous = a;
    const flags = new Uint16Array(
      w.memory.buffer,
      flagsPtr,
      text.length,
    ).slice();
    if (!inline && !flags.some(Boolean)) return;
    // Moving within a run doesn't require rebuilding all the spans of a
    // long note. Keep a style cache only on the focused DOM occurrence.
    if (
      range &&
      !restore &&
      body.dataset.value === text &&
      inline.lastFlags?.length === flags.length &&
      flags.every((flag, i) => flag === inline.lastFlags[i])
    ) {
      if (a !== range.a || b !== range.b)
        place(inline, { a, b, direction: range.direction });
      return;
    }
    if (inline) inline.lastFlags = range ? flags.slice() : null;
    const view = document.createElement("span");
    view.className = "reading";
    const highlights = inline && localOutline() && !scribbling();
    if (inline && !highlights)
      for (let i = 0; i < flags.length; i++)
        if (flags[i] === 2048) flags[i] = 256;
    let start = 0;
    const pictures = [];
    // Keep the Blood run boundaries from the whole note, even when a link
    // interrupts emphasis. Only resolved note links navigate in this host.
    function appendRuns(end) {
      if (start === end) return;
      const runs = host.rich(
        text.slice(start, end),
        flags.subarray(start, end),
      );
      if (end < text.length && runs.lastChild?.nodeName === "BR")
        runs.lastChild.remove();
      for (const part of runs.querySelectorAll("[role], [title]")) {
        if (highlights && part.matches(".pen")) {
          // The pen is the second editable '='. Its target is the first one.
          part.dataset.start = start + Number(part.dataset.start);
          part.ariaKeyShortcuts = "Shift+F10";
          continue;
        }
        for (const attr of [
          "role",
          "title",
          "tabindex",
          "aria-checked",
          "aria-haspopup",
        ])
          part.removeAttribute(attr);
      }
      if (highlights)
        for (const mark of runs.querySelectorAll(".mark")) {
          mark.dataset.offset = start + Number(mark.dataset.offset);
        }
      if (tags && !body.closest("button"))
        for (const chip of runs.querySelectorAll(".tag")) {
          const offset = start + Number(chip.dataset.start);
          if (flags[offset] & 16384) continue; // A concealed spoiler is not a control.
          chip.dataset.start = offset;
          chip.dataset.tagKey = chip.textContent.toLowerCase();
        }
      if (!body.closest("button"))
        for (const file of runs.querySelectorAll(
          '.atom:is([data-kind="0"],[data-kind="1"])',
        )) {
          host.fileTrigger(file);
          if (!field) {
            if (file.dataset.kind === "0") pictures.push(file);
            else
              host.previews.prepare(
                file,
                undefined,
                !!inline && localOutline(),
              );
          }
          // Runs restart at zero after each mention or date. Intents always
          // address the complete original note in UTF-16 units.
          file.dataset.start = start + Number(file.dataset.start);
          file.onpointerdown = (e) => e.preventDefault();
          file.onpointerup = (e) => {
            if (e.isPrimary && e.pointerType === "touch") file.click();
          };
          file.onkeydown = (e) => {
            if (e.isComposing || !["Enter", " "].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) file.click();
          };
          file.onclick = (e) => {
            e.stopPropagation();
            if (
              composing ||
              !file.isConnected ||
              byId.get(row.id) !== row ||
              !row.line?.contains(file)
            )
              return;
            const edit = commands.get(body.parentNode)?.file;
            if (edit) edit(file);
            else
              openAttachment(
                file,
                read(byId.get(+body.dataset.previewKey) || row).text,
              );
          };
        }
      if (inline) {
        for (const atom of runs.querySelectorAll(".atom,.chip"))
          atom.contentEditable = "false";
        for (const chip of runs.querySelectorAll(".chip")) {
          chip.role = "button";
          chip.ariaLabel = chip.title = "Edit link";
          chip.ariaKeyShortcuts = "Control+k Meta+k";
          chip.ariaHasPopup = "dialog";
          chip.dataset.start = start + Number(chip.dataset.start);
        }
      }
      view.append(runs);
    }
    for (let i = 0, end; i < text.length; i = end) {
      const flag = flags[i],
        kind = flag & 7;
      end = i + 1;
      while (end < text.length && flags[end] === flag) end++;
      if ((kind !== 2 && kind !== 3) || !w.blood_ios_interaction(flag))
        continue;
      appendRuns(i);
      start = end;
      function token(tag, label) {
        const node = add(view, tag);
        if (inline) {
          node.contentEditable = "false";
          add(node, "span", text.slice(i, end)).className = "fold";
          if (label) node.ariaLabel = node.dataset.label = label;
        } else if (label) node.textContent = label;
        return node;
      }
      if (kind === 3) {
        const key = text.slice(i + 2, i + 12);
        token("time", host.pluginLabel(3, text.slice(i, end))).dateTime = key;
        continue;
      }
      const target = byId.get(
        w.blood_ios_resolve(book, ptr + 2 * (i + 2), end - i - 4),
      );
      if (!target) {
        token("span", "Missing link").className = "missing";
        continue;
      }
      const mention = token("span");
      mention.className = "mention";
      const label = shortTitle(target);
      const source = w.blood_ios_mirror_source(book, target.id) || target.id;
      // A preview is already a jump button. Keep its mention live, but
      // never put another navigation target inside the button.
      if (body.closest("button")) {
        mention.dataset.target = source;
        mention.textContent = label;
        continue;
      }
      const link = add(mention, "a");
      if (inline) add(link, "bdi").dataset.label = label;
      else add(link, "bdi", label);
      link.role = "link";
      link.tabIndex = 0;
      link.title = link.ariaLabel = "Open " + label;
      link.dataset.target = source;
      link.onmousedown = (e) => e.preventDefault();
      link.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        zoom(target, row);
      };
      link.onkeydown = (e) => {
        if (
          e.key !== "Enter" ||
          e.isComposing ||
          e.altKey ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey
        )
          return;
        e.preventDefault();
        if (!e.repeat) zoom(target, row);
      };
    }
    appendRuns(text.length);
    // filter() borrows the same scratch as mention resolution above.
    if (tags)
      for (const chip of view.querySelectorAll(".tag[data-tag-key]"))
        describeTag(chip);
    // Count the whole note, including images either side of a date or link.
    // A repeated reference is still a different replacement target.
    if (pictures.length) {
      const editable = !!inline && localOutline();
      pictures.forEach((file, i) =>
        host.previews.prepare(
          file,
          pictures.length > 1
            ? `Image ${i + 1} of ${pictures.length}`
            : "Image",
          editable,
        ),
      );
    }
    if (!inline) {
      if (field) body.prepend(view);
      else body.replaceChildren(view);
      return;
    }
    // Don't replace the editable, or even a text node when native typing
    // already produced the right runs. In particular, a selectionchange
    // must not restart drag selection or reset its direction.
    let current = inline.firstChild,
      changed = false;
    for (const run of Array.from(view.childNodes)) {
      if (current?.isEqualNode(run) || host.previews.reuse(current, run)) {
        current = current.nextSibling;
        continue;
      }
      if (
        current?.dataset?.fence !== undefined &&
        current.dataset.fence === run.dataset.fence &&
        current.textContent === run.textContent
      ) {
        current.className = run.className;
        current.style.cssText = run.style.cssText;
        current = current.nextSibling;
        continue;
      }
      changed = true;
      if (current) {
        const next = current.nextSibling;
        current.replaceWith(run);
        current = next;
      } else inline.append(run);
    }
    while (current) {
      changed = true;
      const next = current.nextSibling;
      current.remove();
      current = next;
    }
    if (range && (changed || restore || a !== range.a || b !== range.b))
      place(inline, { a, b, direction: range.direction });
  }
  document.addEventListener("selectionchange", () => {
    const field = document.activeElement;
    if (menu) currentChoice();
    if (
      composing ||
      !field?.matches('[contenteditable="plaintext-only"]') ||
      !tree.contains(field)
    )
      return;
    const row = byId.get(+field.closest(".line").dataset.id),
      body = field.parentNode;
    if (row?.line?.contains(body) && field.textContent === body.dataset.value)
      preview(body, row, body.dataset.value);
  });
  function dim(row) {
    // Physical parents are sources, not mirrors, and may never have mounted.
    for (let parent = row.parent; parent; parent = parent.parent) {
      if (parent.done) {
        row.line.dataset.dimmed = "";
        return;
      }
    }
    delete row.line.dataset.dimmed;
  }
  // Blood owns Undo and coalesces typing. Match prior text to collapse the
  // same run and use its physical field for focus, not the shared source.
  const past = [],
    future = [];
  const localState = $("#localState");
  if (controls)
    localState.addEventListener("localsaved", (event) => {
      // Retry disappears on success. Never steal focus if the writer moved
      // away, or substitute a different occurrence of a mirrored source.
      const field = lastEditor,
        range = ranges.get(field);
      if (
        !event.detail?.retryFocused ||
        !range ||
        !tree.contains(field) ||
        !field.isContentEditable ||
        field.closest(".line") !== activeRow()?.line ||
        $("dialog[open]")
      )
        return;
      field.focus({ preventScroll: true });
      place(field, range);
      revealCaret(field, getSelection());
    });
  const needsRevision = (step) => step?.batch || step?.restore || step?.lock;
  if (controls)
    new MutationObserver(() => {
      if (needsRevision(past.at(-1)) || needsRevision(future.at(-1)))
        refreshHistory();
    }).observe(localState, {
      attributes: true,
      attributeFilter: ["data-state"],
    });
  function refreshHistory() {
    const history = calendarView?.refused ? 0 : w.blood_ios_history(book);
    // A failed checkpoint blocks revision-checked replay, not local typing.
    const failed = ["error", "stale"].includes(localState.dataset.state);
    undo.disabled = !(history & 1) || (failed && !!needsRevision(past.at(-1)));
    redo.disabled =
      !(history & 2) || (failed && !!needsRevision(future.at(-1)));
  }
  function refresh(source, text, done, restore) {
    refreshHistory();
    // Structural refresh can run before the old slots have been released
    // and new virtual lines mounted. Reconcile only after that handoff.
    if (session && !session.available()) queueMicrotask(session.refresh);
    if (!source) {
      refreshBacklinks();
      return;
    }
    if (source === root?.id) calendarView?.decorate();
    const frame = visits.at(-1);
    if (frame?.links && !frame.links.mirror && frame.root === source)
      returnTitle.textContent = shortTitle(byId.get(source));
    if (done !== undefined && byId.get(source).done !== done) {
      byId.get(source).done = done;
      for (const el of tree.querySelectorAll(".line"))
        dim(byId.get(+el.dataset.id));
    }
    let label;
    for (const field of tree.querySelectorAll(
      `.line[data-source="${source}"] > .rowText > :is(${editorSelector})`,
    )) {
      // Never rewrite the active field just to refresh sibling occurrences.
      if (field instanceof HTMLTextAreaElement && field.value !== text)
        field.value = text;
      const el = field.closest(".line");
      if (field.parentNode.dataset.value !== text) {
        label ??= shortTitle(byId.get(source));
        el.querySelector(".bullet").ariaLabel = "Zoom in: " + label;
        preview(field.parentNode, byId.get(+el.dataset.id), text, restore);
        field.parentNode.dataset.value = text;
        if (el.hasAttribute("data-embed"))
          renderPlayer(byId.get(+el.dataset.id), text);
      }
      if (done !== undefined) completion(el, done);
    }
    for (const link of tree.querySelectorAll(
      `.reading [data-target="${source}"]`,
    )) {
      label ??= shortTitle(byId.get(source));
      if (link.matches(".mention")) {
        link.textContent = label;
        const jump = link.closest("[data-preview-key]");
        previewText(jump, byId.get(+jump.dataset.previewKey));
        continue;
      }
      const name = link.firstElementChild;
      if (name.hasAttribute("data-label")) name.dataset.label = label;
      else name.textContent = label;
      link.title = link.ariaLabel = "Open " + label;
    }
    // Typing can arrive through any occurrence. Update only the matching
    // rich labels, without replacing a focused editor or its selection.
    // Flag edits already redraw the panels in sync().
    if (done === undefined)
      for (const jump of tree.querySelectorAll(
        `[data-preview-key="${source}"]`,
      )) {
        previewText(jump, byId.get(source), text, restore);
      }
    if (done === undefined) refreshOutline();
  }
  refresh();
  // Never change the selection or insert a mark in a live editor. Folded
  // delimiters, link destinations and generated tokens aren't reading text.
  function hitRanges(target, literal) {
    const walker = document.createTreeWalker(
      target.querySelector(".rowText"),
      NodeFilter.SHOW_TEXT,
    );
    const runs = [],
      hits = [];
    let text = "";
    for (let node; (node = walker.nextNode());) {
      const part = node.parentElement;
      if (
        part.closest(".atom,.mention,.missing,time") ||
        (part.style.color && part.style.color === part.style.backgroundColor)
      ) {
        text += "\0";
        continue;
      }
      if (part.closest(".fold,.chip,.marker,.pen")) continue;
      runs.push({ node, start: text.length });
      text += node.data;
    }
    const at = text.indexOf(literal);
    if (at < 0) return hits;
    // A phrase can cross a style or tag boundary. Paint each visible run
    // separately, so a highlight never makes hidden characters readable.
    for (const { node, start } of runs) {
      const a = Math.max(0, at - start),
        b = Math.min(node.length, at + literal.length - start);
      if (a >= b) continue;
      const range = document.createRange();
      range.setStart(node, a);
      range.setEnd(node, b);
      hits.push(range);
    }
    return hits;
  }
  function show(
    id,
    { a, b, direction, edit = true, found = false, literal, paste } = {},
    hint,
  ) {
    if (composing) return;
    const row = byId.get(id);
    if (!row) return;
    // A history jump can cross a zoom boundary. Keep the nearest enclosing view.
    let view = root;
    while (view && (row.index < view.index || row.index >= view.end)) {
      view = byId.get(visits.pop()?.root);
    }
    if (view !== root || emptyDay) scope(view?.id);
    // Redo can leave a zoom. Resolve the paste in the destination view
    // before a normal navigation jump temporarily reveals folded ancestors.
    if (paste && row.slot === undefined) {
      let last;
      for (const key of paste.uuid.keys())
        if (byId.get(key)?.slot !== undefined) last = key;
      if (!last) notify("Pasted bullets are hidden in this view.", true);
      const target = last ?? paste.occurrence ?? paste.pasteAnchor;
      const end = read(byId.get(last ?? paste.pasteAnchor)).text.length;
      return show(
        target,
        { a: end, b: end },
        target === paste.occurrence ? paste.from : undefined,
      );
    }
    if (outlineSearch && row.slot === undefined) {
      // Split and history can put the caret in a new nonmatching row. A
      // navigation jump, in contrast, should reveal its real destination.
      if (!edit || a === undefined) outlineSearch = undefined;
      project(id);
    }
    if (row.slot === undefined && !showing) {
      // Find, Places and destination jumps can reach a hidden occurrence.
      // Visit it as the physical title, not a permanent visibility exception.
      for (
        let ancestor = row;
        ancestor && ancestor !== root;
        ancestor = ancestor.parent
      ) {
        if (
          !byId.get(w.blood_ios_mirror_source(book, ancestor.id) || ancestor.id)
            ?.done
        )
          continue;
        if (a !== undefined) {
          // History must never unhide a row merely to restore a caret.
          const current = activeRow();
          activate(
            current?.slot !== undefined
              ? current.id
              : (visible[0] || rows[0]).id,
          );
          if (!visible.length) focusEmpty();
          return;
        }
        visits.push({
          root: pageRoot(),
          from: activeRow()?.id,
          top: main.scrollTop,
        });
        if (visits.length > 64) visits.splice(1, 1);
        scope(id);
        break;
      }
    }
    if (row.slot === undefined) {
      // A Places or lock jump is not an edit. Revealing an ancestor through
      // bookEdit here would also discard Redo when history restores focus.
      for (
        let parent = row.parent;
        parent && parent !== root;
        parent = parent.parent
      ) {
        if (collapsed(parent)) {
          parent.revealed = true;
          updateBranch(parent);
        }
      }
      project();
    }
    const slot = hint?.preview && mirrorSlot(id, hint.preview);
    // A split can introduce a sibling in each earlier copy. Grow the
    // measured prefix only enough to keep this occurrence reachable.
    if (slot > (row.previewLimit || 5)) row.previewLimit = slot;
    activate(id);
    const target = row.line;
    let field = edit
      ? target.querySelector("[role=textbox],textarea")
      : row === root
        ? back
        : target.querySelector(".bullet");
    if (hint?.preview) {
      const toggle = target.querySelector(".mirrorToggle");
      if (toggle && !row.previewOpen) renderMirror(row, toggle, true);
      const entry = target.querySelector(`[data-preview-slot="${slot}"]`);
      const body = entry?.querySelector(`[data-preview-key="${hint.source}"]`);
      // Repeated nested mirrors may share both physical and content keys.
      // If the projection changed, never put the caret in another editor.
      const textbox = body?.matches("[aria-readonly=true]")
        ? body
        : body?.querySelector(editorSelector);
      field =
        (edit ? textbox : body && entry.querySelector(".taskCheck")) ||
        target.querySelector(".bullet");
    }
    if (found) {
      searchBar.hidden = false;
      tree.querySelector("[data-found]")?.removeAttribute("data-found");
      target.dataset.found = "";
    }
    field.focus({ preventScroll: true });
    if (a !== undefined && field.matches(editorSelector))
      place(field, { a, b, direction });
    const hits = literal ? hitRanges(target, literal) : [];
    if (hits.length && CSS.highlights) {
      CSS.highlights.set("snapshot-hit", new Highlight(...hits));
      field.addEventListener(
        "blur",
        () => CSS.highlights.delete("snapshot-hit"),
        { once: true },
      );
    }
    function reveal() {
      if (hint?.preview) return field.scrollIntoView({ block: "nearest" });
      if (!found) return target.scrollIntoView({ block: "nearest" });
      const top = header.getBoundingClientRect().bottom,
        bottom = main.getBoundingClientRect().bottom;
      const box = target.getBoundingClientRect();
      // Keep short rows whole. Center the actual occurrence in taller notes,
      // accounting for both the sticky search bar and fixed lock controls.
      const rect =
        hits.length && box.height > bottom - top
          ? hits[0].getBoundingClientRect()
          : box;
      main.scrollTop += (rect.top + rect.bottom - top - bottom) / 2;
    }
    revealWhenMeasured(field, reveal);
  }
  function revealWhenMeasured(field, reveal) {
    reveal();
    // Measuring newly mounted siblings can push the focused row back out of
    // view after a long jump. Don't move the page if focus has since changed.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (document.activeElement === field) reveal();
      }),
    );
  }
  const moved = add(document.body, "div");
  moved.id = "snapshotMoved";
  moved.hidden = true;
  $("#localStrip").before(moved);
  function remember(hint) {
    if (hint.id) hint.uuid = byId.get(hint.id)?.uuid;
    past.push(hint);
    if (past.length > 64) past.shift();
    future.length = 0;
    destination.hidden = true;
    moved.hidden = true;
    status.textContent = "";
  }
  function finishStructure(key, selection, removed, location) {
    // Undoing a split removes a row, not the filter. Only leave the
    // projection if the removed branch contained the current page itself.
    const changedPage = (root?.id ?? 0) !== Number(tree.dataset.root);
    if (
      (removed && (changedPage || (!location && !outlineSearch))) ||
      (emptyDay && calendarView.lookup(emptyDay))
    )
      scope(pageRoot());
    else {
      project();
      calendarView?.render();
    }
    refresh();
    // Resolve inside the edited occurrence before show() leaves the zoom
    // to find a physical row. Completion visibility can change before Redo.
    if (selection?.paste?.from) {
      location = pastedPreview(selection.paste);
      if (location && location.source !== key) {
        const end = read(byId.get(location.source)).text.length;
        selection = { a: end, b: end };
      }
    }
    if (location) show(location.id, selection, location);
    else if (selection) show(key, selection);
    else if (byId.get(key)?.slot !== undefined) activate(key);
    else {
      // Redo can happen in another zoom. Keep its active row if the physical
      // survivor is outside this view, rather than returning to the title.
      const here = activeRow();
      activate(here?.slot !== undefined ? here.id : (visible[0] || rows[0]).id);
    }
    // activate() has now released the previous editor, including a removed
    // active key. Never let a subsequent insert inherit that slot's metadata.
    if (removed) for (const id of removed.keys()) byId.delete(id);
  }
  function samePrevious(row) {
    // A focus handoff never authorizes a join across a hidden row. Compare
    // with the same scope and saved folds but no query or completion prune.
    const previous = visible[row.slot - 1];
    if (
      !previous ||
      visible[row.slot] !== row ||
      w.blood_ios_project(book, root?.id ?? 0, ptr, 0, 0, indexPtr, count) !==
        count
    )
      return false;
    const baseline = new Uint32Array(w.memory.buffer, indexPtr, count);
    for (let i = row.index - 1; i >= 0; i--)
      if (baseline[i]) return rows[i] === previous;
    return false;
  }
  function structure(row, action, field, commit = true, projection) {
    if (composing || byId.get(row.id) !== row || $("dialog[open]")) return;
    const linked = !controls && storage.ordered && !projection;
    const lift = linked && (action === 4 || action === 5);
    const last =
      lift &&
      storage.ordered.journal.steps.findLast((step) => step.kind !== "text");
    const fresh =
      action === 4 && last?.kind === "split" && last.id === physical(row.id);
    const split = linked && action === 13;
    const sourceId = split && physical(row.id);
    if (split) {
      if (
        !field?.isConnected ||
        activeRow() !== row ||
        row === root ||
        outlineSearch ||
        !storage.canSplit(sourceId)
      ) {
        status.textContent =
          "Can’t split here. Open an editable bullet or review sync.";
        return;
      }
    } else if (!controls) {
      if (
        !lift ||
        !field?.isConnected ||
        activeRow() !== row ||
        row === root ||
        outlineSearch ||
        !(fresh ? storage.canPosition?.() : storage.canMove?.())
      )
        return;
    }
    const deleting = action === 8,
      title = action === 12,
      nesting = action === 4 || action === 5;
    if (row === root && (deleting || action === 2)) {
      status.textContent = "A page title can’t be removed here.";
      return;
    }
    if (
      deleting &&
      !projection &&
      (outlineSearch || !showing) &&
      !samePrevious(row)
    ) {
      status.textContent =
        "Can’t join here. Clear the filter or show completed bullets first.";
      return;
    }
    if (action === 4 && !projection && (!showing || outlineSearch)) {
      let prev = rows[row.index - 1];
      while (prev?.depth > row.depth) prev = prev.parent;
      if (prev?.slot === undefined) {
        if (commit) status.textContent = "Can’t indent under a hidden bullet.";
        return;
      }
    }
    if (!lift && !split && action !== 2 && !movable(row)) {
      status.textContent =
        "Open the source to change the outline. Nothing changed.";
      return;
    }
    if (!deleting && !nesting && !reserve(count + 1)) {
      status.textContent = "Not enough memory to add a bullet.";
      return;
    }
    // A textarea normalizes CRLF to LF. Never pass a normalized caret into
    // different source bytes, including when preflighting the More menu.
    if (field && valueOf(field) !== field.parentNode.dataset.value) {
      if (commit)
        status.textContent =
          "The displayed text differs from its source. Nothing changed.";
      return;
    }
    const prior = field && rangeOf(field);
    // Title Return prepends a child without splitting or replacing the name.
    // UUID bytes and UTF-16 positions must not overlap in the WASM call.
    const pos = () => new Uint32Array(w.memory.buffer, ptr + 32768, 4);
    pos().set([
      title ? valueOf(field).length : (prior?.a ?? 0),
      title ? valueOf(field).length : (prior?.b ?? 0),
      0,
      0,
    ]);
    let id, uuid, createdAt;
    if (nesting) {
      const boundary = projection?.boundary ?? root?.id ?? 0;
      const nest = () =>
        w.blood_ios_nest(
          book,
          row.id,
          boundary,
          action,
          commit,
          ptr + 32768,
          4,
        );
      if (lift) {
        if (
          !w.blood_ios_linked_nest(
            book,
            row.id,
            boundary,
            action,
            ptr + 32768,
            4,
          )
        )
          return;
        const [, , target, after] = pos();
        const parent = byId.get(target);
        if (target && !parent) return;
        if (
          fresh &&
          (!parent ||
            parent.end !== parent.index + 1 ||
            physical(target) !== last.sourceId)
        )
          return;
        if (!commit) return true;
        const apply = () => nest() === row.id;
        id =
          (fresh
            ? storage.ordered.position(last.id, null, last.sourceId, apply)
            : after
              ? storage.ordered.outdent(row, apply)
              : storage.ordered.pick(row, parent, apply)) && row.id;
      } else id = nest();
      if (!commit) return id === row.id;
    } else if (deleting)
      id = projection
        ? w.blood_ios_backspace(book, row.id, ptr + 32768, 4)
        : w.blood_ios_erase_start(
            book,
            row.id,
            root?.id ?? 0,
            visible[row.slot - 1]?.id ?? 0,
            ptr + 32768,
            4,
          );
    else {
      uuid = crypto.randomUUID();
      createdAt = Date.now();
      const bytes = new TextEncoder().encode(uuid);
      new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes);
      const args = [book, row.id, action, ptr, bytes.length, BigInt(createdAt)];
      // An occurrence-only insertion keeps the field solely for Undo's caret.
      id =
        field && action !== 2
          ? w.blood_ios_return(...args, ptr + 32768, 4)
          : w.blood_ios_insert(...args);
    }
    if (!id) {
      if (projection) return projection.refuse();
      status.textContent = nesting
        ? `Can’t ${action === 4 ? "indent" : "outdent"} here. Press Esc then Tab to move focus.`
        : deleting
          ? "Can’t remove this marker or join these bullets. Nothing changed."
          : field
            ? "Can’t split here. Check for a locked row or link, or choose More → Insert line break. Nothing changed."
            : "Couldn’t add a bullet here. Nothing changed.";
      return;
    }
    const [, , a, b] = pos();
    if (split) {
      const value = valueOf(field);
      const firstChild =
        w.blood_ios_scope(book, id, ptr + 32768, 4) && pos()[3] === row.id;
      storage.ordered.split(
        {
          kind: "split",
          ...(firstChild && { firstChild: true }),
          id: uuid,
          sourceId,
          leftText: value.slice(0, prior.a),
          text: value.slice(prior.a),
          createdAt,
        },
        physical(id),
      );
    }
    storage.save(); // Reset the overlay base before the first keystroke.
    // Return and Backspace may only change a marker. Only a real insert or
    // removal carries a transport UUID through structural history.
    const previous = count,
      removed = indexRows(uuid),
      size = count - previous;
    const direction = prior?.direction;
    let projected;
    if (projection) {
      const { owner, preview } = projection;
      const from = { id: owner, source: projection.source, preview };
      let path = projection.nested ?? preview;
      if (id !== row.id) {
        if (deleting) {
          // The old leaf is gone. Only its exact parent path can survive.
          path = preview.slice(0, -1);
          if (id !== row.parent.id) path = [...path, id];
        } else if (byId.get(id).parent?.id === row.id) path = [...preview, id];
        else {
          const slot = mirrorSlot(owner, preview, id);
          path = slot ? mirrorPath(owner, slot, id) : [];
        }
      }
      projected = { from, to: { id: owner, source: id, preview: path } };
    }
    remember(
      size
        ? { size, uuid: removed ?? uuid, prior, projected }
        : { id, source: id, direction, projected, lift },
    );
    finishStructure(id, { a, b, direction }, removed, projected?.to);
  }
  function pasteMarkdown(row, field, text, literal, projection = null) {
    if (!localOutline() || storage.stale || !w.blood_ios_paste_markdown) {
      status.textContent =
        "Open an editable local copy to paste multiple lines. Nothing changed.";
      return;
    }
    const sel = getSelection(),
      original = field.parentNode.dataset.value,
      // Writes target shared content through its true source row, never the
      // mirror occurrence or a projected preview path.
      source =
        w.blood_ios_mirror_source(
          book,
          projection ? projection.target.id : row.id,
        ) || (projection ? projection.target.id : row.id),
      content = projection ? projection.target : row,
      policy = w.blood_ios_row_policy(book, row.id),
      allowed = projection
        ? projection.editable() &&
          projection.instance === projection.target &&
          mirrorSlot(row.id, projection.preview) === projection.slot &&
          activeRow() === row
        : byId.get(row.id) === row &&
          (policy & 3) === 1 &&
          ((policy & 4) !== 0) === (source !== row.id);
    if (
      !allowed ||
      activeRow() !== row ||
      !field.contains(sel.anchorNode) ||
      !field.contains(sel.focusNode) ||
      valueOf(field) !== original ||
      read(content).text !== original
    ) {
      if (projection)
        projection.refuse(
          projection.instance !== projection.target
            ? "Open the source to paste multiple lines."
            : "The preview changed. Select the bullet and try again.",
        );
      else
        status.textContent =
          "Select text in one editable bullet and try again. Nothing changed.";
      return;
    }
    const prior = rangeOf(field),
      flags = (!projection && row === root ? 1 : 0) | (literal ? 2 : 0);
    // Blank separators need no IDs. Let Blood count the actual nodes, not
    // raw lines, but never allocate millions of UUIDs for blank separators.
    let candidates = 0;
    for (
      let i = text.indexOf("\n");
      i !== -1 && candidates < 50000;
      i = text.indexOf("\n", i + 1)
    )
      candidates++;
    const bytes = text.length * 2 + candidates * 36;
    const buffer = reserve(count + candidates) && w.blood_alloc(bytes, 16);
    if (!buffer) {
      status.textContent = "Not enough memory to paste. Nothing changed.";
      return;
    }
    const ids = buffer + text.length * 2,
      pos = ptr + 32768;
    let key;
    try {
      writeSource(text, buffer);
      const batch = new Uint8Array(w.memory.buffer, ids, candidates * 36);
      try {
        for (let i = 0; i < batch.length; i += 36) {
          const uuid = crypto.randomUUID();
          for (let j = 0; j < 36; j++) batch[i + j] = uuid.charCodeAt(j);
        }
      } catch {
        status.textContent = "Couldn’t create note IDs. Nothing changed.";
        return;
      }
      new Uint32Array(w.memory.buffer, pos, 4).set([prior.a, prior.b, 0, 0]);
      // One commit, never a sequence of Returns that could fail partway.
      key = w.blood_ios_paste_markdown(
        book,
        source,
        flags,
        buffer,
        text.length,
        ids,
        batch.length,
        BigInt(Date.now()),
        pos,
        4,
      );
    } finally {
      w.blood_free(buffer, bytes);
    }
    const [, , a, b] = new Uint32Array(w.memory.buffer, pos, 4);
    if (!key) {
      const reasons = [
        "Select text in one editable bullet.",
        "Paste up to 50,000 bullets at once.",
        "One line is too long. Split it into shorter lines.",
        "This branch is locked.",
        "This outline is full.",
        "Keep the attachment intact.",
        "Try a smaller section.",
      ];
      toastTimer = markdownNotice(
        toast,
        toastTimer,
        `${reasons[a] ?? reasons[0]} Nothing changed.`,
        false,
      );
      field.animate(
        { backgroundColor: ["var(--chrome-selected)", "transparent"] },
        { duration: 450, easing: "ease-out" },
      );
      return;
    }
    if (toast.querySelector(".markdownNotice"))
      toastTimer = markdownNotice(toast, toastTimer, "");
    storage.save();
    const uuid = indexInserted(),
      mirror = !!projection || source !== row.id;
    let from;
    if (mirror) {
      from = projection
        ? { id: row.id, source, preview: Array.from(projection.preview) }
        : { id: row.id, source };
    }
    const edited = byId.get(source) ?? row;
    calendarView?.edited(edited.uuid, read(edited).text);
    if (uuid.size) {
      const paste = {
        pasteAnchor: source,
        tail: key,
        size: uuid.size,
        uuid,
        prior,
        occurrence: row.id,
        from,
      };
      remember(paste);
      finishStructure(key, { a, b, paste });
    } else {
      let hint;
      if (mirror) {
        hint = {
          id: from.id,
          source,
          uuid: byId.get(from.id)?.uuid,
          direction: prior.direction,
        };
        if (projection) hint.preview = projection.preview;
      } else hint = { id: key, source: key, direction: prior.direction };
      remember(hint);
      finishStructure(
        mirror ? from.id : key,
        { a, b },
        undefined,
        mirror ? from : null,
      );
    }
  }
  function indexInserted() {
    // Existing children can separate new rows. Record only the physical IDs
    // Blood actually consumed, after releasing the index view into WASM memory.
    const inserted = [],
      uuid = new Map();
    indexRows(null, inserted);
    for (const added of inserted) {
      added.uuid = physical(added.id);
      uuid.set(added.id, added.uuid);
    }
    return uuid;
  }
  function sync(row, source) {
    const { text, folded, done } = read(row);
    refresh(source, text, done);
    if (row.folded !== folded) {
      row.folded = folded;
      row.revealed = false;
      updateBranch(row);
      project();
      for (const panel of tree.querySelectorAll(".mirrorPreview"))
        drawPreview(panel, byId.get(+panel.closest(".line").dataset.id));
    } else {
      branches = undefined;
      if (
        !done &&
        returning &&
        (w.blood_ios_mirror_source(book, returning) || returning) === source
      )
        returning = 0;
      reconcileVisibility();
    }
  }
  async function replay(action) {
    if (
      storage.readonly ||
      composing ||
      calendarView?.blocked() ||
      $("dialog[open]") ||
      (action === 9 ? undo : redo).disabled
    )
      return;
    const step = action === 10 && storage.ordered?.redoesStep;
    const insert = ["insert", "mirror", "split"].includes(step?.kind) && step;
    if (step) {
      // Focus hints can age out before the underlying Blood transition. A
      // frozen retry, retired copy or newer IDB head must never regain a row.
      const position = step.kind === "move";
      const revision = storage.edits,
        label =
          step.kind === "mirror"
            ? "the mirror"
            : step.kind === "split"
              ? "the split"
              : insert
                ? "Quick add"
                : position
                  ? "the move"
                  : "completion";
      try {
        await storage.checkRevision(revision);
      } catch {
        status.textContent = `Check the saved copy before redoing ${label}.`;
        return;
      }
      const source = position && rows.find((r) => physical(r.id) === step.id);
      const indent = position && step.beforeId === null;
      const anchor = source && adjacent(source, false);
      const canInsert =
        step.kind === "mirror"
          ? storage.canMirror
          : step.kind === "split"
            ? () => storage.canSplit(step.sourceId, step.firstChild === true)
            : storage.canInsert;
      if (
        composing ||
        $("dialog[open]") ||
        revision !== storage.edits ||
        storage.ordered.redoesStep !== step ||
        (insert
          ? !canInsert?.() || resolve(step.id)
          : indent
            ? !anchor ||
              anchor.end !== anchor.index + 1 ||
              physical(anchor.id) !== step.to
            : position
              ? !anchor || physical(anchor.id) !== step.beforeId
              : !canCompleteSource(
                  rows.find((r) => physical(r.id) === step.id),
                ))
      ) {
        status.textContent = `This copy can’t redo ${label}.`;
        return;
      }
    }
    const [from, to] = action === 9 ? [past, future] : [future, past];
    let next = from.at(-1);
    if (next?.batch || next?.restore) {
      const revision = storage.edits,
        route = location.href,
        page = currentPage();
      try {
        await storage.checkRevision(revision);
      } catch (error) {
        return notify(error.message);
      }
      if (
        !lockReady() ||
        route !== location.href ||
        page !== currentPage() ||
        $("dialog[open]") ||
        revision !== storage.edits ||
        from.at(-1) !== next
      )
        return;
      if (action === 10 && next.removal && (!trashPage() || page !== next.view))
        return notify(
          "Return to the original page with Show completed on to redo this removal.",
        );
    }
    if (next?.lock) {
      const revision = storage.edits;
      try {
        await storage.checkRevision(revision);
      } catch {
        status.textContent = "Check the saved copy before restoring the lock.";
        return;
      }
      if (
        !lockReady() ||
        $("dialog[open]") ||
        revision !== storage.edits ||
        from.at(-1) !== next
      )
        return;
    }
    if (
      storage.ordered &&
      action === 10 &&
      (next?.move || next?.lift) &&
      step?.beforeId !== null &&
      !storage.canMove?.()
    ) {
      status.textContent = "This copy can’t start another move.";
      return;
    }
    // Undo can remove a submitted mirror locally. It must not change the frozen retry.
    if (next?.mirrorFrom && storage.ordered) {
      if (action === 10 && step?.kind !== "mirror") return;
      if (action === 9) {
        const revision = storage.edits;
        try {
          await storage.checkRevision(revision);
        } catch {
          status.textContent =
            "Check the saved copy before undoing the mirror.";
          return;
        }
        if (
          composing ||
          $("dialog[open]") ||
          revision !== storage.edits ||
          from.at(-1) !== next
        )
          return;
      }
    } else if (
      (next?.restore ||
        next?.mirrorFrom ||
        next?.preview ||
        next?.projected ||
        (action === 10 && next?.removal)) &&
      !localOutline()
    )
      return;
    const previous = count,
      first = picker.weekStart();
    const result = bookEdit(rows[0].id, action, "", [0, 0, 0, 0]);
    if (!result) {
      status.textContent = "Could not restore that edit.";
      return;
    }
    const [key, a, b] = result,
      source = w.blood_ios_mirror_source(book, key) || key;
    moved.hidden = true;
    destination.hidden = true;
    status.textContent = "";
    // Typing can coalesce and the focus hints are bounded. Never infer
    // whether Blood moved a branch from the presence of a matching hint.
    const origin = activeRow(),
      priorRoot = root?.id;
    // Regrouping can add headings or just rename them. In both cases keep
    // the page being read, not Blood's history anchor (Daily or the first row).
    if (first !== picker.weekStart()) {
      const removed = indexRows(next?.week ? next.uuid : undefined);
      if (next?.week) from.pop();
      to.push({ week: true, uuid: removed });
      finishStructure(origin?.id, null, removed);
      return;
    }
    const removed = indexRows(
      insert ? insert.id : next?.size || next?.batch ? next.uuid : undefined,
    );
    // Match Blood's physical focus, not just the size delta: ensuring the
    // following day's date can attach extra calendar rows to this step.
    if (next?.batch && key === (action === 9 ? next.first : next.key)) {
      to.push(from.pop());
      if (removed) next.uuid = removed;
      if (action === 9 && next.removal) watchTrashSave("Undo");
      if (action === 9 && next.completionAction) {
        returning = 0;
        reconcileVisibility(origin);
        refresh();
        if (byId.get(key)?.slot !== undefined) show(key, { edit: false });
      } else if (action === 10 && next.removal) {
        notify("");
        finishStructure(key, null, removed);
        removalNotice(next);
      } else if (action === 9 || next.run || next.selection)
        finishStructure(key, next.selection ?? { edit: false }, removed);
      else showBatch(next, origin);
      return;
    }
    if (count !== previous) {
      // Blood can undo the initial typing run and the date insertion in
      // one step. Drop its individual keystroke hints, not the UUID map.
      if (
        action === 9 &&
        removed &&
        next?.before !== undefined &&
        removed.has(next.source)
      ) {
        while (
          from.at(-1)?.before !== undefined &&
          removed.has(from.at(-1).source)
        )
          from.pop();
        // A long run may have aged out the insertion hint. Only infer an
        // inline return if Blood actually returned the viewed day as parent.
        if (!from.length)
          from.push({
            size: removed.size,
            uuid: removed,
            inlineDay: key === priorRoot ? calendarView?.selected : undefined,
          });
        next = from.at(-1);
      }
      // Backspace and creation can alternate on the very same transport
      // slot. Keep focus hints with their history step, not with that key.
      // Send to Today can attach its calendar rows to the preceding paste.
      const match = next?.pasteAnchor
        ? key === (action === 9 ? next.pasteAnchor : next.tail)
        : next?.size === (count - previous) * (action === 9 ? -1 : 1);
      if (match) to.push(from.pop());
      if (action === 9 && match && next.restore) watchTrashSave("Undo");
      const resume =
        action === 9 && match && next.inlineDay === calendarView?.selected;
      if (
        removed &&
        calendarView?.selected &&
        (resume ||
          removed.has(priorRoot) ||
          (root?.id === key && root.end === root.index + 1))
      ) {
        finishStructure(key, null, removed);
        calendarView.focus(resume);
        return;
      }
      if (action === 9 && match && next.groupRestore) {
        // Blood's first-row history anchor isn't a request to leave this page or type.
        finishStructure(root?.id ?? key, { edit: false }, removed);
        return;
      }
      if (action === 10 && match && next.mirrorParent) {
        finishStructure(key, null, removed);
        removalNotice(next);
        return;
      }
      if (
        action === 10 &&
        match &&
        next.restore &&
        (next.groupRestore || key !== source)
      ) {
        project();
        refresh();
        afterMove(
          byId.get(key),
          origin?.id,
          true,
          undefined,
          next.groupRestore,
        );
        return;
      }
      if (action === 10 && match && next.restore) watchTrashSave("Restore");
      // Blood returns the new occurrence on Redo. It isn't a request to
      // navigate, even if the original focus hint has aged out.
      if (action === 10 && count === previous + 1 && key !== source) {
        afterMirror(
          key,
          origin,
          match && next.mirrorFrom === origin?.id ? next.prior : null,
          match && next.today,
        );
        return;
      }
      const location =
        match &&
        (action === 9
          ? (next.from ?? next.projected?.from)
          : next.projected?.to);
      const exact =
        location?.source === source &&
        (!location.preview || location.preview.at(-1) === key);
      const paste = action === 10 && match && next.pasteAnchor ? next : null;
      finishStructure(
        key,
        action === 9 && match && next.prior ? next.prior : { a, b, paste },
        removed,
        exact ? location : null,
      );
      return;
    }
    const completionEdit = next?.completion && next.source === source;
    if (completionEdit) {
      returning = 0;
      reconcileVisibility(origin);
    } else project();
    const text = read(byId.get(key)).text;
    let hint = { id: key, source, before: text };
    if (action === 9) {
      if (past.at(-1)?.source === source) {
        hint = past.pop();
        // A flag edit has no 'before' text. Never merge it into a typing run.
        while (
          hint.before !== undefined &&
          hint.before !== text &&
          past.at(-1)?.id === hint.id &&
          String(past.at(-1).preview) === String(hint.preview) &&
          past.at(-1).source === source &&
          past.at(-1).before !== undefined
        )
          hint = past.pop();
      }
      future.push(hint);
    } else {
      const next = future.pop();
      if (next?.source === source) {
        hint = next;
        past.push(hint);
      }
    }
    refresh();
    if (
      completionEdit &&
      byId.get(hint.id)?.slot === undefined &&
      !showing &&
      byId.get(source).done
    )
      return;
    if (hint.uuid !== byId.get(hint.id)?.uuid) {
      show(key, { a, b });
      return;
    }
    if (hint.move) {
      if (action === 10)
        afterMove(byId.get(key), hint.parent, false, hint.today);
      else show(key, { edit: false });
    } else if (hint.projected) {
      // Nesting and empty marker exits change no row count. The physical
      // selection survives, but the path may have gained or lost a parent.
      const location = action === 9 ? hint.projected.from : hint.projected.to;
      show(location.id, { a, b, direction: hint.direction }, location);
    } else {
      show(
        hint.id,
        hint.selection ?? { a, b, direction: hint.direction },
        hint,
      );
    }
  }
  function fromCaret(field, run) {
    const range = rangeOf(field);
    let canceled = false;
    const cancel = () => {
      canceled = true;
    };
    const current = () => {
      if (canceled || document.activeElement !== field || menu) return false;
      const { a, b, direction } = rangeOf(field);
      return a === range.a && b === range.b && direction === range.direction;
    };
    field.addEventListener("blur", cancel);
    field.addEventListener("compositionstart", cancel);
    run(current, { field, range }).finally(() => {
      field.removeEventListener("blur", cancel);
      field.removeEventListener("compositionstart", cancel);
    });
  }
  document.addEventListener("keydown", (e) => {
    if (
      composing ||
      e.isComposing ||
      e.keyCode === 229 ||
      e.target.closest("#focusBand textarea") ||
      $("dialog[open]") ||
      !(e.ctrlKey || e.metaKey) ||
      e.altKey
    )
      return;
    const key = e.key.toLowerCase();
    if (
      e.shiftKey &&
      (key === "arrowup" || key === "arrowdown") &&
      e.ctrlKey !== e.metaKey &&
      !e.defaultPrevented &&
      e.isTrusted
    ) {
      const row = activeRow(),
        field = e.target;
      // A projected child, toolbar control or preview is not its outer row.
      if (
        field !== document.activeElement ||
        row?.line?.querySelector(rowEditor) !== field ||
        menu ||
        !(storage.ordered || positionLocal())
      )
        return;
      e.preventDefault();
      if (e.repeat) return;
      const down = key === "arrowdown",
        other = adjacent(row, down);
      if (!other) {
        const line = row.line;
        line.classList.add("rejected");
        line.onanimationend = () => line.classList.remove("rejected");
        notify(`Can’t move this bullet ${down ? "down" : "up"} here.`);
        const timer = toastTimer;
        // Undo can detach the field without a blur in WebKit.
        document.addEventListener(
          "focusin",
          () => {
            if (timer === toastTimer) notify("");
          },
          { once: true },
        );
        return;
      }
      fromCaret(field, (current, editor) =>
        reposition(row, down, other, { current, editor }),
      );
      return;
    }
    if (
      controls &&
      e.shiftKey &&
      (e.code === "Period" || key === ".") &&
      tree.contains(e.target) &&
      activeRow()
    ) {
      e.preventDefault();
      if (!e.repeat)
        showActions(activeRow().line.getBoundingClientRect(), true);
    }
    // Keep Mod+K in the editor for links, even at a collapsed caret.
    if (
      find &&
      !e.defaultPrevented &&
      !e.shiftKey &&
      (key === "f" || (key === "k" && !e.target.closest(editorSelector)))
    ) {
      e.preventDefault();
      if (!e.repeat) openFind(find);
    }
    if (
      key === "m" &&
      e.shiftKey &&
      tree.contains(e.target) &&
      movable(activeRow(), true)
    ) {
      e.preventDefault();
      if (!e.repeat && !e.target.closest(".inlineChildren"))
        chooseMove(activeRow());
    }
    if (key === "[" && visits.length && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) goBack();
    }
    if (key === "z" || key === "y") {
      e.preventDefault();
      replay(key === "y" || e.shiftKey ? 10 : 9);
    }
    if (key === "enter") e.preventDefault();
  });

  function afterMirror(key, origin, prior, day, total) {
    // An insertion above the current row changes its offset, not the place
    // we're reading. Preserve the active occurrence, not its canonical key.
    const top = main.scrollTop;
    project();
    refresh();
    const from = byId.get(origin?.id);
    activate(from?.slot !== undefined ? from.id : (visible[0] || rows[0]).id);
    placementNotice(byId.get(key), "mirror", day, total);
    if (from?.slot === undefined) return;
    if (prior) {
      const field = from.line.querySelector(rowEditor);
      field.focus({ preventScroll: true });
      place(field, prior);
    }
    if (top) main.scrollTop = top + from.top - origin.top;
  }
  function afterMove(row, previousParent, restored = false, day, total) {
    // A move isn't a visit. Don't leave the current branch, open a folded
    // destination or restore an editor (and the touch keyboard) until asked.
    const parent = byId.get(previousParent);
    activate(
      row.slot !== undefined
        ? row.id
        : parent?.slot !== undefined
          ? parent.id
          : (visible[0] || rows[0]).id,
    );
    if (restored) {
      const step = past.at(-1);
      watchTrashSave("Restore", () => {
        if (past.at(-1) === step && byId.get(row.id) === row)
          placementNotice(row, "restore", day, total);
      });
      return;
    }
    placementNotice(row, "move", day, total);
  }
  function draftWarning() {
    const quick = $("#capture textarea")?.value.trim(),
      daily = calendarView?.hasDraft;
    if (!quick && !daily) return "";
    return (
      "Copy your " +
      [quick && "Quick add draft", daily && "daily drafts"]
        .filter(Boolean)
        .join(" and ") +
      " separately. "
    );
  }
  function watchTrashSave(action, saved) {
    // The strip owns Retry and Back up. Annotate its text, not its buttons.
    // A Retry can acknowledge the same edit; a stale tab can't save again.
    const watch = new MutationObserver(failure);
    function success() {
      watch.disconnect();
      saved?.();
    }
    function failure() {
      const kind = localState.dataset.state;
      if (kind !== "error" && kind !== "stale") return;
      if (kind === "stale") {
        watch.disconnect();
        localState.removeEventListener("localsaved", success);
      }
      if (localState.firstChild?.nodeType === Node.TEXT_NODE)
        localState.firstChild.data =
          action +
          " didn’t save. " +
          (kind === "stale"
            ? "Another tab saved first. Back up this tab before reloading. Reloading opens the other tab’s copy and discards this tab’s edits. "
            : "Changes are only in this tab. Retry or Back up before leaving. ") +
          draftWarning();
    }
    localState.addEventListener("localsaved", success, { once: true });
    watch.observe(localState, {
      attributes: true,
      attributeFilter: ["data-state"],
    });
    failure();
  }
  function removalNotice(step) {
    moved.replaceChildren();
    const message = add(
      moved,
      "span",
      step.batch
        ? `Moved ${step.batch} ${step.batch === 1 ? "bullet" : "bullets"} to Trash`
        : "Mirror removed from ",
    );
    message.role = "status";
    message.id = message.className = "mirrorRemoved";
    if (!step.batch) add(message, "bdi", step.mirrorParent).className = "words";
    const current = () =>
      !moved.hidden && message.isConnected && past.at(-1) === step;
    button(moved, "View Trash", () => {
      if (current()) openTrash();
    }).ariaHasPopup = "dialog";
    button(
      moved,
      "Undo",
      (event) => {
        if (current() && (!step.batch || trustedActivation(event))) replay(9);
      },
      "Undo removal",
    );
    if (step.batch) {
      watchTrashSave("Move to Trash", () => {
        if (message.isConnected && past.at(-1) === step) {
          moved.hidden = false;
          if (row?.line === document.activeElement)
            row.line.setAttribute("aria-describedby", message.id);
        }
      });
    } else moved.hidden = false;
    // Keep the writer on the surviving row, even a zoom title. Neither a
    // text field (touch keyboard) nor an action (accidental Enter) is safe.
    const row = activeRow();
    if (!row) {
      focusEmpty();
      return;
    }
    const line = row.line;
    line.tabIndex = -1;
    line.role = "group";
    line.ariaLabel = shortTitle(row);
    line.setAttribute(
      "aria-describedby",
      step.batch ? "localState" : message.id,
    );
    line.addEventListener(
      "blur",
      () => {
        line.removeAttribute("tabindex");
        line.removeAttribute("role");
        line.removeAttribute("aria-label");
        line.removeAttribute("aria-describedby");
      },
      { once: true },
    );
    line.focus({ preventScroll: true });
    revealWhenMeasured(line, () => line.scrollIntoView({ block: "nearest" }));
  }
  function highlightArrival(line) {
    line.classList.add("arrived");
    setTimeout(() => line.classList.remove("arrived"), 1800);
  }
  function placementNotice(row, action, day, total) {
    // Redo may have populated the empty date we are already reading.
    if (day && calendarView.selected) calendarView.render();
    moved.replaceChildren();
    const verb = {
      mirror: "Mirrored",
      restore: "Restored",
      move: "Moved",
      capture: "Added",
    }[action];
    const groupRestore = action === "restore" && total;
    const message = add(
      moved,
      "span",
      groupRestore
        ? `Restored ${total} branches`
        : verb + (total ? ` ${total}` : "") + " to ",
    );
    if (total) message.className = "batchResult";
    message.role = "status";
    if (!groupRestore) {
      const label = add(
        message,
        "bdi",
        day ? dateTarget(day) : row.parent ? shortTitle(row.parent) : "Home",
      );
      if (storage.ordered && action === "mirror" && row.parent)
        label.textContent = `“${label.textContent}”`;
      if (action === "capture" && row.parent) label.className = "words";
    }
    const go = button(
      moved,
      day || total
        ? "Show"
        : action === "move"
          ? "Go"
          : action === "capture"
            ? "Go there"
            : "Show",
      () => {
        if (moved.hidden || byId.get(row.id) !== row) return;
        moved.hidden = true;
        if (row.parent || action === "mirror" || action === "capture")
          zoom(row.parent, activeRow());
        else {
          visits.length = 0;
          scope();
        }
        destination.textContent = "In " + path(row.parent);
        destination.hidden = false;
        show(row.id, { edit: false });
        const line = row.line;
        // Show opens a preview at this occurrence. It never edits a fold or
        // visits the source, so Back and Undo still refer to the placement.
        const toggle =
          action === "mirror" && line.querySelector(".mirrorToggle");
        if (toggle && !row.previewOpen) renderMirror(row, toggle, true);
        highlightArrival(line);
      },
    );
    button(
      moved,
      "Undo",
      (event) => {
        if (
          !moved.hidden &&
          byId.get(row.id) === row &&
          (!groupRestore || trustedActivation(event))
        )
          replay(9);
      },
      "Undo " + action,
    );
    moved.hidden = false;
    go.focus({ preventScroll: true });
  }
  function path(parent) {
    const names = [];
    while (parent && names.length < 3) {
      names.unshift(shortTitle(parent));
      parent = parent.parent;
    }
    return [parent ? "…" : "Home", ...names].join(" › ");
  }

  // A newly appended slot may be reused after Undo. Resolve its UUID again
  // for device preferences; never assume a removed key is still live.
  const preferenceKey = (group) => `dotflowy:pilot:${storage.key}:${group}`;
  function preferences(group) {
    try {
      const value = JSON.parse(localStorage.getItem(preferenceKey(group)));
      if (Array.isArray(value)) return value;
    } catch {
      /* Imported bookmarks remain usable without device storage. */
    }
    return [];
  }
  function store(group, value) {
    try {
      localStorage.setItem(preferenceKey(group), JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }
  function resolve(ref) {
    if (Number.isInteger(ref)) {
      const row = byId.get(ref);
      return row?.uuid ? undefined : row;
    }
    if (!isString(ref) || ref.length !== 36) return;
    const units = new Uint16Array(w.memory.buffer, ptr, ref.length);
    for (let i = 0; i < ref.length; i++) units[i] = ref.charCodeAt(i);
    return byId.get(w.blood_ios_resolve(book, ptr, ref.length));
  }
  function bookmarked(row) {
    const marked = !!w.blood_ios_is_bookmarked(book, row.id);
    if (portableMarks) return marked;
    const refs = preferences("marks");
    return marked
      ? !refs.includes(-row.id)
      : refs.some((ref) => resolve(ref) === row);
  }
  function bookmarks() {
    // Re-query on opening a picker: Undo and Redo can change both membership
    // and order. Never cache a typed view across another call into Blood.
    const refs = portableMarks ? [] : preferences("marks");
    const hidden = new Set(
      refs.filter((key) => Number.isInteger(key) && key < 0),
    );
    const saved = new Set(refs.map(resolve).filter(Boolean));
    const n = w.blood_ios_bookmarks(book, indexPtr, count);
    for (const id of new Uint32Array(w.memory.buffer, indexPtr, n))
      if (!hidden.has(-id) && byId.has(id)) saved.add(byId.get(id));
    return saved;
  }
  function toggleBookmark(row, saved) {
    if (
      composing ||
      activeRow() !== row ||
      byId.get(row.id) !== row ||
      labCopy()
    )
      return false;
    if (portableMarks) {
      const { id } = row,
        on = !saved,
        params = new URLSearchParams(location.search);
      if (
        params.get("copy") !== storage.copy ||
        params.has("sync") ||
        storage.stale ||
        w.blood_ios_set_bookmark(book, id, on, on ? BigInt(Date.now()) : 0n) !==
          id
      ) {
        status.textContent = "Couldn’t change this bookmark. Nothing changed.";
        return false;
      }
      // The bookmark belongs to the occurrence, even on a locked mirror.
      // Replay matches hints by shared text source, then focuses that place.
      const field = row.line.querySelector(rowEditor);
      const selection = field && rangeOf(field);
      storage.save();
      remember({
        id,
        source: w.blood_ios_mirror_source(book, id) || id,
        selection,
      });
      refresh();
      return true;
    }
    const refs = preferences("marks").filter(
      (ref) => ref !== -row.id && resolve(ref) !== row,
    );
    if (!saved) refs.unshift(row.uuid ?? row.id);
    else if (w.blood_ios_is_bookmarked(book, row.id)) refs.push(-row.id);
    const ok = store("marks", refs);
    status.textContent = ok
      ? ""
      : "Couldn’t save bookmarks on this device. Nothing changed.";
    return ok;
  }
  function openBookmarks(trigger) {
    if (composing || calendarView?.blocked() || $("dialog[open]")) return;
    trigger.focus({ preventScroll: true });
    const current = emptyDay || !visible.length ? null : activeRow();
    const dialog = add(document.body, "dialog");
    dialog.id = "snapshotBookmarks";
    dialog.className = "sheet";
    dialog.ariaLabel = "Bookmarks";
    dialog.setAttribute("closedby", "any");
    dialog.onclose = () => dialog.remove();
    const head = add(dialog, "header");
    add(head, "strong", "Bookmarks");
    button(head, "Done", () => dialog.close());
    const list = add(dialog, "section");
    const notice = add(dialog, "small");
    notice.role = "status";
    const toggle =
      current &&
      button(dialog, "", () => {
        if (dialog.open && toggleBookmark(current, bookmarked(current)))
          render();
        else {
          notice.hidden = false;
          notice.textContent = status.textContent;
        }
      });
    function render() {
      const saved = bookmarks();
      // Retain older shortcuts for navigation, never as implicit edits to the
      // file. A legacy negative override must not hide a real bookmark here.
      const device = new Set();
      if (portableMarks)
        for (const ref of preferences("marks")) {
          const row = resolve(ref);
          if (row && !saved.has(row)) device.add(row);
        }
      notice.textContent = !portableMarks
        ? "Changes stay on this device. Exports keep the original bookmarks."
        : device.size
          ? "Device-only shortcuts aren’t exported. Open one and choose Bookmark to include it."
          : "";
      notice.hidden = !notice.textContent;
      if (toggle) {
        toggle.ariaLabel = saved.has(current) ? "Remove bookmark" : "Bookmark";
        toggle.textContent = toggle.ariaLabel + ": ";
        add(toggle, "bdi", shortTitle(current));
        toggle.ariaDescription =
          shortTitle(current) + " · " + path(current.parent);
      }
      list.replaceChildren();
      for (const row of device) saved.add(row);
      if (!saved.size)
        add(
          list,
          "p",
          "No bookmarks yet. Select a bullet, then choose More → Bookmark.",
        );
      // Keep a large import from mounting thousands of buttons at once.
      const items = saved.values();
      function page() {
        for (let i = 0; i < 30; i++) {
          const row = items.next().value;
          if (!row) return;
          const name = shortTitle(row),
            mirror = w.blood_ios_mirror_source(book, row.id);
          const jump = button(
            list,
            "",
            () => {
              if (!dialog.open || byId.get(row.id) !== row) return;
              dialog.close();
              // A mirror bookmark is a physical location, not its source.
              if (mirror || row === root) show(row.id, { edit: false });
              else zoom(row, current || visible[0] || rows[0]);
            },
            "Open " + name,
          );
          add(jump, "bdi", name);
          if (row === current) jump.ariaCurrent = "true";
          jump.ariaDescription = add(
            jump,
            "small",
            (device.has(row) ? "Device only · " : "") +
              (mirror ? "Mirror · " : "") +
              path(row.parent),
          ).textContent;
        }
        if (list.childElementCount < saved.size) {
          const next = button(list, "Show more", () => {
            const last = next.previousElementSibling;
            next.remove();
            page();
            last.nextElementSibling.focus();
          });
        }
      }
      page();
    }
    render();
    dialog.showModal();
  }
  function findRows(query) {
    writeSource(query);
    const n = w.blood_ios_find(book, 0, ptr, query.length, indexPtr, count);
    // These are physical preorder indices, not keys. Copy before reading
    // titles or reusing the index buffer for another picker.
    return Array.from(
      new Uint32Array(w.memory.buffer, indexPtr, n),
      (i) => rows[i],
    );
  }
  // Blood decides membership. It returns no ranges: use positive literal
  // terms only to frame the excerpt, never run a user's pattern in JS.
  const words = new Intl.Segmenter(undefined, { granularity: "word" });
  function prefix(text, limit) {
    if (text.length <= limit) return text;
    const cut =
      words.segment(text).containing(limit).index ||
      graphemes.segment(text).containing(limit).index;
    return text.slice(0, cut).trimEnd() + "…";
  }
  // Like web Focus, redact before flattening, even inside links and code.
  const maskSpoilers = (text, marker = "…") =>
    text.replace(/\|\|[^|\n]+\|\|/gu, marker);
  function readableText(text, focus = false) {
    // Use the same unfocused Blood runs as preview() for formatting and atoms.
    if (focus) text = maskSpoilers(text);
    writeSource(text);
    new Uint32Array(w.memory.buffer, ptr + 32768, 2).fill(0xffffffff);
    if (
      !w.blood_ios_style(
        ptr,
        text.length,
        0,
        0,
        ptr + 32768,
        2,
        flagsPtr,
        text.length,
        disabledPlugins(),
      )
    )
      return focus ? "" : text;
    const flags = new Uint16Array(w.memory.buffer, flagsPtr, text.length);
    let visible = "";
    for (let i = 0, end; i < text.length; i = end) {
      const flag = flags[i];
      end = i + 1;
      while (end < text.length && flags[end] === flag) end++;
      const policy = w.blood_ios_interaction(flag);
      if (flag & 16384) visible += "…";
      else if (policy && policy !== 4) {
        if (!focus) visible += "…";
        else if ((flag & 7) === 2) {
          const link = byId.get(
            w.blood_ios_resolve(book, ptr + 2 * (i + 2), end - i - 4),
          );
          visible += link ? maskSpoilers(title(link)) : "Missing link";
        } else visible += host.pluginLabel(flag & 7, text.slice(i, end));
      } else if (
        !(flag & 640) &&
        flag !== 1024 &&
        flag !== 2048 &&
        flag !== 256
      )
        visible += text.slice(i, end);
    }
    return visible;
  }
  function excerpt(item, row, terms) {
    const { text: source, done } = read(row),
      text = readableText(source).trim(),
      lower = text.toLowerCase();
    const heading = add(item, "div");
    const first = text.split(/[\r\n]/, 1)[0] || "Untitled";
    const name = add(heading, "bdi", prefix(first, 42));
    name.className = "words";
    if (done) {
      name.dataset.done = "";
      name.ariaDescription = "Completed";
    }
    const policy = w.blood_ios_row_policy(book, row.id);
    if (policy & 4) add(heading, "small", "Mirror");
    else if (w.blood_ios_occurrences(book, row.id) > 1)
      add(heading, "small", "Source");
    if (policy & 2) add(heading, "small", "Locked");
    for (const { term, exact } of terms) {
      const at = exact ? text.indexOf(term) : lower.indexOf(term.toLowerCase());
      if (at < 0) continue;
      const before = text
        .slice(0, at)
        .split(/[\r\n]/)
        .at(-1)
        .trimStart();
      const after = text.slice(at + term.length).split(/[\r\n]/, 1)[0];
      const inline =
        at < first.length && at <= (heading.childElementCount > 1 ? 14 : 24);
      const label = inline ? name : add(item, "bdi");
      label.className = "words";
      let start = 0;
      if (!inline) {
        // Split a late title between words instead of repeating its beginning
        // in the excerpt. Bound the window even in one unbroken identifier.
        const context =
          at < first.length ? Math.min(18, Math.floor(at / 2)) : 18;
        if (before.length > context)
          start = words
            .segment(before)
            .containing(before.length - context).index;
        if (before.length - start > 30)
          start = graphemes
            .segment(before)
            .containing(before.length - context).index;
        if (at < first.length)
          name.textContent = prefix(first, Math.min(start || at, 36));
      }
      label.textContent = (start ? "…" : "") + before.slice(start).trimStart();
      add(label, "mark", text.slice(at, at + term.length));
      label.append(prefix(after, 42));
      break;
    }
    const trail = add(item, "small");
    trail.className = "words";
    if (row.parent) {
      const ancestors = path(row.parent.parent),
        parent = title(row.parent);
      trail.title = ancestors + " › " + parent;
      add(
        trail,
        "span",
        row.parent.parent && ancestors.length + parent.length > 36
          ? "…"
          : ancestors,
      );
      trail.append(" › ");
      add(trail, "span", prefix(parent, 40));
    } else trail.textContent = "Home";
  }
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  const hasCalendar = !!(
    w.blood_ios_day &&
    w.blood_ios_day_key &&
    w.blood_ios_day_blank &&
    w.blood_ios_account_capture_day &&
    w.blood_ios_continue_day
  );
  let daily = hasCalendar && plugins.daily,
    applyDaily,
    openWeek;
  const quickAdd =
    localOutline() && w.blood_ios_account_capture && installQuickAdd();
  const hasFocus = !!(
    quickAdd &&
    w.blood_ios_clock &&
    w.blood_ios_physical_id &&
    w.blood_ios_reflection
  );
  if (hasFocus && !locked("focus")) session = installFocus();
  const slides = pagePresentation(w, book, more, transferHost, {
    page: currentPage,
    rows,
    byId,
    shortTitle,
    rich: host.rich,
    ready: lockReady,
    notify,
    slideCreator,
    projection: () => ({
      showing,
      filter: outlineSearch
        ? projected(outlineSearch.query, 0, showing, 0)
        : null,
    }),
  });
  if (slides) modes.before(slides.group);
  const pageFocus =
    session && button(more, "Focus on this page…", () => startFocus(root));
  if (pageFocus) {
    pageFocus.ariaHasPopup = "dialog";
    bulletActions.before(pageFocus);
  }
  const openPlugins = localOutline() && installPlugins();
  function installPlugins() {
    const dialog = add(document.body, "dialog");
    dialog.id = "plugins";
    dialog.className = "sheet";
    dialog.ariaLabel = "Plugins";
    const available = (id) =>
      !composing &&
      localOutline(true) &&
      (id === "bible" ||
        (id === "daily" && quickAdd && hasCalendar) ||
        (id === "focus" && hasFocus) ||
        (id === "embeds" && hasMedia));
    function notice(id) {
      if (id === "bible")
        return {
          description: "Highlight references like John 3:16 in your outline.",
        };
      if (id === "embeds") return {};
      if (id === "focus") return session?.focusNotice() ?? {};
      if (calendarView?.hasDraft)
        return {
          blocked:
            "Save or clear your daily entries before turning this off or changing the first day of the week.",
        };
      return emptyDay ? { hint: "Turning this off returns you to Home." } : {};
    }
    function changed(id) {
      if (id === "weekStrip") return calendarView?.redrawWeek();
      if (hasMedia) refreshPlayers();
      if (id === "embeds") return;
      if (id === "focus") return session.applyFocus();
      if (id === "daily") {
        daily = plugins.daily;
        // A virtual date has no physical page to visit with Daily off.
        if (!daily && emptyDay) {
          visits.length = 0;
          scope();
          startPage();
          activate((visible[0] || rows[0]).id);
        } else if (!daily && calendarView.selected)
          append.hidden = !!outlineSearch || !canCapture(root);
        applyDaily();
      }
      // Keep the physical fields, selection and undo history. The same
      // source may also be mounted inside an expanded mirror or a lock.
      for (const body of tree.querySelectorAll(
        ".line > .rowText,[data-preview-key]",
      )) {
        const row = byId.get(+body.closest(".line").dataset.id);
        const target = byId.get(+body.dataset.previewKey);
        if (target) previewText(body, target, read(target).text);
        else preview(body, row, read(row).text);
      }
      session?.refresh();
    }
    const settings = pluginSettings(
      dialog,
      host,
      notice,
      changed,
      available,
      openWeek,
    );
    sheetDismissal(dialog, settings.dismiss);
    const item = button(modes, "Plugins", () => openPlugins(priorEditor, open));
    item.ariaHasPopup = "dialog";
    spotlight.toggle.after(item);
    // Hugeicons Free Puzzle, at the same stroke and size as the page actions.
    item.insertAdjacentHTML(
      "afterbegin",
      '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12.828 6.00096C12.9388 5.68791 12.999 5.35099 12.999 5C12.999 3.34315 11.6559 2 9.99904 2C8.34219 2 6.99904 3.34315 6.99904 5C6.99904 5.35099 7.05932 5.68791 7.17008 6.00096C4.88532 6.0093 3.66601 6.09039 2.87772 6.87868C2.08951 7.66689 2.00836 8.88603 2 11.1704C2.31251 11.06 2.64876 11 2.99904 11C4.6559 11 5.99904 12.3431 5.99904 14C5.99904 15.6569 4.6559 17 2.99904 17C2.64876 17 2.31251 16.94 2 16.8296C2.00836 19.114 2.08951 20.3331 2.87772 21.1213C3.66593 21.9095 4.88508 21.9907 7.16941 21.999C7.05908 21.6865 6.99904 21.3503 6.99904 21C6.99904 19.3431 8.34219 18 9.99904 18C11.6559 18 12.999 19.3431 12.999 21C12.999 21.3503 12.939 21.6865 12.8287 21.999C15.113 21.9907 16.3322 21.9095 17.1204 21.1213C17.9086 20.333 17.9897 19.1137 17.9981 16.829C18.3111 16.9397 18.648 17 18.999 17C20.6559 17 21.999 15.6569 21.999 14C21.999 12.3431 20.6559 11 18.999 11C18.648 11 18.3111 11.0603 17.9981 11.171C17.9897 8.88627 17.9086 7.66697 17.1204 6.87868C16.3321 6.09039 15.1128 6.0093 12.828 6.00096Z"/></svg>',
    );
    return (editor, trigger = find) => {
      if (composing || $("dialog[open]") || !localOutline(true)) return;
      dialog.addEventListener(
        "close",
        () => {
          if (
            $("dialog[open]") ||
            (![document.body, trigger].includes(document.activeElement) &&
              !dialog.contains(document.activeElement))
          )
            return;
          if (editor?.field.isConnected && !emptyDay) {
            priorEditor = editor;
            resume();
          } else trigger.focus({ preventScroll: true });
        },
        { once: true },
      );
      settings.open();
    };
  }
  function startFocus(row) {
    if (
      row &&
      row === byId.get(row.id) &&
      localOutline() &&
      !storage.stale &&
      !composing &&
      !$("dialog[open]") &&
      !calendarView?.blocked()
    )
      session.open(row.id);
  }
  function physical(id, handle = book) {
    const size = w.blood_ios_physical_id(handle, id, ptr, 32768);
    if (size && size <= 32768)
      return utf8.decode(new Uint8Array(w.memory.buffer, ptr, size));
  }
  function physicalKey(handle, value) {
    const bytes = new TextEncoder().encode(value);
    if (!bytes.length || bytes.length > 32768) return;
    new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes);
    const key = w.blood_ios_physical_key(handle, ptr, bytes.length);
    if (key && physical(key, handle) === value) return key;
  }
  function installFocus() {
    // A transport key survives moves but can be recycled by Undo. Keep the
    // exact wire IDs of both the chosen place and its shared content. Link
    // tokens can't do this: some imported IDs aren't linkable at all.
    function bind(id) {
      const source = w.blood_ios_mirror_source(book, id) || id;
      return { place: physical(id), source: physical(source) };
    }
    function valid({ sessionId, target }) {
      return (
        isString(sessionId) &&
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(
          sessionId,
        ) &&
        isString(target?.place) &&
        isString(target.source) &&
        Number.isInteger(target.day) &&
        target.day >= 10000000 &&
        target.day < 100000000 &&
        dayKey(calendarDate(target.day)) === target.day
      );
    }
    function row(id, target) {
      const place = byId.get(id);
      if (
        !place ||
        !target?.place ||
        !target.source ||
        target.place !== physical(id)
      )
        return;
      const source = w.blood_ios_mirror_source(book, id) || id;
      const parent = byId.get(source);
      if (!parent || target.source !== physical(source)) return;
      const policy = w.blood_ios_row_policy(book, id),
        shared = w.blood_ios_row_policy(book, source);
      const locked = !!((policy | shared) & 2);
      return {
        parent,
        source,
        done: parent.done,
        locked,
        canComplete: !parent.done && (policy & 11) === 9 && (shared & 15) === 9,
        get lines() {
          return tree.querySelectorAll(`.line[data-source="${source}"]`);
        },
        get value() {
          if (document.documentElement.classList.contains("scribble"))
            return "Hidden bullet";
          return readableText(read(parent).text, true)
            .replace(/\s+/gu, " ")
            .trim();
        },
      };
    }
    function complete(id, target) {
      const subject = row(id, target);
      return (
        subject?.canComplete && changeFlag(byId.get(id), subject.source, 3)
      );
    }
    function capture(id, target, elapsed, draft, uuid) {
      const subject = row(id, target),
        parent = subject?.parent;
      if (
        subject?.locked ||
        !canCapture(parent) ||
        draft.length > 2048 ||
        resolve(uuid)
      )
        return {
          error: "Couldn’t add your reflection. Copy your text or try again.",
        };
      writeSource(draft);
      const size = w.blood_ios_reflection?.(
        target.day,
        elapsed,
        ptr,
        draft.length,
        flagsPtr,
        4096,
      );
      if (!size || size > 4096)
        return {
          error:
            "Couldn’t format your reflection. Check the text or copy it before leaving.",
        };
      const value = decode.decode(
        new Uint16Array(w.memory.buffer, flagsPtr, size),
      );
      const origin = activeRow(),
        top = main.scrollTop;
      const result = captureRow(value, 0, parent, uuid);
      if (result.row) {
        finishStructure(origin?.id);
        if (top && origin)
          main.scrollTop = top + byId.get(origin.id).top - origin.top;
      }
      return result;
    }
    const ready = () =>
      !composing &&
      !storage.stale &&
      localOutline(true) &&
      !$("dialog[open]") &&
      !calendarView?.blocked();
    const view = focusSessions(w, {
      add,
      button,
      storage,
      row,
      visit(id) {
        if (!calendarView?.blocked()) show(id, { edit: false });
      },
      snapshot: {
        bind,
        today,
        valid,
        ready,
        capture,
        complete,
        copyDraft,
        resolve,
        saved(row) {
          const ids = past.at(-1)?.uuid;
          if (
            !(ids instanceof Map) ||
            ids.get(row.id) !== row.uuid ||
            emptyDay ||
            $("dialog[open]")
          )
            return;
          if (row.line?.isConnected) highlightArrival(row.line);
          placementNotice(row, "capture");
        },
      },
    });
    new ResizeObserver(() => {
      if (!plugins.focus || view.available())
        main.style.removeProperty("--top");
      else main.style.setProperty("--top", header.offsetHeight + "px");
    }).observe(header);
    view.refresh();
    return view;
  }
  function canCapture(row) {
    return row && w.blood_ios_can_insert(book, row.id, 3) === row.id;
  }
  function writableParent(handle, id) {
    return (
      id &&
      (w.blood_ios_row_policy(handle, id) & 7) === 1 &&
      !w.blood_ios_mirror_source(handle, id) &&
      w.blood_ios_day_key?.(handle, id) === 0 &&
      w.blood_ios_can_insert(handle, id, 3) === id
    );
  }
  if (storage.ordered && w.blood_ios_physical_key)
    storage.showLabOccurrence = (place, review) => {
      if (
        composing ||
        tree.hidden ||
        !review.open ||
        $("dialog[open]") !== review
      )
        return false;
      // Never substitute a source or another mirror of the same bullet. A
      // mirror's saved completion is not the live completion of its source.
      const row = byId.get(physicalKey(book, place.id));
      if (
        !row ||
        (row.parent ? physical(row.parent.id) : null) !== place.parentId
      )
        return false;
      const source = w.blood_ios_mirror_source(book, row.id);
      if (
        source
          ? physical(source) !== place.mirrorOf
          : place.mirrorOf !== null || row.done !== place.completed
      )
        return false;
      review.close();
      zoom(row.parent, activeRow() || rows[0]);
      if (!showing && row.done) {
        // Reuse Back's one-occurrence exception. Blur removes it without
        // changing the saved filter, completion, or expansion history.
        returning = row.id;
        project();
      }
      show(row.id, { edit: false });
      highlightArrival(row.line);
      if (source && mirrorRemoval(row))
        notify(
          "To remove this mirror, choose More → Remove this mirror…",
          true,
        );
      return true;
    };
  if (
    storage.ordered &&
    w.blood_ios_account_capture &&
    w.blood_ios_physical_id
  ) {
    // The compared book may be a detached handle. Its occurrence keys never
    // cross the switch; resolve the physical ID again in the live editor.
    storage.labParents = (handle = book) => {
      const ids = new Set(),
        length = w.blood_ios_index(handle, 0, 0);
      for (let index = 0; index < length; index++) {
        const id = w.blood_ios_row(
          handle,
          index,
          false,
          ptr,
          16384,
          ptr + 32768,
          5,
        );
        if (writableParent(handle, id)) ids.add(physical(id, handle));
      }
      return ids;
    };
    // Use the shared book's own keys and cycle mask, never the active
    // editor's. A destination can disappear or become locked between copies.
    storage.labMirrorTargets = (nodes, steps) =>
      storage.withLabRows(nodes, (handle) => {
        const length = w.blood_ios_index(handle, 0, 0),
          keys = new Map(),
          eligible = new Set();
        for (let index = 0; index < length; index++) {
          const id = w.blood_ios_row(
            handle,
            index,
            false,
            ptr,
            16384,
            ptr + 32768,
            5,
          );
          keys.set(physical(id, handle), { id, index });
        }
        const mask = w.blood_alloc(length + 1, 16);
        if (!mask) return;
        try {
          for (const step of steps) {
            const source = keys.get(step.sourceId),
              dest = keys.get(step.parentId);
            if (
              !source ||
              (w.blood_ios_row_policy(handle, source.id) & 7) !== 1 ||
              w.blood_ios_mirror_source(handle, source.id) ||
              (step.parentId !== null &&
                (!dest || !writableParent(handle, dest.id)))
            )
              continue;
            if (
              w.blood_ios_mirror_destinations(
                handle,
                source.id,
                mask,
                length + 1,
              ) ===
                length + 1 &&
              new Uint8Array(w.memory.buffer, mask, length + 1)[
                dest?.index ?? length
              ]
            )
              eligible.add(step.id);
          }
          return eligible;
        } finally {
          w.blood_free(mask, length + 1);
        }
      });
    storage.recoverChild = (guided) => {
      const parent = rows.find((row) => physical(row.id) === guided.parentId);
      if (
        !canAddChild(parent, guided) ||
        sessionStorage.getItem(preferenceKey("labDraft:" + guided.parentId)) !==
          null
      )
        return false;
      guided.review.close();
      return captureChild(parent, guided);
    };
    // Resume only the original draft slot. The selected row may have changed
    // since Keep draft; neither move the text there nor create a new prefill.
    storage.resumeLabDraft = (binding) => {
      const parent = rows.find((row) => physical(row.id) === binding.parentId);
      if (!canAddChild(parent, binding)) return;
      const key = preferenceKey("labDraft:" + binding.parentId),
        raw = sessionStorage.getItem(key);
      const kept = JSON.parse(raw);
      if (!kept?.value || kept.inserted) return;
      return () => {
        if (
          !binding.review.open ||
          !canAddChild(parent, binding) ||
          sessionStorage.getItem(key) !== raw
        )
          return false;
        binding.review.close();
        return captureChild(parent, binding);
      };
    };
  }
  // Ordinary Quick add follows the active row. Recovery binds its own parent
  // instead, even if a different row was focused when comparison opened.
  function canAddChild(row, guided) {
    const modal = $("dialog[open]:not(#more):not(#capture)");
    return (
      storage.ordered &&
      storage.canInsert?.() &&
      !composing &&
      (!modal || modal === guided?.review) &&
      !tree.hidden &&
      row &&
      byId.get(row.id) === row &&
      storage.labParents &&
      writableParent(book, row.id) &&
      (guided
        ? guided.valid() && physical(row.id) === guided.parentId
        : row === activeRow() &&
          row.line?.isConnected &&
          !row.line.contains(activePreview))
    );
  }
  function captureChild(parent, binding) {
    if ($("dialog[open]")) return;
    const guided = binding?.resume ? null : binding;
    const parentId = physical(parent.id);
    if (!parentId) return;
    const key = preferenceKey("labDraft:" + parentId);
    let revision = storage.edits;
    const dialog = add(document.body, "dialog");
    dialog.id = "capture";
    dialog.className = "sheet";
    dialog.ariaLabel = "Quick add";
    const head = add(dialog, "header");
    const label = add(head, "span", "Add to ");
    add(label, "bdi", shortTitle(parent)).className = "words";
    const done = button(head, "Done", () => save(false));
    const draft = add(dialog, "textarea");
    Object.assign(draft, {
      ariaLabel: "Quick add draft",
      rows: 4,
      dir: "auto",
      autofocus: true,
    });
    const receipt = add(dialog, "div");
    receipt.role = "status";
    const feedback = add(dialog, "output");
    feedback.role = "status";
    const recovery = draftRecovery(host, dialog, draft, feedback);
    const hint = guided && dialog.querySelector("small"),
      defaultHint = hint?.textContent;
    const notice = add(dialog, "small");
    notice.role = "status";
    notice.id = "labDraftNotice";
    dialog.querySelector("small").before(notice);
    done.setAttribute("aria-describedby", notice.id);
    // A check can expire the link while the sheet is open. Update only the
    // explanation and copy affordance, never the draft, selection or slot.
    function refreshDraft() {
      const message = storage.labDraftNotice
        ? "Link expired. " + storage.labDraftNotice
        : "";
      if (notice.textContent !== message) notice.textContent = message;
      recovery(waiting, !!binding?.resume || !!message);
    }
    storage.refreshLabDraft = refreshDraft;
    if (guided) {
      dialog.classList.add("recoverChild");
      draft.value = guided.text;
    }
    const footer = add(dialog, "footer");
    const close = button(footer, "Close", () => dialog.close());
    const another = picker.icon(
      button(footer, "Save & add another", () => save(true)),
      "add",
    );
    another.hidden = !!guided;
    another.onmousedown = (e) => e.preventDefault();
    let waiting = false,
      typing = false,
      inserted,
      volatile = false;
    if (!guided)
      try {
        const kept = JSON.parse(sessionStorage.getItem(key));
        if (isString(kept?.value) && !resolve(kept.inserted))
          draft.value = kept.value;
      } catch {
        /* The draft can still be copied from this sheet. */
      }
    let owned = null;
    function update(error) {
      const value = draft.value,
        long = value.length > 16384;
      // An untouched prefill is still in the previous copy. Cancel should
      // leave no draft behind. Never take over another Quick add draft.
      const preview = guided && !inserted && value === guided.text;
      if (hint)
        hint.textContent = preview
          ? "Done adds a separate bullet on this device. The original stays unchanged. Review sync to send it."
          : defaultHint;
      try {
        if (guided && sessionStorage.getItem(key) !== owned)
          throw Error("Draft changed");
        const next =
          value && !preview
            ? JSON.stringify({ value, inserted: inserted?.uuid })
            : null;
        if (next) sessionStorage.setItem(key, next);
        else if (!guided || owned) sessionStorage.removeItem(key);
        owned = next;
        volatile = false;
      } catch {
        volatile = !!value;
      }
      close.disabled = waiting;
      close.textContent = close.ariaLabel = preview
        ? "Cancel"
        : value && !inserted && !volatile
          ? "Keep draft"
          : "Close";
      draft.readOnly = waiting || !!inserted;
      done.disabled =
        waiting ||
        storage.stale ||
        !value.trim() ||
        long ||
        (!!guided && volatile && !inserted);
      done.textContent = done.ariaLabel =
        inserted && !waiting ? "Retry save" : "Done";
      another.disabled =
        !!guided ||
        done.disabled ||
        !!inserted ||
        storage.ordered.journal.steps.length >= 127;
      feedback.dataset.kind = waiting ? "status" : "error";
      feedback.textContent =
        error ||
        (waiting
          ? "Saving locally…"
          : long
            ? "Shorten this note to 16,384 UTF-16 units."
            : volatile
              ? "Only in this sheet. Copy the draft before closing."
              : "");
      refreshDraft();
    }
    async function save(again) {
      if (
        !dialog.open ||
        waiting ||
        typing ||
        composing ||
        done.disabled ||
        (again && another.disabled)
      )
        return;
      const value = draft.value;
      if (
        !value.trim() ||
        value.length > 16384 ||
        /[\ud800-\udfff]/u.test(value)
      )
        return;
      waiting = true;
      update();
      function fail(message) {
        waiting = false;
        update(message);
      }
      if (!inserted) {
        try {
          await storage.checkRevision(revision, undefined, guided?.source);
          if (
            !dialog.open ||
            typing ||
            revision !== storage.edits ||
            !canAddChild(parent, binding) ||
            physical(parent.id) !== parentId ||
            (guided && (volatile || sessionStorage.getItem(key) !== owned))
          )
            return fail(
              "The outline changed. Nothing added. Check the destination.",
            );
        } catch {
          return fail(
            guided
              ? "Couldn’t verify both saved copies. Nothing added. Compare copies again."
              : "Couldn’t verify this copy. Keep your draft and check the saved outline.",
          );
        }
        const result = captureRow(value, 0, parent);
        if (result.error) return fail(result.error);
        inserted = result.row;
        storage.ordered.insert(
          {
            kind: "insert",
            id: inserted.uuid,
            parentId,
            text: value,
            createdAt: result.createdAt,
          },
          physical(inserted.id),
        );
        finishStructure(parent.id);
        update();
        // A retry from the save strip can finish the same checkpoint after
        // dismissal. Undo must not acknowledge a draft using a recycled key.
        $("#localState").addEventListener(
          "localsaved",
          () => {
            try {
              if (
                resolve(inserted.uuid) &&
                JSON.parse(sessionStorage.getItem(key))?.inserted ===
                  inserted.uuid
              )
                sessionStorage.removeItem(key);
            } catch {
              /* Nothing else can be saved to session storage. */
            }
          },
          { once: true },
        );
      }
      if (!(await storage.saveAndWait()))
        return fail(
          "Not saved. Retry saving this bullet or copy the draft before closing this tab.",
        );
      waiting = false;
      if (again && storage.canInsert?.()) {
        // Reindexing replaces all row handles, including this destination.
        parent = byId.get(parent.id);
        revision = storage.edits;
        receipt.textContent = "Previous bullet saved locally.";
        inserted = undefined;
        draft.value = "";
        update();
        draft.focus();
        return;
      }
      dialog.close();
      placementNotice(inserted, "capture");
    }
    draft.oninput = () => {
      if (dialog.open && !waiting && !inserted) {
        receipt.textContent = "";
        update();
      }
    };
    draft.oncompositionstart = () => {
      typing = true;
    };
    draft.oncompositionend = () => {
      typing = false;
    };
    draft.onkeydown = (e) => {
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        !typing &&
        !e.isComposing &&
        e.keyCode !== 229
      ) {
        e.preventDefault();
        if (!e.repeat) save(e.metaKey || e.ctrlKey);
      }
    };
    dialog.oncancel = (e) => {
      if (waiting || typing) e.preventDefault();
    };
    dialog.onclose = () => {
      if (storage.refreshLabDraft === refreshDraft)
        delete storage.refreshLabDraft;
      dialog.remove();
    };
    update();
    dialog.showModal();
    draft.focus();
    if (guided) draft.setSelectionRange(0, 0);
    return true;
  }
  function prepareCapture(day, receipt, entries = 1) {
    const candidates = (day ? 5 : 0) + entries; // Daily, year, month, week, day, entries.
    if (!reserve(count + candidates))
      return { error: "Not enough memory to add a bullet." };
    let ids;
    try {
      ids = receipt
        ? [receipt]
        : Array.from({ length: candidates }, () => crypto.randomUUID());
    } catch {
      return { error: "Couldn’t create a note ID. Your text is still here." };
    }
    const batch = new TextEncoder().encode(ids.join("")),
      batchPtr = flagsPtr + 32768;
    const label = day ? longDate(day) : "";
    writeSource(label, flagsPtr);
    new Uint8Array(w.memory.buffer, batchPtr, batch.length).set(batch);
    return {
      ids,
      label,
      batchPtr,
      bytes: batch.length,
      stamp: BigInt(Date.now()),
    };
  }
  // All entry surfaces commit the entire UTF-16 value as a single Blood
  // insertion. Nothing from the draft or the calendar is an outline row.
  function captureRow(value, day, parent, receipt) {
    const batch = prepareCapture(day, receipt);
    if (batch.error) return batch;
    const { ids, label, batchPtr, bytes, stamp } = batch;
    writeSource(value);
    const key = day
      ? w.blood_ios_account_capture_day(
          book,
          day,
          flagsPtr,
          label.length,
          ptr,
          value.length,
          batchPtr,
          bytes,
          stamp,
        )
      : w.blood_ios_account_capture(
          book,
          parent?.id ?? 0,
          ptr,
          value.length,
          batchPtr,
          bytes,
          stamp,
        );
    if (!key)
      return { error: "Could not add this note. Your text is still here." };
    const previous = count,
      uuid = new Map();
    indexRows();
    // Blood consumes a suffix of the UUID batch. Walk only the new rows,
    // never assign an unused candidate to an existing parent.
    const row = byId.get(key);
    for (let added = row; uuid.size < count - previous; added = added.parent) {
      added.uuid = ids.pop();
      uuid.set(added.id, added.uuid);
    }
    const step = { size: uuid.size, uuid };
    remember(step);
    return { row, step, createdAt: Number(stamp) };
  }
  function installCalendar(chooseDate) {
    const strip = add(main, "section"),
      placeholder = add(main, "section");
    destination.after(strip);
    tree.after(placeholder);
    const { entry, label } = emptyDate(host, placeholder);
    const recovery = add(placeholder, "section");
    recovery.id = "dayRecovery";
    recovery.hidden = true;
    const alert = add(recovery, "output");
    alert.role = "alert";
    const warning = add(alert, "span");
    warning.id = "dayWarning";
    const feedback = add(recovery, "p");
    feedback.role = "status";
    feedback.id = "dayFeedback";
    const retry = button(recovery, "Retry entry", () => {
      entry.focus({ preventScroll: true });
      commit();
    });
    const copy = copyDraft(button, recovery, entry, (message) => {
      feedback.textContent = message || "Entry copied.";
    });
    button(recovery, "Keep draft & go Home", () => {
      if (checking || composing || recovery.hidden) return;
      keep(selected, entry.value);
      entry.value = "";
      report();
      goBack(true);
    });
    const notice = add(document.body, "div");
    notice.id = "dayDraft";
    $("#localStrip").before(notice);
    const summary = add(notice, "span");
    summary.role = "status";
    summary.id = "daySummary";
    const review = button(notice, "Review entry", () =>
      openDay(drafts.keys().next().value),
    );
    review.setAttribute("aria-describedby", summary.id);
    function remind() {
      notice.hidden = !recovery.hidden || !drafts.size;
      if (notice.hidden) return;
      const [day, draft] = drafts.entries().next().value;
      const count =
        drafts.size === 1 ? "Unsaved entry" : drafts.size + " unsaved entries";
      const date = calendarDate(day).toLocaleDateString("en-US", {
        dateStyle: "medium",
      });
      summary.replaceChildren();
      add(summary, "strong", count);
      add(summary, "time", date).dateTime = iso(day);
      summary.append(
        draft.volatile ? " · Copy before reload" : " · This tab only",
      );
    }
    // The shared --keyboard inset handles the bottom of the visual viewport.
    // iOS can also pan the top edge when a textarea receives focus.
    function revealRecovery() {
      if (recovery.hidden || visualViewport?.scale > 1) return;
      document.body.style.setProperty(
        "--draft-top",
        (visualViewport?.offsetTop ?? 0) + "px",
      );
      main.toggleAttribute(
        "data-short-draft",
        (visualViewport?.height ?? innerHeight) <= 480,
      );
      recovery.scrollIntoView({ block: "nearest" });
    }
    visualViewport?.addEventListener("resize", revealRecovery);
    visualViewport?.addEventListener("scroll", revealRecovery);
    new ResizeObserver(revealRecovery).observe(placeholder);
    const badge = document.createElement("time");
    function decorate() {
      if (!root?.line || !selected || title(root) === longDate(selected))
        return badge.remove();
      badge.dataset.dailyDate = badge.dateTime = iso(selected);
      badge.title = badge.ariaLabel = longDate(selected);
      dateBadge(badge, selected, true);
      if (badge.parentNode !== root.line) root.line.append(badge);
    }
    let selected = 0,
      checking,
      split = false,
      trailingRoot;
    const lookup = (day) => byId.get(w.blood_ios_day(book, day, 0));
    function hasContent(day) {
      const row = lookup(day);
      return row && row.end > row.index + 1;
    }
    function focus(write = false) {
      if (write && root && placeholder.hidden && !storage.stale) {
        const blank = w.blood_ios_day_blank(book, root.id);
        if (blank) return show(blank, { a: 0, b: 0 });
        if (canCapture(root)) {
          trailingRoot = root;
          render();
        }
      }
      if (placeholder.hidden) return back.focus({ preventScroll: true });
      entry.focus({ preventScroll: true });
      revealWhenMeasured(entry, () =>
        recovery.hidden
          ? entry.scrollIntoView({ block: "nearest" })
          : revealRecovery(),
      );
    }
    function blocked() {
      if (placeholder.hidden || !entry.value.trim()) return false;
      if (!recovery.hidden)
        feedback.textContent =
          "To leave, choose Keep draft & go Home. Return to this date to retry.";
      entry.focus({ preventScroll: true });
      if (recovery.hidden) entry.scrollIntoView({ block: "nearest" });
      else revealRecovery();
      return true;
    }
    tree.addEventListener("focusin", () => {
      if (!trailingRoot || composing || entry.value.trim()) return;
      trailingRoot = undefined;
      placeholder.hidden = true;
      append.hidden = !canCapture(root);
    });
    function openDay(day, write = false) {
      if (
        !daily ||
        composing ||
        !localOutline(true) ||
        $("dialog[open]") ||
        blocked()
      )
        return;
      if (selected === day) render();
      else zoom(null, activeRow(), null, day);
      if (selected === day) focus(write);
    }
    const draw = weekStrip(
      host,
      strip,
      picker,
      {
        get selected() {
          return selected;
        },
        insert: openDay,
        hasContent,
      },
      (month) => chooseDate(selected, openDay, month),
      () => openDay(today()),
    );
    // A reload between checkpoint and receipt cleanup must not offer the
    // same row for insertion again. Only inspect this copy's dated drafts.
    const prefix = preferenceKey("day:"),
      drafts = new Map();
    try {
      for (const key of Object.keys(sessionStorage)) {
        if (!key.startsWith(prefix)) continue;
        const day = Number(key.slice(prefix.length));
        if (
          key !== prefix + day ||
          day < 10000000 ||
          day >= 100000000 ||
          dayKey(calendarDate(day)) !== day
        )
          continue;
        try {
          const kept = JSON.parse(sessionStorage.getItem(key));
          if (!isString(kept?.value) || !kept.value.trim()) continue;
          if (resolve(kept.uuid)) sessionStorage.removeItem(key);
          else drafts.set(day, kept);
        } catch {
          /* One unreadable entry must not hide the other dates. */
        }
      }
    } catch {
      /* Session storage is unavailable. Keep drafts in this document. */
    }
    remind();
    function keep(day, value, uuid) {
      // Put a reviewed date last so keeping it exposes the next draft.
      drafts.delete(day);
      const draft = { value, uuid };
      if (value && !uuid) drafts.set(day, draft);
      try {
        if (value) sessionStorage.setItem(prefix + day, JSON.stringify(draft));
        else sessionStorage.removeItem(prefix + day);
      } catch {
        draft.volatile = true;
      }
    }
    function report(message = "") {
      recovery.hidden = !message;
      split = false;
      warning.replaceChildren();
      feedback.textContent = "";
      copy.textContent = copy.ariaLabel = "Copy text";
      if (message) {
        add(warning, "strong", "Not saved · This entry is only in this tab.");
        add(warning, "span", message);
        if (drafts.get(selected)?.volatile)
          warning.append(
            " Copy the text before reloading. This tab can’t store drafts.",
          );
        entry.setAttribute("aria-describedby", "dayWarning dayFeedback");
        retry.disabled = false;
        requestAnimationFrame(revealRecovery);
      } else {
        entry.removeAttribute("aria-describedby");
        main.removeAttribute("data-short-draft");
      }
      remind();
      refreshHistory();
    }
    function render() {
      const key =
        daily && (emptyDay || (root && w.blood_ios_day_key(book, root.id)));
      const day = key >= 10000000 && key < 100000000 ? key : 0;
      // A structure change replaces the indexed root. Never carry a temporary
      // writing line into another page or keep it beside the committed row.
      if (root !== trailingRoot || day !== selected) trailingRoot = undefined;
      const blank =
        day &&
        (emptyDay ||
          trailingRoot ||
          (root.end === root.index + 1 && canCapture(root)));
      if (day !== selected || !blank) {
        checking = null;
        entry.value = "";
        report();
      }
      selected = day;
      draw(day);
      decorate();
      // Another tab may have populated this date while our first save was
      // refused. Keep the recovered text separate from the other tab's row.
      if (day && !entry.value && drafts.has(day)) {
        entry.value = drafts.get(day).value;
        report(
          "Unsaved entry restored. Retry or copy the text before closing this tab.",
        );
      }
      placeholder.hidden = !blank && !entry.value;
      if (placeholder.hidden) return;
      append.hidden = true;
      label(day, !!root);
    }
    // Read the latest selection and text *after* checking the saved head.
    // New input, a canceled composition or a cleared field may supersede the
    // first event. Never freeze the textarea or splice in just event.data.
    async function commit(typing = false) {
      if (composing || placeholder.hidden || !selected) return;
      const day = selected;
      keep(day, entry.value.trim() && entry.value);
      if (!entry.value.trim()) {
        checking = null;
        report();
        return;
      }
      if (checking) {
        checking.typing &&= typing;
        return;
      }
      const request = (checking = { typing });
      retry.disabled = true;
      const revision = storage.edits;
      try {
        await storage.checkRevision(revision);
      } catch {
        if (checking === request) {
          checking = null;
          report(
            "Couldn’t verify this copy. Copy your entry before reloading.",
          );
        }
        return;
      }
      if (checking !== request) return;
      checking = null;
      retry.disabled = false;
      if (
        composing ||
        selected !== day ||
        placeholder.hidden ||
        !entry.value.trim()
      )
        return;
      if (
        !localOutline(true) ||
        revision !== storage.edits ||
        storage.stale ||
        $("dialog[open]")
      )
        return report("The outline changed. Check this date and retry.");
      const value = entry.value,
        range = rangeOf(entry);
      if (value.length > 16384)
        return report("Shorten this entry to 16,384 UTF-16 units.");
      const { row, error, step } = captureRow(value, day);
      if (error) return report(error);
      step.inlineDay = day;
      const enter = split;
      keep(day, value, row.uuid);
      pending.set(row.uuid, day);
      storage.save();
      finishStructure(row.id, range);
      // Mount and focus break the previous run. Resume only ordinary typing,
      // never paste, IME, Retry or Quick add.
      if (request.typing && range.a === value.length)
        w.blood_ios_continue_day(book, row.id, Date.now() >>> 0);
      if (enter) structure(row, 7, row.line.querySelector(rowEditor));
    }
    // A failed checkpoint leaves the real editable row in the book. Retry
    // in the save strip writes that row, never a second daily capture.
    const pending = new Map();
    function edited(uuid, value) {
      const day = pending.get(uuid);
      if (day && !drafts.has(day)) keep(day, value, uuid);
    }
    function forget(removed) {
      for (const uuid of removed.values()) {
        edited(uuid, "");
        pending.delete(uuid);
      }
    }
    $("#localState").addEventListener("localsaved", () => {
      for (const uuid of pending.keys()) edited(uuid, "");
      pending.clear();
    });
    entry.addEventListener("compositionstart", () => {
      composing = true;
    });
    function input(typing = false) {
      // After a refusal, editing or manually selecting the text must not
      // silently submit another capture. Retry or Return explicitly commits.
      if (recovery.hidden || !entry.value.trim()) return commit(typing);
      keep(selected, entry.value);
      copy.textContent = copy.ariaLabel = "Copy text";
      feedback.textContent = "";
    }
    entry.addEventListener("compositionend", () => {
      composing = false;
      queueMicrotask(() => input());
    });
    entry.oninput = (e) => {
      if (!composing && !e.isComposing) input(e.inputType === "insertText");
    };
    entry.onkeydown = (e) => {
      if (composing || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        entry.blur();
      }
      if (e.key === "Enter") {
        e.preventDefault();
        split = !!checking;
        commit();
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        entry.value &&
        ["z", "y"].includes(e.key.toLowerCase())
      ) {
        e.stopPropagation();
        if (!recovery.hidden) {
          e.preventDefault();
          blocked();
        }
      }
    };
    entry.onbeforeinput = (e) => {
      if (composing || e.isComposing) return;
      if (
        !recovery.hidden &&
        ["historyUndo", "historyRedo"].includes(e.inputType)
      ) {
        e.preventDefault();
        blocked();
        return;
      }
      if (e.inputType === "insertLineBreak") {
        e.preventDefault();
        split = !!checking;
        commit();
      }
    };
    addEventListener("beforeunload", (e) => {
      if (drafts.size || (!placeholder.hidden && entry.value.trim())) {
        e.preventDefault();
        e.returnValue = true;
      }
    });
    return {
      lookup,
      hasContent,
      render,
      focus,
      blocked,
      openDay,
      edited,
      forget,
      decorate,
      redrawWeek: () => draw(selected),
      get hasDraft() {
        return !!(entry.value || drafts.size || checking);
      },
      get refused() {
        return !recovery.hidden;
      },
      get selected() {
        return selected;
      },
    };
  }
  function weekSetting(calendar, redraw) {
    const field = add(calendar, "fieldset");
    field.id = "weekStart";
    add(field, "legend", "Week starts on");
    const options = add(field, "div");
    const choices = ["Sunday", "Monday"].map((label, i) =>
      button(options, label, () => change(i)),
    );
    const help = add(
      field,
      "p",
      "Regroups Daily notes in this outline. Dates and text stay the same.",
    );
    help.id = "weekHelp";
    field.setAttribute("aria-describedby", help.id);
    const notice = add(field, "output");
    notice.role = "alert";
    function reflect() {
      const first = picker.weekStart();
      choices.forEach((item, i) => (item.ariaPressed = String(i === first)));
    }
    async function change(target) {
      if (field.disabled || !calendar.open || target === picker.weekStart())
        return;
      const revision = storage.edits;
      field.disabled = true;
      notice.textContent = "";
      try {
        try {
          await storage.checkRevision(revision);
        } catch {
          notice.textContent =
            "Couldn’t verify this copy. Check for unsaved edits or changes in another tab.";
          return;
        }
        if (
          !calendar.open ||
          composing ||
          !localOutline(true) ||
          calendarView?.blocked() ||
          revision !== storage.edits
        )
          return;
        const needed = w.blood_ios_week_start_needed(book, target);
        if (needed < 0) {
          notice.textContent =
            "Can’t regroup Daily safely. Check for renamed headings, moved days, locks or mirrors.";
          return;
        }
        let ids;
        try {
          ids = Array.from({ length: needed }, () => crypto.randomUUID());
        } catch {
          notice.textContent = "Couldn’t create IDs for the new headings.";
          return;
        }
        const bytes = new TextEncoder().encode(ids.join(""));
        // The plan may span years. Do not write the batch into a row-sized buffer.
        const batch =
          reserve(count + needed) &&
          (needed ? w.blood_alloc(bytes.length, 16) : ptr);
        if (!batch) {
          notice.textContent = "Not enough memory to regroup Daily.";
          return;
        }
        let result;
        try {
          new Uint8Array(w.memory.buffer, batch, bytes.length).set(bytes);
          result = w.blood_ios_set_week_start(
            book,
            target,
            batch,
            bytes.length,
            BigInt(Date.now()),
          );
        } finally {
          if (needed) w.blood_free(batch, bytes.length);
        }
        if (!result) {
          notice.textContent = "Couldn’t regroup Daily. Nothing changed.";
          return;
        }
        if (result === 2) return;
        const origin = activeRow();
        indexRows();
        // UUID order is not preorder. Keep drafts addressed to these headings
        // on their original IDs even if Undo frees a slot for another note.
        for (const id of ids) resolve(id).uuid = id;
        remember({ week: true });
        finishStructure(origin?.id);
        reflect();
        redraw();
        if (!(await storage.saveAndWait()))
          notice.textContent =
            "Not saved. Close the calendar and retry or back up this tab.";
      } finally {
        field.disabled = false;
        if (calendar.open) {
          choices[target].focus({ preventScroll: true });
          if (notice.textContent) notice.scrollIntoView({ block: "nearest" });
        }
      }
    }
    reflect();
    return field;
  }
  function installQuickAdd() {
    const quick = picker.action(actions, "Quick add", "add", () => start());
    quick.title = "Quick add (Q)";
    quick.ariaKeyShortcuts = "q";
    quick.className = "desktop";
    open.before(quick);
    const phone = picker.icon(
      button(more, "Quick add", () => start()),
      "add",
    );
    phone.className = "phone";
    more.prepend(phone);
    phone.ariaHasPopup = quick.ariaHasPopup = "dialog";
    const dialog = add(document.body, "dialog");
    dialog.id = "capture";
    dialog.className = "sheet";
    dialog.ariaLabel = "Quick add";
    const head = add(dialog, "header");
    const dest = button(
      head,
      "",
      () =>
        openFind(dest, null, (row) => {
          if (row?.calendar)
            return chooseDate(target < 0 ? -target : today(), (day) =>
              selectTarget(-day),
            );
          // Existing transport keys survive moves and reopening. Appended slots
          // can be reused after Undo, so retain their UUID, never their position.
          selectTarget(row?.uuid ?? row?.id ?? 0);
        }),
      "Choose destination",
    );
    function selectTarget(ref) {
      inserted = undefined;
      target = ref;
      update();
      draft.focus();
    }
    dest.ariaHasPopup = "dialog";
    const done = button(head, "Done", () => save(false));
    const draft = add(dialog, "textarea");
    Object.assign(draft, {
      ariaLabel: "Quick add draft",
      rows: 4,
      dir: "auto",
      autofocus: true,
    });
    const receipt = add(dialog, "div");
    receipt.role = "status";
    const feedback = add(dialog, "output");
    feedback.role = "status";
    const updateRecovery = draftRecovery(host, dialog, draft, feedback);
    const footer = add(dialog, "footer");
    const close = button(footer, "Close", () => dialog.close());
    const another = picker.icon(
      button(footer, "Save & add another", () => save(true)),
      "add",
    );
    another.onmousedown = (e) => e.preventDefault();
    const draftKey = preferenceKey("draft");
    let target = 0,
      inserted,
      missing,
      waiting = false,
      volatile = false,
      typing = false;
    try {
      const kept = JSON.parse(sessionStorage.getItem(draftKey));
      if (isString(kept?.value) && kept.value.trim()) {
        if (isString(kept.inserted) && resolve(kept.inserted))
          sessionStorage.removeItem(draftKey);
        else {
          draft.value = kept.value;
          target = kept.destination;
        }
      }
    } catch {
      /* update() warns if the draft can only live in this tab. */
    }
    // Negative targets are pinned local dates, not row keys. Only Blood's
    // side index identifies a day: its title, parent and position can change.
    const canSetWeek =
      w.blood_ios_week_start &&
      w.blood_ios_week_start_needed &&
      w.blood_ios_set_week_start;
    function chooseDate(selected, insert, month = calendarDate(selected)) {
      if (composing || !localOutline(true) || calendarView?.blocked()) return;
      const calendar = add(document.body, "dialog");
      calendar.id = "monthPicker";
      calendar.className = "sheet";
      calendar.ariaLabel = "Calendar";
      calendar.setAttribute("closedby", "any");
      // A redraw replaces the strip's trigger, so the dialog can't restore
      // keyboard focus to the original element on dismissal.
      const fromStrip = document.activeElement.closest("#week");
      calendar.onclose = () => {
        calendar.remove();
        if (
          fromStrip &&
          document.activeElement === document.body &&
          !$("dialog[open]")
        )
          fromStrip
            .querySelector("header div button")
            ?.focus({ preventScroll: true });
      };
      // A nested destination picker only chooses a date. Never change the
      // outline while Quick add owns the draft and its destination.
      const setting =
        canSetWeek && !dialog.open && weekSetting(calendar, () => show(month));
      const close = button(calendar, "Close", () => calendar.close());
      function show(date) {
        month = date;
        if (daily && insert)
          picker.monthGrid(calendar, date, show, {
            selected,
            hasContent: calendarView.hasContent,
            insert(day) {
              calendar.close();
              insert(day);
            },
          });
        if (setting) calendar.append(setting);
        calendar.append(close);
      }
      show(month);
      if (setting && !insert)
        setting.querySelector("[aria-pressed=true]").autofocus = true;
      calendar.showModal();
    }
    openWeek = canSetWeek && (() => chooseDate(today()));
    const setting =
      openWeek &&
      picker.icon(button(more, "Week starts on…", openWeek), "calendar");
    if (setting) {
      setting.ariaHasPopup = "dialog";
      phone.after(setting);
    }
    // Keep one calendar and its draft/rollover listeners for the document.
    // A disabled launch only installs them on the first explicit enable.
    let icon, choose;
    applyDaily = () => {
      if (setting) setting.hidden = daily;
      if (calendarView) {
        icon.hidden = choose.hidden = !daily;
        calendarView.render();
        placeHistory();
        return;
      }
      if (!daily) return;
      calendarView = installCalendar(chooseDate);
      icon = picker.action(actions, "Today's daily note", "calendar", () =>
        calendarView.openDay(today(), true),
      );
      icon.id = "today";
      icon.title = "Today";
      find.before(icon);
      choose = picker.icon(
        button(more, "Go to date", () => {
          chooseDate(calendarView.selected || today(), calendarView.openDay);
        }),
        "calendar",
      );
      choose.ariaHasPopup = "dialog";
      phone.after(choose);
      // Below 390px the two history buttons would overlap Back and Home.
      // Keep their shortcuts and use the local pilot's More placement.
      const narrow = matchMedia("(max-width:389px)");
      placeHistory = () => {
        if (daily && narrow.matches) choose.after(undo, redo);
        else actions.prepend(undo, redo);
        for (const item of [undo, redo])
          item.classList.toggle("snapshotHistory", !daily || !narrow.matches);
      };
      narrow.addEventListener("change", () => {
        if (!$("#editingBar:not([hidden])")) placeHistory();
      });
      placeHistory();
      observeLocalDay(() => {
        icon.dataset.day = today() % 100;
        if (daily) calendarView.render();
        if (dialog.open && target < 0 && !waiting) update();
      });
    };
    applyDaily();
    function update(error) {
      const parent = resolve(target);
      missing = target < 0 ? !daily : target !== 0 && !canCapture(parent);
      const label =
        target < 0
          ? dateTarget(-target)
          : missing
            ? "Choose another destination"
            : parent
              ? shortTitle(parent)
              : "Home";
      dest.replaceChildren("Add to ");
      dest.dataset.quickAddDest = label;
      add(dest, "span", label).className = parent ? "words" : "";
      picker.icon(dest, "down");
      updateDraft(error);
    }
    function updateDraft(error) {
      const value = draft.value,
        nonempty = !!value.trim(),
        long = value.length > 16384;
      const retry = !!resolve(inserted);
      try {
        if (nonempty)
          sessionStorage.setItem(
            draftKey,
            JSON.stringify({ value, destination: target, inserted }),
          );
        else sessionStorage.removeItem(draftKey);
        volatile = false;
      } catch {
        volatile = true;
      }
      draft.readOnly = dest.disabled = waiting || retry;
      close.disabled = waiting;
      close.textContent = close.ariaLabel =
        nonempty && !retry ? "Keep draft" : "Close";
      done.textContent = done.ariaLabel =
        retry && !waiting ? "Retry save" : "Done";
      done.disabled =
        waiting ||
        (nonempty && (storage.stale || (!retry && (missing || long))));
      another.disabled = done.disabled || retry || !nonempty;
      feedback.dataset.kind = waiting ? "status" : "error";
      feedback.textContent =
        error ||
        (waiting
          ? "Saving locally…"
          : storage.stale
            ? "Another tab changed this outline. Copy your draft before reloading."
            : retry
              ? "Not saved to your outline. Copy your text before closing this tab."
              : missing && target < 0
                ? "Daily notes is off. Choose another destination."
                : missing
                  ? "That destination is unavailable. Choose another note."
                  : long
                    ? "Shorten this note to 16,384 UTF-16 units."
                    : volatile && nonempty
                      ? "Only in this tab. Copy your draft before reloading."
                      : "");
      receipt.hidden = !!feedback.textContent;
      updateRecovery(waiting);
    }
    const defaultTarget = () => (daily ? -today() : 0);
    function start() {
      if (
        composing ||
        $("dialog[open]") ||
        !localOutline(true) ||
        calendarView?.blocked()
      )
        return;
      toast.hidden = true;
      receipt.replaceChildren();
      if (!draft.value.trim()) {
        draft.value = "";
        target = defaultTarget();
      }
      update();
      dialog.showModal();
      draft.focus();
    }
    function clear() {
      inserted = undefined;
      draft.value = "";
      target = defaultTarget();
      update();
    }
    $("#localState").addEventListener("localsaved", () => {
      if (waiting || !inserted) return;
      // Retry in the strip or a later edit can finish a write outside the
      // sheet. Undo keeps the draft; only that exact UUID can acknowledge it.
      if (resolve(inserted)) clear();
      else update();
    });
    function fail(message) {
      waiting = false;
      update(message);
    }
    async function save(again) {
      if (
        !dialog.open ||
        waiting ||
        done.disabled ||
        typing ||
        composing ||
        !localOutline(true)
      )
        return;
      const value = draft.value;
      if (!value.trim()) {
        if (!again) dialog.close();
        return;
      }
      waiting = true;
      update();
      let row = resolve(inserted);
      if (!row) {
        const revision = storage.edits;
        try {
          await storage.checkRevision(revision);
        } catch {
          return fail(
            "Couldn’t verify this copy. Keep your draft and check the saved outline.",
          );
        }
        const parent = resolve(target),
          day = target < 0 ? -target : 0;
        if (
          !dialog.open ||
          !localOutline(true) ||
          revision !== storage.edits ||
          (day ? !daily : target !== 0 && !canCapture(parent))
        )
          return fail(
            "The outline changed. Check the destination and try again.",
          );
        const origin = activeRow(),
          top = main.scrollTop;
        const result = captureRow(value, day, parent);
        if (result.error) return fail(result.error);
        row = result.row;
        inserted = row.uuid;
        finishStructure(origin?.id);
        if (top && origin)
          main.scrollTop = top + byId.get(origin.id).top - origin.top;
        update(); // Persist the UUID before starting the transaction, including on reload.
      }
      // A failed transaction leaves a real, undoable row in the live book.
      // Retry the checkpoint, never the append.
      if (!(await storage.saveAndWait())) return fail();
      waiting = false;
      if (again) {
        const entry = add(receipt, "p", "Added to ");
        add(entry, "span", dest.dataset.quickAddDest).className =
          target <= 0 ? "" : "words";
        add(entry, "span", " · " + value).className = "words";
        clear();
        receipt.scrollTop = receipt.scrollHeight;
        draft.focus();
      } else {
        clear();
        dialog.close();
        placementNotice(row, "capture");
      }
    }
    draft.oninput = () => {
      inserted = undefined;
      updateDraft();
    };
    draft.addEventListener("compositionstart", () => {
      typing = true;
    });
    draft.addEventListener("compositionend", () => {
      typing = false;
    });
    let softBreak = false,
      touch;
    draft.onkeydown = (e) => {
      softBreak = e.shiftKey && e.key === "Enter";
      if (
        e.key === "Enter" &&
        !softBreak &&
        !typing &&
        !e.isComposing &&
        e.keyCode !== 229
      ) {
        e.preventDefault();
        if (!e.repeat) save(e.metaKey || e.ctrlKey);
      }
    };
    draft.onkeyup = () => {
      softBreak = false;
    };
    draft.onbeforeinput = (e) => {
      if (
        e.inputType === "insertLineBreak" &&
        !typing &&
        !e.isComposing &&
        !softBreak
      ) {
        e.preventDefault();
        save(false);
      }
    };
    function dismiss() {
      if (waiting || typing) return;
      if (!draft.value.trim() || draft.readOnly) dialog.close();
      else save(false);
    }
    dialog.oncancel = (e) => {
      e.preventDefault();
      dismiss();
    };
    dialog.onclick = (e) => {
      if (e.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (
        e.clientX < box.left ||
        e.clientX > box.right ||
        e.clientY < box.top ||
        e.clientY > box.bottom
      )
        dismiss();
    };
    dialog.ontouchstart = (e) => {
      touch =
        e.touches.length === 1 &&
        (e.target === dialog || head.contains(e.target)) &&
        e.touches[0];
    };
    dialog.ontouchend = (e) => {
      if (touch && e.changedTouches[0].clientY - touch.clientY > 70) {
        e.preventDefault();
        dismiss();
      }
      touch = null;
    };
    addEventListener("beforeunload", (e) => {
      if (volatile && draft.value.trim()) {
        e.preventDefault();
        e.returnValue = true;
      }
    });
    document.addEventListener("keydown", (e) => {
      if (
        e.key.toLowerCase() !== "q" ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        composing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.target.isContentEditable ||
        e.target.closest("input,textarea,select") ||
        $("dialog[open]")
      )
        return;
      e.preventDefault();
      if (!e.repeat) start();
    });
    return start;
  }
  // Borrow non-overlapping slices of the row and flag scratch only for
  // this synchronous call. Both lengths and the result are UTF-16 units.
  function filter(query, term, mode) {
    writeSource(query);
    writeSource(term, flagsPtr);
    return (
      w.blood_ios_filter(
        ptr,
        query.length,
        flagsPtr,
        term.length,
        mode,
        ptr + queryLimit * 2,
        queryLimit,
      ) >>> 0
    );
  }
  function editFilter(query, term, mode) {
    const n = filter(query, term, mode);
    return n > queryLimit
      ? null
      : decode.decode(
          new Uint16Array(w.memory.buffer, ptr + queryLimit * 2, n),
        );
  }
  function suggestRemovals(container, query, conditions, total, remove) {
    const options = [];
    for (const item of conditions) {
      const next = editFilter(query, item.term, 3)?.trim();
      if (!next) continue;
      const count = total(next);
      if (count) options.push({ item, next, count });
    }
    for (const { item, next, count } of options
      .sort((a, b) => b.count - a.count)
      .slice(0, 2)) {
      const label = `Remove “${item.label}”`;
      const matches = count === 1 ? "1 match" : `${count} matches`;
      const action = button(
        container,
        label,
        (e) => remove(item, next, e),
        `${label}, ${matches}`,
      );
      add(action, "small", matches);
    }
  }
  function showInOutline({ query, all, conditions, branch }, e) {
    clearOutline(false);
    const from = activeRow(),
      top = main.scrollTop;
    // A Home search from a zoom is a visit, not a permanent change of
    // scope. Clear and Back both return to the branch and its old scroll.
    let visit;
    if (all && (root || emptyDay)) {
      zoom(null, from);
      visit = visits.at(-1);
    }
    outlineSearch = {
      query,
      all,
      conditions,
      branch,
      visit,
      from: from?.uuid ?? from?.id,
      top,
    };
    searchBar.hidden = destination.hidden = true;
    if (!saved) queryLabel.textContent = query;
    startPage();
    refreshOutline();
    // Keyboard and assistive activation need a predictable next Tab stop.
    // A pointer should not inherit the text input's visible focus ring.
    if (!e.detail)
      (outlineSearch ? editQuery : find).focus({ preventScroll: true });
  }
  function captureFindTarget() {
    const field = document.activeElement;
    const line = tree.contains(field) && field.closest(".line");
    // Inline mirror children aren't the enclosing occurrence. Leave their
    // commands in More, which also captures and validates the preview path.
    if (line && field.closest(".inlineChildren")) return {};
    if (!line || !field.matches("[role=textbox]")) return { row: root };
    const row = byId.get(+line.dataset.id);
    if (row?.line !== line) return {};
    const editor = field.matches(editorSelector) && {
      field,
      range: rangeOf(field),
      id: row.id,
    };
    return { row, field, editor };
  }
  const scribbling = () =>
    document.documentElement.classList.contains("scribble");
  const mediaRoute = location.href,
    mediaPreference = "dotflowy:pilot:plugin:embeds";
  function embedsEnabled() {
    if (locked("embeds")) return false;
    try {
      return localStorage.getItem(mediaPreference) !== "off";
    } catch {
      return false;
    }
  }
  function mediaAvailable() {
    return (
      plugins.embeds &&
      !scribbling() &&
      !storage.stale &&
      location.href === mediaRoute &&
      positionLocal() &&
      embedsEnabled()
    );
  }
  // Permission belongs only to a mounted player. Never store it with the
  // source, in history, or on the URL shared by two unrelated occurrences.
  function renderPlayer(row, text) {
    const line = row.line,
      field = line.querySelector(rowEditor);
    line.querySelector(".embedBody")?.remove();
    if (!field || !mediaAvailable()) return;
    writeSource(text);
    const n = w.blood_ios_embed(ptr, text.length, flagsPtr, 2048);
    if (!n || n > 2048) return;
    const media = add(line, "div");
    media.className = "embedBody";
    media.id = "player" + row.id;
    offerPlayer(
      media,
      utf8.decode(new Uint8Array(w.memory.buffer, flagsPtr, n)),
      (event) => {
        if (
          !trustedActivation(event) ||
          composing ||
          $("dialog[open]") ||
          !mediaAvailable() ||
          !media.isConnected ||
          row.line !== line ||
          byId.get(row.id) !== row ||
          visible[row.slot] !== row ||
          !line.contains(media) ||
          valueOf(field) !== text ||
          field.parentNode?.dataset.value !== text ||
          read(row).text !== text ||
          w.blood_ios_kind(book, row.id) !== 5
        )
          return false;
        revokePlayer(line);
        if (event.currentTarget.hasAttribute("aria-expanded"))
          requestAnimationFrame(() => {
            if (media.isConnected && media.querySelector("iframe"))
              media.scrollIntoView({ block: "nearest" });
          });
        return true;
      },
    );
    if (!media.childElementCount) media.remove();
  }
  function revokePlayer(except) {
    const line = tree.querySelector(".embedBody iframe")?.closest(".line");
    if (!line || line === except) return;
    const row = byId.get(+line.dataset.id);
    if (row?.line === line) renderPlayer(row, read(row).text);
    else line.querySelector(".embedBody").remove();
  }
  function refreshPlayers() {
    $("#snapshotMarker[data-display][open]")?.close("expired");
    bulletActions.querySelector("[data-display]")?.remove();
    for (const line of tree.querySelectorAll(".line[data-embed]")) {
      const row = byId.get(+line.dataset.id);
      if (row?.line === line) renderPlayer(row, read(row).text);
    }
  }
  if (hasMedia) {
    tree.addEventListener("focusin", (e) => {
      // Don't collapse an earlier iframe midway through a tap on another
      // player. Its own click handler revokes before inserting the new one.
      if (!e.target.closest(".embedBody"))
        revokePlayer(e.target.closest(".line"));
    });
    tree.addEventListener("compositionstart", () => revokePlayer());
    addEventListener("pagehide", () => revokePlayer());
    addEventListener("hashchange", refreshPlayers);
    addEventListener("popstate", refreshPlayers);
    window.navigation?.addEventListener("currententrychange", refreshPlayers);
    addEventListener("storage", (e) => {
      if (e.key === mediaPreference || e.key === null) {
        plugins.embeds = embedsEnabled();
        refreshPlayers();
      }
    });
    new MutationObserver(refreshPlayers).observe(document.documentElement, {
      attributeFilter: ["class", "data-text-size"],
    });
  }
  const tags =
    portableMarks && find && w.blood_ios_filter && localOutline(true);
  const tagPalette = [
    "No color",
    "Red",
    "Orange",
    "Yellow",
    "Green",
    "Teal",
    "Blue",
    "Indigo",
    "Purple",
    "Pink",
  ];
  const { tagColors, tintTag } = host;
  if (tags) {
    tagColors.clear(); // Don't carry the pilot demo's #trips choice into a local outline.
    for (const pair of preferences("tag-colors")) {
      if (!Array.isArray(pair)) continue;
      const [key, index] = pair;
      if (
        isString(key) &&
        key.startsWith("#") &&
        Number.isInteger(index) &&
        index > 0 &&
        index < tagPalette.length
      )
        tagColors.set(key.toLowerCase(), index);
    }
    installTags();
  }
  function singleTag(query) {
    // Match the complete query with Blood's chip grammar, not a title or
    // the currently mounted results (which may be empty or virtualized).
    if (!query.startsWith("#")) return false;
    writeSource(query);
    new Uint32Array(w.memory.buffer, ptr + 32768, 2).fill(0xffffffff);
    return (
      w.blood_ios_style(
        ptr,
        query.length,
        0,
        0,
        ptr + 32768,
        2,
        flagsPtr,
        query.length,
        disabledPlugins(),
      ) &&
      new Uint16Array(w.memory.buffer, flagsPtr, query.length).every(
        (flag) => flag === 8192,
      )
    );
  }
  function describeTag(chip) {
    if (scribbling()) {
      for (const attr of [
        "role",
        "title",
        "tabindex",
        "aria-pressed",
        "aria-keyshortcuts",
      ])
        chip.removeAttribute(attr);
      return;
    }
    // Keep the token editable; making it a contenteditable=false atom would
    // turn Backspace and arrow navigation into whole-tag operations.
    chip.role = "button";
    chip.tabIndex = 0;
    chip.title =
      "Filter by tag · Right-click, hold or press Shift+F10 for color";
    chip.ariaKeyShortcuts = "Shift+F10";
    chip.ariaPressed = String(
      !!tagQuery && !!(filter(tagQuery, chip.textContent, 0) & 1),
    );
  }
  function tagTarget(chip) {
    if ($("dialog[open]")) return;
    const view = root,
      search = outlineSearch,
      revision = storage.edits,
      route = location.href,
      query = tagQuery;
    const current = () =>
      !composing &&
      !scribbling() &&
      !storage.stale &&
      localOutline() &&
      !calendarView?.blocked() &&
      route === location.href &&
      view === root &&
      search === outlineSearch &&
      query === tagQuery &&
      revision === storage.edits;
    if (chip === filterColor)
      return {
        chip,
        term: query,
        valid: () =>
          current() &&
          chip.isConnected &&
          !filterStrip.hidden &&
          !chip.hidden &&
          search?.query === query,
      };
    const line = chip.closest(".line"),
      row = line && byId.get(+line.dataset.id);
    const body = chip.closest("[data-preview-key],.rowText");
    if (!row || !body) return;
    const source = body.dataset.previewKey
      ? byId.get(+body.dataset.previewKey)
      : row;
    const field = body.querySelector(editorSelector),
      term = chip.textContent;
    const at = Number(chip.dataset.start);
    const valid = () =>
      current() &&
      visible[row.slot] === row &&
      byId.get(row.id) === row &&
      row.line === line &&
      tree.contains(line) &&
      line.contains(body) &&
      body.contains(chip) &&
      chip.textContent === term &&
      chip.dataset.tagKey === term.toLowerCase() &&
      (!field || field.textContent === body.dataset.value) &&
      source &&
      byId.get(source.id) === source &&
      read(source).text.slice(at, at + term.length) === term;
    return { chip, term, valid };
  }
  function toggleTag({ term, valid }, e) {
    if (!valid() || $("dialog[open]")) return;
    const current = outlineSearch?.query ?? "";
    // Blood owns quoting, OR cleanup, mixed polarities and the query limit.
    const active = filter(current, term, 0) & 1;
    const query = editFilter(current, term, active ? 3 : 1);
    if (query === null) {
      status.textContent = "Couldn’t change this filter. Try a shorter search.";
      return;
    }
    // Release the old editor before projection can retain an unrelated row.
    if (tree.contains(document.activeElement)) document.activeElement.blur();
    if (!query) return clearOutline(!e.detail);
    showInOutline(
      {
        all: !root,
        branch: root?.uuid ?? root?.id,
        conditions: [],
        ...outlineSearch,
        query,
      },
      e,
    );
  }
  function pickTagColor({ chip, term, valid }) {
    if (!valid() || $("dialog[open]")) return;
    const key = term.toLowerCase(),
      selected = tagColors.get(key) ?? 0;
    let pending = selected,
      touch = false;
    const dialog = add(document.body, "dialog");
    dialog.id = "tagColor";
    dialog.ariaLabel = "Tag color";
    const header = add(dialog, "header");
    const sample = add(header, "bdi", term);
    sample.className = "tag";
    const label = add(header, "span");
    const grid = add(dialog, "div");
    function paint(index) {
      label.textContent = tagPalette[index];
      tintTag(sample, index);
      for (const tag of tree.querySelectorAll(".tag[data-tag-key]"))
        if (tag.dataset.tagKey === key) tintTag(tag, index);
    }
    function finish(index) {
      if (!dialog.open || !dialog.isConnected) return;
      if (index !== selected && valid()) {
        if (index) tagColors.set(key, index);
        else tagColors.delete(key);
        if (!store("tag-colors", [...tagColors]))
          status.textContent = "This tag color only applies in this tab.";
      }
      dialog.close();
    }
    // WebKit's click may not carry pointerType. Track this press, not the
    // device: a keyboard or mouse on a tablet still chooses immediately.
    grid.onpointerdown = (e) => {
      touch = e.pointerType === "touch";
    };
    grid.onpointercancel = () => {
      touch = false;
    };
    const items = tagPalette.map((name, index) => {
      const item = button(
        grid,
        "",
        (e) => {
          if (!dialog.open || !dialog.contains(item)) return;
          if (!touch && e.pointerType !== "touch") return finish(index);
          touch = false;
          if (!valid()) return dialog.close();
          items[pending].ariaPressed = "false";
          items[pending].firstChild.textContent = pending ? "#" : "∅";
          pending = index;
          item.ariaPressed = "true";
          item.firstChild.textContent = "✓";
          paint(pending);
        },
        name,
      );
      item.ariaPressed = String(selected === index);
      item.autofocus = selected === index;
      tintTag(
        add(item, "span", index === selected ? "✓" : index ? "#" : "∅"),
        index,
      );
      item.onpointerenter = (e) => {
        dialog.dataset.pointing = "";
        if (dialog.open && e.pointerType !== "touch") paint(index);
      };
      item.onfocus = () => {
        if (dialog.open) paint(index);
      };
      return item;
    });
    grid.onpointerleave = () => {
      if (dialog.open) paint(pending);
    };
    dialog.onkeydown = (e) => {
      touch = false;
      delete dialog.dataset.pointing;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -5, ArrowDown: 5 }[
        e.key
      ];
      if (!step) return;
      e.preventDefault();
      items[
        (items.indexOf(e.target) + step + items.length) % items.length
      ].focus();
    };
    // Escape, Scribble and programmatic close only restore; only a backdrop
    // click accepts the final touch choice, never a tap on dialog padding.
    dialog.onclick = (e) => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX >= r.right ||
        e.clientY < r.top ||
        e.clientY >= r.bottom
      )
        finish(pending);
    };
    function position() {
      const rect = chip.getBoundingClientRect(),
        viewport = visualViewport;
      const left = viewport?.offsetLeft ?? 0,
        top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? innerWidth),
        bottom = top + (viewport?.height ?? innerHeight);
      const y =
        rect.bottom + dialog.offsetHeight + 14 <= bottom
          ? rect.bottom + 6
          : rect.top - dialog.offsetHeight - 6;
      dialog.style.left =
        Math.max(
          left + 8,
          Math.min(right - dialog.offsetWidth - 8, rect.left),
        ) + "px";
      dialog.style.top =
        Math.max(top + 8, Math.min(bottom - dialog.offsetHeight - 8, y)) + "px";
    }
    dialog.onclose = () => {
      visualViewport?.removeEventListener("resize", position);
      paint(tagColors.get(key) ?? 0);
      dialog.remove();
    };
    paint(selected);
    dialog.showModal();
    position();
    visualViewport?.addEventListener("resize", position);
  }
  function installTags() {
    const selector = ".tag[data-tag-key][role=button]";
    let hold;
    function cancel() {
      clearTimeout(hold?.timer);
      hold = null;
    }
    tree.addEventListener(
      "pointerdown",
      (e) => {
        cancel();
        if (!e.target.matches(selector)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.isPrimary || e.pointerType !== "touch") return;
        const target = tagTarget(e.target);
        if (!target?.valid()) return;
        // WebKit can omit click after pointerdown cancellation. Suppress the
        // compatibility click even when a hold opens the dialog before release.
        e.target.ontouchend = (event) => event.preventDefault();
        hold = {
          target,
          x: e.clientX,
          y: e.clientY,
          id: e.pointerId,
          timer: setTimeout(() => {
            cancel();
            pickTagColor(target);
          }, 450),
        };
      },
      true,
    );
    tree.addEventListener("pointermove", (e) => {
      if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10)
        cancel();
    });
    tree.addEventListener("pointercancel", cancel);
    tree.addEventListener("pointerup", (e) => {
      if (!hold || e.pointerId !== hold.id) return;
      const { target } = hold;
      cancel();
      if (e.target === target.chip) toggleTag(target, { detail: 1 });
    });
    for (const type of ["click", "contextmenu", "keydown"])
      tree.addEventListener(
        type,
        (e) => {
          const context =
            type === "contextmenu" ||
            (type === "keydown" &&
              (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")));
          if (
            type === "keydown" &&
            !context &&
            (e.altKey ||
              e.metaKey ||
              e.ctrlKey ||
              !["Enter", " "].includes(e.key))
          )
            return;
          let chip = e.target.closest(selector);
          if (
            !chip &&
            type === "keydown" &&
            context &&
            e.target.matches(editorSelector) &&
            getSelection().isCollapsed
          ) {
            const at = rangeOf(e.target).a;
            chip = [...e.target.querySelectorAll(selector)].find(
              (tag) =>
                at >= +tag.dataset.start &&
                at <= +tag.dataset.start + tag.textContent.length,
            );
          }
          if (!chip) return;
          e.preventDefault();
          e.stopPropagation();
          cancel();
          if (e.repeat || e.isComposing || e.keyCode === 229) return;
          const target = tagTarget(chip);
          if (target) {
            if (context) pickTagColor(target);
            else toggleTag(target, e);
          }
        },
        true,
      );
    let hidden = scribbling();
    new MutationObserver(() => {
      if (hidden === scribbling()) return;
      hidden = scribbling();
      cancel();
      if (hidden) $("#tagColor[open]")?.close();
      for (const chip of tree.querySelectorAll(".tag[data-tag-key]"))
        describeTag(chip);
    }).observe(document.documentElement, { attributeFilter: ["class"] });
  }
  const creators =
    portableMarks && find && w.blood_ios_creator && localOutline(true);
  const external = new Set([
    "from:voicenotes",
    "from:sandbar",
    "from:shortcut",
    "from:dotflowy-cli",
  ]);
  const mask = (icon) => `url("data:image/png;base64,${icon.image}")`;
  function readCreator(key, mode) {
    // Pass the occurrence, not the preorder index. Blood resolves its source
    // and supplies the whole escaped query or nothing, never a partial term.
    const n = w.blood_ios_creator(book, key, mode, ptr, queryLimit);
    return n > 0 && n <= queryLimit
      ? decode.decode(new Uint16Array(w.memory.buffer, ptr, n))
      : "";
  }
  function creatorGlyph(type, query, label) {
    const mark = document.createElement(type);
    mark.className = "creator";
    mark.title = label;
    // Only Blood's complete, unquoted app queries identify known logos.
    const icon = icons[query] ?? icons.fallback;
    mark.style.setProperty("--creator-icon", mask(icon));
    if (icon.wide) mark.classList.add("wide");
    if (icon.full) mark.classList.add("full");
    if (!external.has(query)) mark.classList.add("ai");
    return mark;
  }
  function slideCreator(key) {
    if (!creators || scribbling()) return;
    // Only registered logos and canonical attribution. A legacy client's
    // name or quoted Find predicate can itself contain private notes.
    const query = readCreator(key, 1);
    if (!Object.hasOwn(icons, query)) return;
    const app = readCreator(key, 3);
    const label = external.has(query)
      ? readCreator(key, 2)
      : app && `Created by ${app}`;
    if (!label) return;
    const mark = creatorGlyph("span", query, label);
    mark.role = "img";
    mark.ariaLabel = label;
    return mark;
  }
  function creatorMark(body) {
    if (!creators || scribbling()) return;
    const parent = body.parentNode,
      key = +(parent.dataset.occurrence ?? parent.dataset.id);
    const name = readCreator(key, 0);
    if (!name) return;
    const query = readCreator(key, 1),
      label = readCreator(key, 2);
    if (!label) return;
    const mark = creatorGlyph(query ? "button" : "span", query, label);
    body.before(mark);
    if (!query) {
      mark.role = "img";
      mark.ariaLabel = label;
      return;
    }
    mark.type = "button";
    mark.ariaHasPopup = "dialog";
    mark.ariaLabel = `Find all notes from ${name}`;
    mark.ariaDescription = label;
    // Take the physical caret before WebKit blurs, including an inline
    // mirror child. Don't turn that child into a Find command target.
    let prior;
    mark.onpointerdown = (e) => {
      if (composing) return e.preventDefault();
      const field = document.activeElement;
      prior =
        tree.contains(field) && field.matches(editorSelector)
          ? { field, range: rangeOf(field) }
          : null;
    };
    mark.onpointercancel = () => {
      prior = null;
    };
    mark.onmousedown = (e) => e.preventDefault();
    mark.onclick = (e) => {
      e.stopPropagation();
      const editor = e.detail ? prior : null;
      prior = null;
      if (!mark.isConnected || scribbling() || !localOutline()) return;
      openFind(
        editor ? find : mark,
        { query, all: true, branch: root?.uuid ?? root?.id, creator: label },
        null,
        { editor },
      );
    };
  }
  if (creators) {
    document.body.style.setProperty("--creator-sparkles", mask(icons.generic));
    modes
      .querySelector("[name=ai-app-icons]")
      ?.closest("fieldset")
      .removeAttribute("hidden");
    let hidden = scribbling();
    new MutationObserver(() => {
      if (hidden === scribbling()) return;
      hidden = scribbling();
      if (hidden) {
        for (const mark of tree.querySelectorAll(".creator")) mark.remove();
        const input = $("#find[open] input");
        if (input?.value.startsWith("from:")) input.closest("dialog").close();
      } else {
        for (const body of tree.querySelectorAll(
          ".line>.rowText,[data-preview-key]",
        ))
          creatorMark(body);
      }
      if (lastSearch?.query.startsWith("from:"))
        searchLabel.textContent = returnToFind.ariaDescription = hidden
          ? "Hidden search"
          : lastSearch.query;
    }).observe(document.documentElement, { attributeFilter: ["class"] });
  }
  function openFind(trigger, state, choose, captured = captureFindTarget()) {
    if (
      composing ||
      $("dialog[open]") !== (choose ? trigger.closest("dialog") : null) ||
      (tree.hidden && !emptyDay) ||
      calendarView?.blocked()
    )
      return;
    trigger.focus({ preventScroll: true }); // Commit a live editor before searching.
    if (!choose && outlineSearch && !state?.creator) state = outlineSearch;
    if (scribbling() && state?.query.startsWith("from:")) state = null;
    const branch = choose ? null : state ? resolve(state.branch) : root;
    // show() unwinds zoom frames to reveal a hit outside the starting
    // branch. Put them back so Escape and the ordinary Back still work.
    if (branch && branch !== root && !outlineSearch) {
      visits.splice(0, visits.length, ...state.trail);
      scope(branch.id);
      searchBar.hidden = false;
      const from = resolve(state.from);
      activate(from?.slot !== undefined ? from.id : branch.id);
      main.scrollTop = state.top;
      trigger.focus({ preventScroll: true });
    }
    const dialog = add(document.body, "dialog");
    dialog.id = "find";
    dialog.className = "sheet";
    dialog.ariaLabel = choose ? "Choose destination" : "Find";
    if (state?.creator && captured.editor) dialog.dataset.returnEditor = "";
    dialog.setAttribute("closedby", "any");
    dialog.onclose = () => dialog.remove();
    const head = add(dialog, "header");
    head.append(find.firstChild.cloneNode(true));
    const input = add(head, "input");
    Object.assign(input, {
      ariaLabel: "Find",
      placeholder: choose ? "Capture into…" : "Find in your outline",
      autocomplete: "off",
      maxLength: queryLimit,
      spellcheck: false,
      autofocus: true,
      value: state?.query ?? "",
      role: "combobox",
      ariaExpanded: "true",
      ariaAutoComplete: "list",
    });
    input.setAttribute("aria-controls", "findOptions");
    // Run, Enter and a direct hit use the same handler with the original
    // event. Clipboard access on touch WebKit cannot wait for another task.
    const handlers = new WeakMap();
    function option(parent, label, run) {
      const item = button(parent, label, run);
      handlers.set(item, run);
      return item;
    }
    const runSelected = (event) =>
      handlers.get(list.querySelector("[aria-selected=true]"))?.(event);
    const showResult = button(
      head,
      choose ? "Choose" : "Show result",
      runSelected,
    );
    showResult.className = "showResult";
    function dismiss(e, restore = true) {
      dialog.close();
      // Touch WebKit restores the trigger with the input's focus ring.
      if (!choose && e.detail) trigger.blur();
      if (
        restore &&
        state?.creator &&
        captured.editor?.field.isConnected &&
        storage.edits === opening
      ) {
        const { field, range } = captured.editor;
        field.focus({ preventScroll: true });
        place(field, range);
      }
    }
    button(head, "Close", dismiss);
    const scopes = add(dialog, "section");
    scopes.hidden = !branch;
    const here = button(
      scopes,
      "",
      () => changeScope(false),
      branch ? prefix(title(branch), 40) : "",
    );
    if (branch) add(here, "span", here.ariaLabel).className = "words";
    const home = button(scopes, "Home", () => changeScope(true));
    const localCount = add(here, "small"),
      homeCount = add(home, "small");
    const filters = !choose && w.blood_ios_filter && findFilters();
    const catalog =
      filters &&
      w.blood_ios_actions &&
      w.blood_ios_action_title &&
      localOutline(true) &&
      (homeOutline || sample);
    const opening = storage.edits,
      view = root;
    const pageIntent = { dialog, id: currentPage(), revision: opening },
      route = location.href;
    // Existing outline and saved queries can start with a literal >. Only
    // entering a new query or choosing Actions opts into command-only mode.
    let restored = state?.query;
    const actionMode = () =>
      catalog &&
      restored !== input.value &&
      input.value.trimStart().startsWith(">");
    const heading = catalog && add(filters.bar, "strong", "Actions");
    const browse =
      catalog &&
      button(filters.bar, "Actions", () => {
        if (typing || composing || !dialog.open) return;
        input.value = actionMode()
          ? input.value.trimStart().slice(1).trimStart()
          : "> " + input.value.trim();
        restored = undefined;
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
        render();
      });
    if (browse) {
      browse.id = "browseActions";
      add(browse, "kbd", ">").ariaHidden = "true";
    }
    function updateBrowse() {
      if (!browse) return;
      const only = actionMode();
      heading.hidden = !only;
      browse.hidden =
        !only &&
        (!filters.panel.hidden ||
          filters.active.length > 0 ||
          input.value.trim().length > queryLimit - 2);
      browse.firstChild.textContent = browse.ariaLabel = only
        ? "Find notes"
        : "Actions";
      browse.lastChild.hidden = !!only;
      browse.title = only
        ? "Search notes instead"
        : "Type > to search actions only";
    }
    const showOutline =
      !choose &&
      w.blood_ios_project &&
      button(head, "Show in outline", applyOutline);
    if (showOutline) {
      showOutline.className = "showOutline";
      showOutline.ariaKeyShortcuts = "Shift+Enter";
      add(showOutline, "kbd", "⇧↵").ariaHidden = "true";
      const phone = matchMedia("(max-width:767px)");
      const position = () =>
        phone.matches && filters
          ? filters.bar.append(showOutline)
          : showResult.before(showOutline);
      position();
      phone.addEventListener("change", position);
      dialog.addEventListener(
        "close",
        () => phone.removeEventListener("change", position),
        { once: true },
      );
    }
    const results = add(dialog, "section");
    results.id = "matches";
    const attribution = state?.creator && add(results, "small");
    if (attribution) {
      attribution.className = "creatorLabel";
      const name = add(attribution, "span", state.creator);
      name.id = "creatorName";
      const reveal = button(
        attribution,
        "",
        () => {
          reveal.ariaExpanded = String(reveal.ariaExpanded !== "true");
        },
        "Full creator name",
      );
      reveal.setAttribute("aria-controls", name.id);
      reveal.ariaExpanded = "false";
      reveal.hidden = true;
      // Showing the control changes the label width. Defer that write so
      // WebKit doesn't reenter ResizeObserver in the same frame.
      const resize = new ResizeObserver(() =>
        requestAnimationFrame(() => {
          if (
            dialog.open &&
            !attribution.hidden &&
            reveal.ariaExpanded === "false"
          )
            reveal.hidden = name.scrollHeight <= name.clientHeight;
        }),
      );
      resize.observe(name);
      dialog.addEventListener("close", () => resize.disconnect(), {
        once: true,
      });
    }
    const notice = add(results, "small");
    notice.role = "status";
    let sourceWarning = "";
    const quick =
      !choose &&
      quickAdd &&
      picker.icon(
        button(results, "Quick add", () => {
          dialog.close();
          quickAdd();
        }),
        "add",
      );
    const tryHome = button(results, "Try Home", () => changeScope(true));
    const clearSearch =
      !choose && button(results, "Clear search", () => loadQuery(""));
    const recovery = filters && add(results, "div");
    if (recovery) {
      recovery.id = "filterRecovery";
      recovery.onmousedown = filters.bar.onmousedown;
    }
    const list = add(results, "div");
    list.id = "findOptions";
    list.role = "listbox";
    list.ariaLabel = "Matching bullets";
    function loadQuery(query) {
      if (!dialog.open || typing || composing) return;
      restored = input.value = query;
      input.focus({ preventScroll: true });
      input.setSelectionRange(query.length, query.length);
      render();
    }
    const shortcuts = choose
      ? null
      : saved?.find(results, input, loadQuery, actionMode);
    const pageSize = 40;
    const pages = add(dialog, "div");
    pages.className = "findPages";
    const prev = button(pages, "Previous", () =>
      select(matches.length + start - 1),
    );
    const next = button(pages, "Next", () =>
      select(matches.length + start + pageSize),
    );
    const footer =
      !choose && add(dialog, "footer", "↑ ↓ Navigate　 ↵ Open　 esc Close");
    let all = !branch || !!state?.all,
      typing = false,
      hits,
      terms,
      start,
      selected,
      revision,
      matches = [];
    const inBranch = (row) =>
      row.index >= branch.index && row.index < branch.end;
    // Page actions operate on the open outline, not the highlighted editor
    // or the scope chosen for searching. Recheck after a saved-head read too.
    const samePage = () =>
      dialog.isConnected &&
      dialog.open &&
      !document.querySelector("dialog[open]:not(#find)") &&
      view === root &&
      pageIntent.id === currentPage() &&
      pageIntent.id === Number(tree.dataset.root) &&
      location.href === route &&
      localOutline() &&
      !calendarView?.blocked();
    function expireMove(changed) {
      // Never promote another action to Return, or make Reload a list option.
      matches = [];
      list.replaceChildren();
      input.removeAttribute("aria-activedescendant");
      showResult.hidden = true;
      footer.textContent = "esc Close";
      results.scrollTop = 0;
      input.focus({ preventScroll: true });
      const safe = () =>
        !typing &&
        samePage() &&
        storage.edits === opening &&
        lockReady() &&
        $("#localState").dataset.state === "outdated";
      if (!changed || !safe()) return;
      const reload = button(recovery, "Reload", (event) => {
        if (!trustedActivation(event) || !reload.isConnected) return;
        if (safe()) location.reload();
        else {
          reload.remove();
          notice.textContent =
            "Nothing moved. Keep this tab open and check your edits before reloading.";
        }
      });
    }
    function available() {
      const items = new Map();
      if (
        !localOutline(true) ||
        composing ||
        storage.readonly ||
        storage.ordered
      )
        return items;
      if (quickAdd && !storage.stale) items.set(1, { run: quickAdd });
      if (daily && calendarView)
        items.set(2, { run: () => calendarView.openDay(today(), true) });
      if (openPlugins)
        items.set(20, { run: () => openPlugins(captured.editor) });
      if (opening === storage.edits && samePage()) {
        if (slides?.available())
          items.set(21, {
            scope: "Includes folded branches",
            run: (event, item) => {
              const index = selected;
              slides.present(
                event,
                pageIntent,
                () =>
                  !typing &&
                  list.contains(item) &&
                  selected === index &&
                  samePage(),
              );
            },
          });
        if (!document.documentElement.classList.contains("scribble")) {
          items.set(19, { run: openTrash });
          items.set(22, { run: () => recoveryCenter(storage, add, button) });
        }
        // A search for words like “edit” must not reverse a change on Return.
        if (actionMode() && !storage.stale) {
          if (!undo.disabled) items.set(23, { run: () => replay(9) });
          if (!redo.disabled) items.set(24, { run: () => replay(10) });
        }
        if (folds && !storage.stale && !tree.hasAttribute("data-filtered")) {
          for (const id of [3, 4])
            items.set(id, {
              scope: pageScope(pageIntent.id),
              run: (event, item) => {
                priorEditor = captured.editor;
                const index = selected;
                folds.fold(
                  event,
                  id === 3,
                  pageIntent,
                  () =>
                    !typing &&
                    list.contains(item) &&
                    selected === index &&
                    samePage(),
                );
              },
            });
        }
        // A plain search with no note hits must never copy on Return.
        if (
          markdown &&
          !markdown.item.disabled &&
          !document.documentElement.classList.contains("scribble") &&
          (actionMode() || hits.length)
        )
          items.set(9, {
            scope: pageScope(pageIntent.id, true),
            run: (event) => {
              priorEditor = captured.editor;
              dialog.close();
              markdown.copy(event, dialog);
              resume();
            },
          });
      }
      if (completedToggle)
        items.set(showing ? 6 : 5, { run: () => setCompleted(!showing) });
      if (spotlight)
        items.set(spotlight.enabled ? 8 : 7, {
          run: () => {
            priorEditor = captured.editor;
            spotlight.toggleMode();
          },
        });
      const appearance = modes.querySelector(
        "#appearance input[name=appearance]:checked",
      );
      if (appearance)
        items.set(15, {
          run: () => {
            priorEditor = null;
            showActions();
            appearance.focus({ preventScroll: true });
            appearance
              .closest("#appearance")
              .scrollIntoView({ block: "nearest" });
          },
        });
      const { row, field } = captured;
      if (
        !row ||
        storage.stale ||
        opening !== storage.edits ||
        view !== root ||
        !localOutline() ||
        document.documentElement.classList.contains("scribble") ||
        byId.get(row.id) !== row ||
        visible[row.slot] !== row ||
        (field
          ? activeRow() !== row ||
            !field.isConnected ||
            !row.line?.contains(field)
          : row !== root)
      )
        return items;
      const target = shortTitle(row);
      if (session?.available())
        items.set(18, { target, run: () => startFocus(row) });
      const lock = lockCommand(row, row === root);
      if (lock) items.set(lock.lock ? 10 : 11, { target, run: lock.run });
      if ((w.blood_ios_mirror_source(book, row.id) || row.id) !== root?.id)
        items.set(12, { target, run: () => zoom(row, row) });
      // Destination pickers also require the active physical occurrence at
      // commit. Never activate a different row just to make it eligible.
      if (row === activeRow() && row.line?.isConnected) {
        if (actionMode() && portableMarks) {
          const saved = bookmarked(row);
          items.set(saved ? 17 : 16, {
            target,
            run: () => toggleBookmark(row, saved),
          });
        }
        // Placement and reordering write immediately. Require explicit Actions
        // so Return in a plain note search can never rearrange the outline.
        if (actionMode() && captured.editor && samePage()) {
          for (const [id, mirror] of placements(row)) {
            items.set(id, {
              target,
              inDialog: true,
              run: (event, item) => {
                const index = selected;
                return placeToday(
                  row,
                  mirror,
                  event,
                  dialog,
                  () =>
                    !typing &&
                    list.contains(item) &&
                    selected === index &&
                    samePage(),
                );
              },
            });
          }
          for (const [id, down] of [
            [25, false],
            [26, true],
          ]) {
            const neighbor = adjacent(row, down);
            if (neighbor)
              items.set(id, {
                target,
                neighbor,
                down,
                run: (event, item) => {
                  const index = selected;
                  return reposition(row, down, neighbor, {
                    dialog,
                    notice,
                    editor: captured.editor,
                    expire: expireMove,
                    current: (problem) =>
                      !typing &&
                      list.contains(item) &&
                      selected === index &&
                      samePage() &&
                      (problem || lockReady()),
                  });
                },
              });
          }
        }
        if (movable(row, true))
          items.set(13, { target, run: () => chooseMove(row) });
        if (w.blood_ios_mirror && w.blood_ios_mirror_destinations)
          items.set(14, { target, run: () => chooseMove(row, true) });
      }
      return items;
    }
    function findActions(query) {
      const items = available();
      let mask = 0;
      for (const id of items.keys()) mask |= 1 << id;
      writeSource(query);
      const n = w.blood_ios_actions(ptr, query.length, mask, flagsPtr, 32);
      // Copy before the next call: WASM can grow and detach every view.
      const ids = Array.from(
        new Uint32Array(w.memory.buffer, flagsPtr, Math.min(n, 32)),
      );
      return ids
        .filter((id) => items.has(id))
        .map((id) => {
          const length = w.blood_ios_action_title(id, ptr, 16384);
          const label = decode.decode(
            new Uint16Array(w.memory.buffer, ptr, length),
          );
          const { target, scope, neighbor, down } = items.get(id);
          return { id, label, target, scope, neighbor, down };
        });
    }
    function drawActions() {
      const grouped = input.value.trim() === ">" && matches[0]?.target;
      let group;
      for (const { id, label, target, scope, neighbor, down } of matches) {
        const name = grouped
          ? target
            ? "On: " + target
            : "Other actions"
          : "Actions";
        if (group?.ariaLabel !== name) {
          group = add(list, "div");
          group.role = "group";
          group.ariaLabel = name;
          if (grouped || hits.length || !tryHome.hidden)
            add(group, "small", name).ariaHidden = "true";
        }
        const item = option(group, label, (event) => {
          if (
            !dialog.open ||
            typing ||
            composing ||
            !list.contains(item) ||
            ((scope || neighbor) && !trustedActivation(event))
          )
            return;
          const command = available().get(id);
          if (
            revision !== storage.edits ||
            !command ||
            command.target !== target ||
            command.scope !== scope ||
            command.neighbor !== neighbor ||
            (target && !lockReady())
          ) {
            render();
            notice.textContent =
              "This action changed. Check the outline and try again.";
            return;
          }
          if (scope || neighbor || command.inDialog)
            return command.run(event, item);
          dialog.close();
          command.run();
        });
        item.id = "action-" + id;
        item.dataset.action = id;
        item.role = "option";
        item.tabIndex = -1;
        item.ariaSelected = "false";
        if (neighbor) positionKeys(item, down);
        if (scope || target) item.ariaDescription = scope || "On " + target;
        if (scope || (target && !grouped)) {
          const detail = add(item, "small", scope || "On " + target);
          if (target) {
            detail.dir = "auto";
            detail.className = "words";
          }
        }
      }
    }
    function findFilters() {
      const bar = add(dialog, "div");
      bar.id = "filterBar";
      const toggle = picker.icon(
        button(bar, "Filters", () => {
          panel.hidden = !panel.hidden;
          toggle.ariaExpanded = String(!panel.hidden);
          updateBrowse();
          if (!panel.hidden)
            list
              .querySelector("[aria-selected=true]")
              ?.scrollIntoView({ block: "nearest" });
        }),
        "down",
      );
      toggle.id = "filterToggle";
      toggle.ariaExpanded = "false";
      const summary = add(toggle, "span");
      const clearAll = button(
        bar,
        "Clear",
        () => apply(active, 3),
        "Clear filters",
      );
      add(clearAll, "span", "filters");
      const problem = add(dialog, "output");
      problem.role = "alert";
      const panel = add(dialog, "div");
      panel.id = "findFilters";
      panel.hidden = true;
      panel.role = "group";
      panel.ariaLabel = "Filters";
      panel.ariaDescription =
        "Use left and right to choose Yes or No, up and down to move between filters, and Space to toggle.";
      toggle.setAttribute("aria-controls", panel.id);
      bar.onmousedown = panel.onmousedown = (e) => {
        if (document.activeElement === input && e.target.closest("button"))
          e.preventDefault();
      };
      bar.onkeydown = panel.onkeydown = (e) => {
        if (
          typing ||
          actionMode() ||
          e.isComposing ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey
        )
          return;
        if (e.key === "Escape" && !panel.hidden) {
          e.preventDefault();
          toggle.click();
          toggle.focus();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          if (panel.hidden) toggle.click();
          const index = choices.findIndex((c) => c.row.contains(e.target));
          const next =
            e.key === "ArrowDown"
              ? index + 1
              : index <= 0
                ? choices.length - 1
                : index - 1;
          choices[next % choices.length].pair
            .querySelector('[tabindex="0"]')
            .focus();
        }
      };
      let active = [],
        pending;
      const choices = [
        ["To-do", "is:todo"],
        ["Completed", "is:complete"],
        ["Has children", "has:children"],
        ["Has link", "has:link"],
        ["Mirror", "is:mirror"],
        ["Paragraph", "is:paragraph"],
        ["Numbered", "is:numbered"],
        ["Embed", "is:embed"],
        ["Bullet", "is:bullet"],
        ["Quote", "is:quote"],
        ["Agent", "is:agent"],
        ["Highlight", "highlight:"],
      ].map(([label, term]) => {
        const row = add(panel, "div");
        row.role = "group";
        row.ariaLabel = label;
        const mixed = add(add(row, "span", label), "small", "Mixed");
        const clear = picker.icon(
          button(row, "", () => apply([{ term }], 3), `Clear ${label} filter`),
          "close",
        );
        clear.title = clear.ariaLabel;
        const pair = add(row, "div");
        const yes = button(pair, "Yes", () =>
          apply([{ term }], yes.ariaPressed === "true" ? 3 : 1),
        );
        const no = button(pair, "No", () =>
          apply([{ term }], no.ariaPressed === "true" ? 3 : 2),
        );
        pair.onkeydown = (e) => {
          if (
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            !["ArrowLeft", "ArrowRight"].includes(e.key)
          )
            return;
          e.preventDefault();
          const next = e.target === yes ? no : yes;
          e.target.tabIndex = -1;
          next.tabIndex = 0;
          next.focus();
        };
        return { label, term, row, pair, mixed, clear, yes, no };
      });
      function apply(items, mode) {
        if (!dialog.open || typing || composing) return;
        let query = input.value;
        for (const { term } of items) {
          query = editFilter(query, term, mode);
          if (query === null) {
            problem.textContent =
              "Couldn’t change this filter. Try a shorter search.";
            return;
          }
        }
        input.value = query;
        if (!panel.contains(document.activeElement))
          input.focus({ preventScroll: true });
        render();
      }
      function update() {
        clearTimeout(pending);
        recovery.replaceChildren();
        problem.textContent = "";
        active = [];
        if (actionMode()) {
          clearAll.hidden = true;
          summary.textContent = "";
          return;
        }
        for (const { label, term, mixed, clear, yes, no } of choices) {
          const value = filter(input.value, term, 0);
          if (document.activeElement === clear && !value)
            yes.focus({ preventScroll: true });
          mixed.hidden = value !== 3;
          clear.hidden = !value || value > 3;
          yes.ariaPressed = value === 3 ? "mixed" : String(value === 1);
          no.ariaPressed = value === 3 ? "mixed" : String(value === 2);
          const onNo = value === 2 || (!value && document.activeElement === no);
          yes.tabIndex = onNo ? -1 : 0;
          no.tabIndex = onNo ? 0 : -1;
          if (!clear.hidden)
            active.push({
              term,
              label: `${label}: ${["", "Yes", "No", "Mixed"][value]}`,
            });
        }
        clearAll.hidden = !active.length;
        toggle.dataset.count = active.length ? `(${active.length})` : "";
        summary.textContent = toggle.ariaDescription = active
          .map((item) => item.label)
          .join(" · ");
      }
      function suggest() {
        if (!active.length) return;
        // Only probe alternatives after an empty search settles. Each probe
        // uses the same Blood rewrite, physical rows and scope as its click.
        const query = input.value;
        pending = setTimeout(() => {
          if (
            !dialog.open ||
            typing ||
            query !== input.value ||
            revision !== storage.edits
          )
            return;
          suggestRemovals(
            recovery,
            query,
            active,
            (next) =>
              findRows(next).filter((row) => all || inBranch(row)).length,
            (item) => apply([item], 3),
          );
        }, 120);
      }
      return {
        bar,
        panel,
        toggle,
        update,
        suggest,
        get active() {
          return active;
        },
      };
    }
    function changeScope(value) {
      if (typing || composing) return;
      all = value;
      render();
      input.focus();
    }
    function applyOutline(e) {
      const query = input.value.trim();
      if (!dialog.open || typing || composing || !query || actionMode()) return;
      if (revision !== storage.edits) {
        render();
        return;
      }
      dismiss(e, false);
      showInOutline(
        {
          query,
          all,
          conditions: filters?.active ?? [],
          branch: branch?.uuid ?? branch?.id,
        },
        e,
      );
    }
    function pick(row, item) {
      if (!dialog.open || typing || composing || !list.contains(item)) return;
      if (
        revision !== storage.edits ||
        (row?.id > 0 && byId.get(row.id) !== row)
      ) {
        render();
        return;
      }
      if (choose) {
        dialog.close();
        choose(row);
        return;
      }
      dialog.close();
      clearOutline(false);
      const from = activeRow();
      lastSearch = {
        query: input.value,
        branch: branch?.uuid ?? branch?.id,
        all,
        selected: row.uuid ?? row.id,
        from: from?.uuid ?? from?.id,
        top: main.scrollTop,
        trail: visits.slice(),
      };
      // Reveal the actual occurrence, including a mirror in a folded branch.
      // Zooming a mirror would open its source instead. No fold or focus edit.
      destination.hidden = true;
      searchLabel.textContent = lastSearch.query;
      returnToFind.ariaDescription = lastSearch.query;
      show(row.id, {
        edit: false,
        found: true,
        literal: item.querySelector("mark")?.textContent,
      });
    }
    function select(index) {
      const size = hits.length + matches.length;
      if (!size || typing || composing) return;
      selected = (index + size) % size;
      // Actions precede the first page, but don't displace any of its notes.
      const note = Math.max(0, selected - matches.length);
      const offset = note - (note % pageSize);
      if (offset !== start) {
        start = offset;
        list.replaceChildren();
        const end = Math.min(start + pageSize, hits.length);
        prev.disabled = !start;
        next.disabled = end === hits.length;
        if (!start && matches.length) drawActions();
        notice.textContent =
          hits.length > pageSize
            ? `${start + 1}–${end} of ${hits.length} matches`
            : hits.length === 1
              ? "1 match"
              : hits.length
                ? `${hits.length} matches`
                : actionMode()
                  ? ""
                  : !tryHome.hidden
                    ? "No matches in this branch."
                    : "Actions";
        let notes = list;
        if (!start && matches.length && hits.length) {
          notes = add(list, "div");
          notes.role = "group";
          notes.ariaLabel = "Notes";
          add(notes, "small", "Notes · " + notice.textContent).ariaHidden =
            "true";
          notice.textContent = "";
        }
        if (sourceWarning) notice.textContent += " · " + sourceWarning;
        for (const row of hits.slice(start, end)) {
          const item = option(notes, "", () => pick(row, item));
          item.removeAttribute("aria-label");
          item.role = "option";
          item.tabIndex = -1;
          item.id = "match-" + (row?.id ?? 0);
          item.dataset.key = row?.id ?? 0;
          item.ariaSelected = "false";
          if (row?.id < 0) {
            item.textContent = row.calendar
              ? "Pick a date…"
              : dateTarget(-row.id);
          } else if (choose) {
            const label = row
              ? (!input.value.trim() && row === root ? "This branch · " : "") +
                shortTitle(row)
              : "Home";
            item.ariaLabel = label;
            add(item, "span", label).className = row ? "words" : "";
            if (row) {
              const detail = add(item, "small", path(row.parent));
              detail.className = "words";
              item.ariaDescription = detail.textContent;
            }
          } else excerpt(item, row, terms);
        }
      }
      list
        .querySelector("[aria-selected=true]")
        ?.setAttribute("aria-selected", "false");
      const item =
        list.querySelectorAll("[role=option]")[
          selected - start - (start ? matches.length : 0)
        ];
      if (catalog) {
        showResult.textContent = showResult.ariaLabel = item.dataset.action
          ? "Run"
          : "Show result";
        footer.textContent = `↑ ↓ Navigate　 ↵ ${item.dataset.action ? "Run" : "Open"}　 esc Close`;
      }
      item.ariaSelected = "true";
      input.setAttribute("aria-activedescendant", item.id);
      if (!filters || !filters.panel.contains(document.activeElement))
        input.focus({ preventScroll: true });
      item.scrollIntoView({ block: "nearest" });
    }
    function render(previous) {
      if (!dialog.open) return;
      const query = input.value.trim();
      if (attribution)
        attribution.hidden = query !== state.query || scribbling();
      const only = actionMode();
      if (filters) filters.update();
      if (browse) {
        updateBrowse();
        scopes.hidden = !branch || only;
        if (only) {
          filters.panel.hidden = true;
          filters.toggle.ariaExpanded = "false";
        }
        filters.toggle.hidden = !!only;
        footer.textContent = "↑ ↓ Navigate　 ↵ Open　 esc Close";
      }
      shortcuts?.render();
      revision = storage.edits;
      if (quick) quick.hidden = !!query;
      if (showOutline) {
        showOutline.hidden = !query || only;
        showOutline.title = all
          ? "Filter Home (Shift+Enter)"
          : "Filter below this title (Shift+Enter)";
      }
      here.ariaPressed = String(!all);
      home.ariaPressed = String(all);
      input.removeAttribute("aria-activedescendant");
      list.replaceChildren();
      results.scrollTop = 0;
      start = -1;
      // Both counts come from one Blood pass. The branch interval includes
      // its title and all folded descendants, not just mounted occurrences.
      const everywhere = query && !only ? findRows(query) : [];
      const local = branch ? everywhere.filter(inBranch) : everywhere;
      localCount.textContent = query ? local.length : "";
      homeCount.textContent = query ? everywhere.length : "";
      here.ariaDescription = localCount.textContent;
      home.ariaDescription = homeCount.textContent;
      hits = all ? everywhere : local;
      if (choose) {
        // Check only a bounded suggestion list. A child preflight can walk
        // the whole last subtree; don't do that for every nested parent.
        hits = [];
        if (daily && "today".startsWith(query.toLowerCase()))
          hits.push({ id: -today() });
        if (daily && (!query || "date".startsWith(query.toLowerCase())))
          hits.push({ id: -1, calendar: true });
        if (!query && canCapture(root)) hits.push(root);
        if ("home".startsWith(query.toLowerCase())) hits.push(null);
        for (const row of query ? everywhere : rows) {
          if ((query || row !== root) && canCapture(row)) hits.push(row);
          if (hits.length > pageSize) break;
        }
        const more = hits.length > pageSize;
        if (more) hits.pop();
        tryHome.hidden = pages.hidden = true;
        showResult.hidden = !hits.length;
        select(0);
        notice.textContent = more
          ? "Refine your search for more destinations."
          : hits.length
            ? ""
            : "No writable matches.";
        return;
      }
      // Negative and OR predicates can still return hits. Only the parser
      // can distinguish a private link predicate from a quoted creator name.
      sourceWarning = "";
      if (query && !only && w.blood_ios_missing_sources) {
        writeSource(query);
        if (w.blood_ios_missing_sources(ptr, query.length))
          sourceWarning = "This copy doesn’t include private source links.";
      }
      clearSearch.hidden = !sourceWarning || hits.length > 0;
      // Structured queries belong to the outline. A matching saved filter
      // with no note hit keeps its existing Return shortcut.
      const plain = query && !/["#:]|(?:^|\s)(?:-|OR(?:\s|$))/.test(query);
      matches = only
        ? findActions(query.slice(1).trim())
        : catalog && plain && (hits.length || !shortcuts?.visible)
          ? findActions(query).slice(0, 3)
          : [];
      list.ariaLabel = only
        ? "Actions"
        : matches.length
          ? "Matching bullets and actions"
          : "Matching bullets";
      showResult.hidden = !hits.length && !matches.length;
      tryHome.hidden = all || hits.length > 0 || !everywhere.length;
      pages.hidden = hits.length <= pageSize;
      if (!hits.length && !matches.length) {
        const term = query.slice(1).trim();
        let needsTarget = false;
        if (only && term && !captured.row) {
          let mask = w.blood_ios_target_actions();
          if (!todayEnabled())
            for (const [id] of todayActions) mask &= ~(1 << id);
          writeSource(term);
          needsTarget = w.blood_ios_actions(
            ptr,
            term.length,
            mask,
            flagsPtr,
            32,
          );
        }
        if (catalog) footer.textContent = "esc Close";
        if (sourceWarning) {
          notice.textContent = sourceWarning;
          return;
        }
        notice.textContent = needsTarget
          ? "Close Find, tap a bullet’s text, then reopen Find."
          : only
            ? "No matching actions. Try another word."
            : !query
              ? "Try a word, #tag or is:complete."
              : !tryHome.hidden
                ? "No matches in this branch."
                : shortcuts?.visible
                  ? "No matching bullets."
                  : "No matches.";
        if (filters && !only) filters.suggest();
        return;
      }
      terms = [];
      for (const token of query.match(/(?:[^\s"]|"[^"]*"?)+/g) || []) {
        if (token === "OR" || token.startsWith("-")) continue;
        const term = token
          .replace(/^(case|word|site):/i, "")
          .replaceAll('"', "");
        if (term) terms.push({ term, exact: /^case:/i.test(token) });
      }
      select(
        hits.length ? matches.length + Math.max(0, hits.indexOf(previous)) : 0,
      );
    }
    input.addEventListener("compositionstart", () => {
      typing = true;
    });
    input.addEventListener("compositionend", () => {
      typing = false;
      restored = undefined;
      render();
    });
    input.oninput = (e) => {
      if (!typing && !e.isComposing) {
        restored = undefined;
        render();
      }
    };
    dialog.oncancel = (e) => {
      if (typing) e.preventDefault();
      else if (state?.creator && captured.editor) {
        e.preventDefault();
        dismiss(e);
      }
    };
    input.onkeydown = (e) => {
      if (
        typing ||
        composing ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey
      )
        return;
      if (showOutline && e.key === "Enter" && e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) applyOutline(e);
        return;
      }
      const size = hits.length + matches.length;
      if (
        (!size ||
          (e.key === "ArrowUp" && !selected) ||
          (e.key === "ArrowDown" && selected === size - 1)) &&
        shortcuts?.navigate(e)
      )
        return;
      if (!size) return;
      if (e.key === "Enter") {
        if (!e.repeat) runSelected(e);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp")
        select(selected + (e.key === "ArrowDown" ? 1 : -1));
      else return;
      e.preventDefault();
    };
    dialog.showModal();
    render(resolve(state?.selected));
    input.focus();
    input.select();
    if (attribution) input.scrollLeft = 0;
  }
  // The mask includes Home even for a selection with no eligible row.
  // Read immediately; the next search or title lookup can reuse the scratch.
  function groupDestinations(size, mirror) {
    const n = w.blood_ios_group_destinations(
      book,
      ptr,
      size,
      mirror,
      indexPtr,
      count + 1,
    );
    return new Uint8Array(w.memory.buffer, indexPtr, n === count + 1 ? n : 0);
  }
  function canMirrorSource(row) {
    return (
      storage.canMirror?.() &&
      w.blood_ios_mirror &&
      w.blood_ios_mirror_destinations &&
      w.blood_ios_physical_id &&
      !composing &&
      !tree.hidden &&
      row &&
      activeRow() === row &&
      byId.get(row.id) === row &&
      row.line?.isConnected &&
      !row.line.contains(activePreview) &&
      (w.blood_ios_row_policy(book, row.id) & 7) === 1 &&
      !w.blood_ios_mirror_source(book, row.id)
    );
  }
  function mirrorRemoval(row) {
    if (
      !row ||
      !storage.canRemoveMirror?.() ||
      !w.blood_ios_delete ||
      !w.blood_ios_physical_key ||
      (w.blood_ios_row_policy(book, row.id) & 7) !== 5
    )
      return;
    const source = w.blood_ios_mirror_source(book, row.id),
      revision = storage.edits;
    const field = row.line?.querySelector(rowEditor);
    const current = () =>
      storage.canRemoveMirror() &&
      !composing &&
      !tree.hidden &&
      storage.edits === revision &&
      activeRow() === row &&
      byId.get(row.id) === row &&
      visible[row.slot] === row &&
      !row.line.contains(activePreview) &&
      field?.isConnected &&
      valueOf(field) === field.parentNode.dataset.value &&
      source &&
      (w.blood_ios_row_policy(book, source) & 7) === 1 &&
      w.blood_ios_mirror_source(book, row.id) === source;
    if (!current()) return;
    const id = physical(row.id),
      sourceId = physical(source);
    if (!id || !sourceId || id === sourceId) return;
    // The editor must keep its occurrence, Undo and Trash even after a lost
    // reply. Resolve both opaque IDs anew on each disposable Home import.
    function project(rows) {
      if (!current()) return;
      return storage.withLabRows(rows, (handle, exportRows) => {
        const occurrence = physicalKey(handle, id),
          canonical = physicalKey(handle, sourceId);
        if (
          !occurrence ||
          !canonical ||
          w.blood_ios_mirror_source(handle, occurrence) !== canonical
        )
          return;
        // Blood decides whether a neighboring lock permits this splice.
        const pos = ptr + 32768;
        new Uint32Array(w.memory.buffer, pos, 4).fill(0);
        const focus = w.blood_ios_delete(handle, occurrence, 0, 0, pos, 4);
        if (!focus || focus === occurrence) return;
        if (!rows) return true; // Only preview when opening More.
        if (
          w.blood_ios_delete(handle, occurrence, 0, 1, pos, 4) !== focus ||
          w.blood_ios_trash_count(handle) !== 1
        )
          return;
        const survivors = exportRows(),
          survivor = physical(focus, handle);
        if (survivors.some((n) => n.id === survivor)) return survivors;
      });
    }
    try {
      if (project(null))
        return {
          command: { kind: "removeMirror", id, sourceId },
          current,
          project,
        };
    } catch {
      /* Never offer a destructive action without a verified preview. */
    }
  }
  function moveDestinations(id, mirroring) {
    const destinations = mirroring
      ? w.blood_ios_mirror_destinations
      : w.blood_ios_destinations;
    const n = destinations?.(book, id, indexPtr, count + 1);
    return new Uint8Array(w.memory.buffer, indexPtr, n === count + 1 ? n : 0);
  }
  function chooseMove(row, mirroring = false, group) {
    const local = localOutline(),
      lab = !controls;
    const canPick = () =>
      mirroring ? canMirrorSource(row) : movable(row, true);
    if (composing || $("dialog[open]") !== (group?.owner ?? null)) return;
    if (
      group
        ? !group.current()
        : lab
          ? !canPick()
          : mirroring
            ? !local || activeRow() !== row
            : !movable(row, true)
    )
      return;
    const { id } = row,
      revision = storage.edits,
      view = root;
    const original = w.blood_ios_mirror_source(book, id);
    const field = row.line.querySelector(rowEditor);
    const prior = !group && mirroring && field && ranges.get(field);
    // One traversal, not a subtree walk per candidate. Copy before another
    // call grows WASM memory or the picker reuses indexPtr for search hits.
    let allowed;
    if (group) {
      new Uint32Array(w.memory.buffer, ptr, group.keys.length).set(group.keys);
      allowed = groupDestinations(group.keys.length, Number(mirroring)).slice();
      if (!allowed.includes(1)) return;
    } else allowed = moveDestinations(id, mirroring).slice();
    if (lab) {
      if (!mirroring) allowed[row.parent?.index ?? count] = 0;
      for (const dest of rows)
        if (
          mirroring
            ? !writableParent(book, dest.id)
            : (w.blood_ios_row_policy(book, dest.id) & 7) !== 1
        )
          allowed[dest.index] = 0;
    }
    const containing = new Set();
    if (!group && (mirroring || original)) {
      const places = w.blood_ios_places(book, id, indexPtr, count);
      for (const i of new Uint32Array(w.memory.buffer, indexPtr, places)) {
        if (mirroring || rows[i] !== row) containing.add(rows[i].parent);
      }
    }
    const recentKey = mirroring ? "recentMirrors" : "recentMoves";
    const recent = preferences(recentKey).map(resolve).filter(Boolean);
    const marked = bookmarks();
    const dialog = add(document.body, "dialog");
    dialog.id = "snapshotMove";
    dialog.className = "sheet";
    dialog.ariaLabel = mirroring
      ? "Mirror to"
      : group
        ? "Move to"
        : "Move bullet";
    dialog.setAttribute("closedby", "any");
    if (group) sheetDismissal(dialog, () => dialog.close());
    dialog.onclose = () => {
      dialog.remove();
      if (
        prior &&
        field.isConnected &&
        activeRow() === row &&
        revision === storage.edits &&
        !$("dialog[open]")
      ) {
        field.focus({ preventScroll: true });
        place(field, prior);
      }
    };
    const header = add(dialog, "header");
    add(
      header,
      "strong",
      group
        ? `${mirroring ? "Mirror" : "Move"} ${group.keys.length} bullet${group.keys.length === 1 ? "" : "s"} to`
        : mirroring
          ? "Mirror to"
          : original
            ? "Move this mirror"
            : "Move inside",
    );
    button(header, "Cancel", () => dialog.close());
    const description = add(dialog, "p");
    if (group) {
      description.textContent = mirroring
        ? "Mirrors share edits. Locked text stays read-only."
        : "Includes all children, even hidden ones.";
      description.id = "groupHelp";
      dialog.setAttribute("aria-describedby", description.id);
    } else
      add(
        description,
        "bdi",
        lab && mirroring ? `“${shortTitle(row)}”` : shortTitle(row),
      );
    if (!group && mirroring) {
      const help = add(
        dialog,
        "small",
        field
          ? "Edits are shared with the source and all mirrors."
          : "Edits are shared. Locked text stays read-only.",
      );
      help.id = "mirrorHelp";
      dialog.setAttribute("aria-describedby", help.id);
    } else if (!group) {
      description.append(row.end > row.index + 1 ? " and its children" : "");
      add(dialog, "p", "Currently in " + path(row.parent));
    }
    const input = add(dialog, "input");
    Object.assign(input, {
      ariaLabel: "Destination",
      placeholder: "Search destinations",
      maxLength: 512,
      autocomplete: "off",
    });
    const problem = add(dialog, "output");
    problem.role = "alert";
    problem.tabIndex = -1;
    const list = add(dialog, "section");
    list.id = "destinationChoices";
    list.ariaLabel = "Destinations";
    list.role = "group";
    input.setAttribute("aria-controls", list.id);
    const notice = add(dialog, "small");
    notice.role = "status";
    let pending = false,
      typing = false,
      active;
    function select(pick) {
      active?.removeAttribute("aria-current");
      active = pick;
      if (!pick) {
        input.removeAttribute("aria-activedescendant");
        return;
      }
      pick.ariaCurrent = "true";
      input.setAttribute("aria-activedescendant", pick.id);
      pick.scrollIntoView({ block: "nearest" });
    }
    function refuse(message, expired = false) {
      if (!dialog.open) return;
      problem.textContent = message;
      if (expired) {
        // Don't reload over a failed save. The existing .dfo flow snapshots
        // the live book, and a second tab can read the newer stored version.
        select();
        input.disabled = true;
        notice.hidden = true;
        for (const pick of list.querySelectorAll("button"))
          pick.disabled = true;
        if (localOutline()) {
          const recovery = add(dialog, "footer");
          problem.after(recovery);
          button(recovery, "Back up this tab…", () => {
            dialog.close();
            group?.owner.close();
            outline(transferHost);
          });
          const latest = add(recovery, "a", "Open saved outline in new tab");
          latest.href = location.href;
          latest.target = "_blank";
          latest.rel = "noopener";
        }
        problem.focus({ preventScroll: true });
      }
      problem.scrollIntoView({ block: "nearest" });
    }
    const targets = new WeakMap();
    async function commit(pick, event) {
      if (
        composing ||
        typing ||
        !dialog.open ||
        pending ||
        input.disabled ||
        !list.contains(pick)
      )
        return;
      if (group && (!trustedActivation(event) || !group.current())) return;
      const parent = targets.get(pick),
        target = parent?.id ?? 0;
      if (local || lab) {
        const refused = mirroring ? "Nothing mirrored. " : "Nothing moved. ";
        pending = true;
        try {
          await storage.checkRevision(revision);
        } catch {
          if (typing || !list.contains(pick)) return;
          const unsaved =
            storage.stale || $("#localState").dataset.state === "error";
          return refuse(
            refused +
              (unsaved
                ? "Your unsaved edits are only in this tab. Back them up before leaving."
                : "The saved outline may have changed. Open it in a new tab to compare."),
            true,
          );
        } finally {
          pending = false;
        }
        if (!dialog.open || typing || !list.contains(pick)) return;
        if (
          !(lab ? canPick() : localOutline()) ||
          composing ||
          root !== view ||
          activeRow() !== row ||
          byId.get(id) !== row ||
          (group &&
            (!group.current() || (parent && byId.get(target) !== parent))) ||
          storage.edits !== revision ||
          (field && valueOf(field) !== field.parentNode.dataset.value)
        ) {
          return refuse(
            refused + "The outline changed. Open the menu again.",
            true,
          );
        }
      }
      if (group) {
        const size = group.keys.length;
        const batch = mirroring
          ? prepareCapture(0, null, size)
          : { batchPtr: 0, bytes: 0, stamp: 0n };
        if (batch.error) return refuse(batch.error);
        // Search, titles and UUID resolution reuse the key scratch. Restore
        // the exact normalized selection before the one atomic engine call.
        new Uint32Array(w.memory.buffer, ptr, size).set(group.keys);
        const key = w.blood_ios_place_group(
          book,
          ptr,
          size,
          target,
          Number(mirroring),
          batch.batchPtr,
          batch.bytes,
          batch.stamp,
        );
        if (!key) return refuse("Nothing changed. Choose another destination.");
        dialog.close();
        group.finish(key);
      } else if (mirroring) {
        const sourceId = lab && physical(id),
          parentId = lab && target ? physical(target) : null;
        if (
          lab &&
          (!sourceId ||
            !targets.has(pick) ||
            !allowed[parent?.index ?? count] ||
            (target &&
              (!parentId ||
                byId.get(target) !== parent ||
                !writableParent(book, target))))
        )
          return refuse("Choose a different unlocked parent.");
        if (!reserve(count + 1))
          return refuse("Not enough memory to add a mirror. Nothing changed.");
        let uuid;
        try {
          uuid = crypto.randomUUID();
        } catch {
          return refuse("Couldn’t create a mirror ID. Nothing changed.");
        }
        const createdAt = Date.now();
        const bytes = new TextEncoder().encode(uuid);
        new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes);
        const key = w.blood_ios_mirror(
          book,
          id,
          target,
          ptr,
          bytes.length,
          BigInt(createdAt),
        );
        if (!key)
          return refuse(
            "Couldn’t add a mirror here. Nothing changed. Choose another destination.",
          );
        if (lab)
          storage.ordered.insert(
            { kind: "mirror", id: uuid, sourceId, parentId, createdAt },
            !byId.has(key) &&
              w.blood_ios_mirror_source(book, key) === id &&
              physical(key),
          );
        storage.save();
        remember({ size: 1, uuid, mirrorFrom: id, prior });
        dialog.close();
        indexRows(uuid);
        afterMirror(key, row, prior);
      } else {
        if (!movable(row, true)) return;
        const apply = () => w.blood_ios_move(book, id, id, target, 3) === id;
        if (
          lab &&
          ((target &&
            (!parent || (w.blood_ios_row_policy(book, target) & 7) !== 1)) ||
            !allowed[parent?.index ?? count])
        )
          return refuse("Choose a different unlocked parent.");
        if (!(lab ? storage.ordered.pick(row, parent, apply) : apply()))
          return refuse(
            "Couldn’t move this bullet. Choose another destination.",
          );
        storage.save(); // A text overlay cannot carry changed parent or sibling IDs.
        remember({
          id,
          source: original || id,
          move: true,
          parent: row.parent?.id,
        });
        dialog.close();
        indexRows();
        project();
        refresh();
        afterMove(byId.get(id), row.parent?.id);
      }
      if (target) {
        const parent = byId.get(target);
        const refs = preferences(recentKey).filter(
          (ref) => resolve(ref) !== parent,
        );
        if (!store(recentKey, [parent.uuid ?? target, ...refs].slice(0, 5)))
          status.textContent =
            (mirroring ? "Mirrored" : "Moved") +
            ", but couldn’t save recent destinations on this device.";
      }
    }
    function destination(parent) {
      const key = parent?.id ?? 0;
      const pick = button(list, "", (event) => commit(pick, event));
      targets.set(pick, parent);
      pick.id = "destination-" + key;
      pick.onfocus = () => select(pick);
      const label = parent ? shortTitle(parent) : "Home";
      const repeat = lab && mirroring && containing.has(parent);
      const title = lab && mirroring && parent ? `“${label}”` : label;
      const action = repeat
        ? "Mirror again in "
        : mirroring
          ? "Mirror to "
          : "Move to ";
      add(pick, "bdi", repeat ? action + title : title);
      if (repeat) pick.className = "labRepeat";
      pick.ariaLabel = action + title;
      if (parent || containing.has(parent)) {
        const saved = marked.has(parent);
        if (saved) add(pick, "span", "★").ariaHidden = "true";
        const duplicate = mirroring
          ? "Already here"
          : byId.get(original)?.parent === parent
            ? "Contains the source"
            : "Already has a mirror";
        const detail = [
          !repeat && containing.has(parent) && duplicate,
          parent && path(parent.parent),
        ]
          .filter(Boolean)
          .join(" · ");
        if (detail) add(pick, "small", detail);
        pick.ariaDescription = (saved ? "Bookmarked · " : "") + detail;
      }
    }
    // Mixed selections have no single current parent. In particular, the
    // row used to open More may no longer be selected.
    const first = group ? byId.get(group.keys[0]) : row;
    const common =
      !group ||
      group.keys.every((key) => byId.get(key).parent === first.parent);
    function search() {
      if (input.disabled) return;
      select();
      problem.textContent = "";
      list.replaceChildren();
      list.scrollTop = 0;
      const query = input.value.trim();
      const shown = new Set();
      const home = "home".startsWith(query.toLowerCase());
      let hits = rows;
      if (/^#\d+$/.test(query))
        hits = [rows[Number(query.slice(1)) - 1]].filter(Boolean);
      else if (query) hits = findRows(query);
      // Moving within the same parent only sends the bullet to the end.
      // Reserve its last slot even if its bookmark would otherwise come first.
      const current =
        common &&
        allowed[first.parent?.index ?? count] &&
        (first.parent ? !query || hits.includes(first.parent) : home);
      const groups = query
        ? []
        : [
            ["Bookmarks", marked],
            [mirroring ? "Recently mirrored to" : "Recently moved to", recent],
          ];
      groups.push([
        query ? "" : "Other destinations",
        home ? [undefined] : [],
        hits,
      ]);
      let more = false;
      results: for (const [label, ...sources] of groups) {
        let heading = label;
        for (const items of sources)
          for (const parent of items) {
            if (
              (common && parent === first.parent) ||
              !allowed[parent?.index ?? count] ||
              shown.has(parent)
            )
              continue;
            if (shown.size === (current ? 23 : 24)) {
              more = true;
              break results;
            }
            if (heading) {
              add(list, "h3", heading);
              heading = "";
            }
            destination(parent);
            shown.add(parent);
          }
      }
      if (current) {
        add(list, "h3", "Current parent");
        destination(first.parent);
      }
      if (query) select(list.querySelector("button"));
      notice.textContent = more
        ? "Refine your search for more destinations."
        : shown.size || current
          ? lab && !mirroring
            ? "Adds to the end. Sync before moving another bullet."
            : "Adds to the end of the list."
          : query
            ? "No available matches. Locked destinations are hidden."
            : mirroring
              ? "Can’t add another mirror to this outline."
              : "No available destinations. Check for locked content.";
    }
    input.addEventListener("compositionstart", () => {
      typing = true;
      select();
    });
    input.addEventListener("compositionend", () => {
      typing = false;
      search();
    });
    input.oninput = (e) => {
      if (!typing && !e.isComposing) search();
    };
    dialog.oncancel = (e) => {
      if (typing) e.preventDefault();
    };
    input.onkeydown = list.onkeydown = (e) => {
      if (
        input.disabled ||
        typing ||
        composing ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey
      )
        return;
      if (e.key === "Enter" && e.target === input) {
        e.preventDefault();
        if (!e.repeat && input.value.trim() && active) commit(active, e);
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const picks = [...list.querySelectorAll("button:enabled")];
      if (!picks.length) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      const index = active ? picks.indexOf(active) : step === 1 ? -1 : 0;
      const next = picks[(index + step + picks.length) % picks.length];
      if (e.target === input && input.value.trim()) select(next);
      else next.focus();
    };
    search();
    dialog.showModal();
    if (!group || !matchMedia("(pointer:coarse)").matches) input.focus();
    return dialog;
  }

  function openPlaces(trigger, current, source, locked) {
    if (composing) return;
    // Pin the opener in the virtual window and give native dialog dismissal
    // a focus target even on WebKit, where tapping a button doesn't focus it.
    trigger.focus({ preventScroll: true });
    const count = w.blood_ios_occurrences(book, current.id);
    const positions = w.blood_alloc(count * 4, 16);
    if (!positions) {
      status.textContent = "Not enough memory to show places.";
      return;
    }
    const matches = [],
      trail = [];
    try {
      if (w.blood_ios_places(book, current.id, positions, count) !== count) {
        status.textContent = "Couldn’t find the locations of this bullet.";
        return;
      }
      const indices = new Uint32Array(w.memory.buffer, positions, count);
      let next = 1;
      for (const row of rows) {
        const { index, depth } = row;
        if (index === indices[0] || index === indices[next]) {
          const place = {
            row,
            parent: trail[depth - 1],
            root: depth > 1 ? trail[0] : null,
          };
          if (row === source) matches[0] = place;
          else matches[next++] = place;
        }
        trail[depth] = row;
      }
    } finally {
      w.blood_free(positions, count * 4);
    }
    const dialog = add(document.body, "dialog");
    dialog.id = "mirrorPlaces";
    dialog.className = "sheet";
    dialog.setAttribute("closedby", "any");
    dialog.setAttribute("aria-labelledby", "placesTitle placesCount");
    const header = add(dialog, "header");
    const heading = add(header, "h2", title(source));
    heading.id = "placesTitle";
    heading.className = "words";
    heading.dir = "auto";
    button(header, "Close", () => dialog.close());
    add(
      dialog,
      "p",
      `Appears in ${matches.length} places${locked ? " · Locked" : ""}`,
    ).id = "placesCount";
    jumpList(
      dialog,
      matches,
      matches.findIndex((place) => place.row === current),
      (item, { row, parent, root }) => {
        const kind = row === source ? "Source" : "Mirror";
        const here = row === current;
        const location = parent ? title(parent) : "Home";
        const prefix = root
          ? title(root) + (row.depth > 2 ? " › … › " : " › ")
          : "";
        const jump = button(
          item,
          "",
          () => {
            dialog.close();
            show(row.id);
          },
          `Go to ${kind.toLowerCase()} in ${prefix}${location}, row ${row.index + 1}${here ? ", here" : ""}`,
        );
        if (here) jump.ariaCurrent = "true";
        const path = add(jump, "span");
        path.className = "words";
        if (prefix) add(path, "span", prefix);
        add(path, "bdi", location);
        add(jump, "small", `${kind} · Row ${row.index + 1}`);
        add(jump, "span", here ? "Here" : "Go to");
      },
    );
  }
  function jumpList(dialog, matches, selected, render, scroll = 0) {
    const list = add(dialog, "ul"),
      footer = add(dialog, "footer");
    list.role = "list";
    list.onscroll = () =>
      list.toggleAttribute("data-scrolled", list.scrollTop > 0);
    // Bound DOM and title reads independently of the snapshot size.
    const pageSize = 30;
    let start = -1;
    const prev = button(footer, "Previous", () => select(start - pageSize));
    const range = add(footer, "small");
    range.role = "status";
    const next = button(footer, "Next", () => select(start + pageSize));
    footer.hidden = matches.length <= pageSize;
    function select(index) {
      if (index < 0 || index >= matches.length) return;
      const pageStart = index - (index % pageSize);
      if (pageStart !== start) {
        start = pageStart;
        const end = Math.min(start + pageSize, matches.length);
        prev.disabled = !start;
        next.disabled = end === matches.length;
        range.textContent = `${start + 1}–${end} of ${matches.length}`;
        list.replaceChildren();
        for (const match of matches.slice(start, end))
          render(add(list, "li"), match, list);
        list.scrollTop = scroll;
        scroll = 0;
      }
      const target = list.children[index - start].firstChild;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    }
    list.onkeydown = (e) => {
      if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
      const at = start + [...list.children].indexOf(e.target.parentNode);
      const to = {
        Home: 0,
        End: matches.length - 1,
        ArrowDown: at + 1,
        ArrowUp: at - 1,
      }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        select(to);
      }
    };
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
    select(selected);
  }

  function completion(el, done) {
    el.toggleAttribute("data-completed", done);
    el.querySelector(".rowText").classList.toggle("finished", done);
    const field = el.querySelector(rowEditor);
    if (field) field.ariaDescription = done ? "Completed" : null;
    const check = el.querySelector(".completion");
    if (!check) return;
    const label = done ? "Reopen" : "Complete";
    if (check.role === "checkbox") check.ariaChecked = String(done);
    else check.ariaLabel = "Locked";
    check.title =
      check.ariaDisabled === "true" ? "Locked" : label + " · Ctrl/⌘ + Enter";
  }

  // Flags use the physical key. Blood resolves shared completion but stores
  // the fold on this occurrence. A Focus task may currently be off-screen.
  function changeFlag(row, source, action) {
    const field = row.line?.querySelector(rowEditor);
    const { a, b, direction } = field ? rangeOf(field) : { a: 0, b: 0 };
    if (!bookEdit(row.id, action, "", [a, b, a, b])) return false;
    remember({ id: row.id, source, direction, completion: action === 3 });
    sync(row, source);
    return true;
  }
  // The linked lab installs after the first mount. Recheck both Blood's
  // inherited locks and the exact wire kind, including on a tab handoff.
  function canCompleteSource(row) {
    return (
      row &&
      byId.get(row.id) === row &&
      (w.blood_ios_row_policy(book, row.id) & 7) === 1 &&
      storage.canComplete?.(physical(row.id))
    );
  }
  async function completeSource(row) {
    const live = () =>
      !composing &&
      !tree.hidden &&
      row.line?.isConnected &&
      !$("dialog[open]") &&
      canCompleteSource(row);
    if (!live()) return;
    const revision = storage.edits;
    try {
      await storage.checkRevision(revision);
    } catch {
      status.textContent = "Check the saved copy before changing completion.";
      return;
    }
    if (
      revision === storage.edits &&
      live() &&
      !storage.ordered.complete(physical(row.id), () =>
        changeFlag(row, row.id, 3),
      )
    )
      status.textContent = "Could not change this row.";
  }
  function labCheck(check, row) {
    check.disabled = !canCompleteSource(row);
    check.ariaDisabled = String(check.disabled);
    check.title = check.disabled
      ? "Completion unavailable in this copy"
      : (row.done ? "Reopen" : "Complete") + " · Ctrl/⌘ + Enter";
  }
  if (storage.ordered)
    storage.refreshCompletion = () => {
      for (const check of tree.querySelectorAll(".line > button.taskCheck"))
        labCheck(check, byId.get(+check.parentNode.dataset.id));
    };
  function canFold(row) {
    return (
      row !== root &&
      row.end > row.index + 1 &&
      !outlineSearch &&
      (showing || branches?.[row.index])
    );
  }
  function foldRow(row) {
    if (!canFold(row)) return;
    if (row.revealed) {
      row.revealed = false;
      updateBranch(row);
      project();
    } else if (!changeFlag(row, row.id, 2)) {
      if (row.line.hasAttribute("data-locked"))
        row.line.classList.add("rejected");
      else status.textContent = "Could not change this row.";
      return;
    }
    const active = activeRow();
    if (active?.slot !== undefined) activate(active.id);
    else {
      activate(row.id);
      row.line.querySelector(".branch").focus({ preventScroll: true });
    }
  }
  function rowControls(row, source, locked, task, name) {
    const { line: el } = row;
    function change(action) {
      if (!controls && action === 3 && el.isConnected)
        return completeSource(row);
      if (!controls || composing || !el.isConnected || $("dialog[open]"))
        return;
      if (action === 2) return foldRow(row);
      if (action === 3 && locked) {
        el.querySelector(".rowText").focus({ preventScroll: true });
        el.classList.add("rejected");
        return;
      }
      if (!changeFlag(row, source, action)) {
        if (locked) el.classList.add("rejected");
        else status.textContent = "Could not change this row.";
        return;
      }
    }
    function control(action, className) {
      const btn = button(el, "", () => change(action));
      btn.className = className;
      btn.onmousedown = (e) => e.preventDefault();
      return btn;
    }
    const branch = controls && row.end > row.index + 1;
    if (branch) {
      control(2, "branch");
      updateBranch(row);
    }
    if (task || locked) {
      const check = control(3, task ? "completion taskCheck" : "completion");
      if (task) {
        check.role = "checkbox";
        check.ariaLabel = `Task ${name}`;
      } else check.ariaDescription = name;
      if (locked) check.ariaDisabled = "true";
      check.ariaKeyShortcuts = "Control+Enter Meta+Enter Control+d Meta+d";
    }
    el.onkeydown = (e) => {
      // Completing a child redraws its panel before keydown bubbles here.
      // Check ownership positively, even when the old target is detached.
      if (
        composing ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        e.shiftKey ||
        !e.target.matches("textarea,[role=textbox]")
      )
        return;
      if (!e.metaKey && !e.ctrlKey) {
        if (
          controls &&
          !e.defaultPrevented &&
          e.key.startsWith("Arrow") &&
          row.line === el
        )
          walkRows(e, row, e.target);
        return;
      }
      if (e.target.closest(".rowText")?.parentNode !== el) return;
      const key = e.key.toLowerCase();
      if (key === "enter" || key === "d") {
        e.preventDefault();
        if (!e.repeat) change(3);
      } else if (controls && (key === "arrowup" || key === "arrowdown")) {
        e.preventDefault();
        if (branch && collapsed(row) === (key === "arrowdown")) change(2);
      }
    };
    if (!locked) return () => change(3);
  }

  function previewText(body, target, text, restore) {
    const jump = body.matches("button");
    if (text !== undefined) {
      const row = byId.get(+body.closest(".line").dataset.id);
      const editable = body.hasAttribute("data-value");
      preview(body, row, editable ? text : text || "Untitled", restore);
      if (editable) body.dataset.value = text;
    }
    const label =
      jump && body.querySelector(".mention")
        ? body.textContent.split("\n")[0]
        : shortTitle(target);
    if (jump) body.ariaLabel = "Open " + label;
    const check = body.parentNode.querySelector(".taskCheck");
    if (check) check.ariaLabel = "Task " + label;
    body.parentNode.querySelector(".previewMarker").ariaLabel =
      "Zoom in: " + label;
  }

  // WASM slots are one-based on lookup, zero-based on capture. Copy the
  // instance path: every subsequent Blood call can reuse the scratch area.
  function mirrorPath(owner, slot, source) {
    const n = w.blood_ios_mirror_path(
      book,
      owner,
      slot - 1,
      source,
      flagsPtr,
      256,
    );
    return new Uint32Array(w.memory.buffer, flagsPtr, n).slice();
  }
  function mirrorSlot(owner, preview, replacement = 0) {
    new Uint32Array(w.memory.buffer, flagsPtr, preview.length).set(preview);
    return w.blood_ios_mirror_slot(
      book,
      owner,
      flagsPtr,
      preview.length,
      replacement,
      256,
    );
  }
  function pastedPreview({ from, tail, uuid }) {
    const anchor = byId.get(from.source),
      last = byId.get(tail);
    // A visible sibling belongs beside the source, outside the mirror.
    const outside =
      !from.preview && (last.index < anchor.index || last.index >= anchor.end);
    if (outside && (showing || !last.done)) return null;
    const parent = from.preview?.slice(0, -1) ?? [];
    const data = previewRecords(from.id, 256);
    // A truncated preview cannot tell us where typing should continue.
    // Visit the source rather than silently editing the 256th child.
    if (data.at(-1) & 32 && !data.some((key, i) => i % 5 === 0 && key === tail))
      return null;
    for (let i = data.length - 5; i >= 0; i -= 5) {
      const source = data[i + 1];
      if (
        !uuid.has(source) ||
        (!showing && (byId.get(source).done || data[i + 4] & 8))
      )
        continue;
      // A repeated mirror can display the same insertion several times.
      // Only the path through the edited parent owns the caret.
      const preview = mirrorPath(from.id, i / 5 + 1, source);
      if (
        preview.length &&
        parent.every((key, n) => preview[n] === key) &&
        preview
          .slice(parent.length)
          .every((key) => key === from.source || uuid.has(key))
      )
        return { id: from.id, source, preview };
    }
    notify("Pasted bullets are hidden in this view.", true);
    return from;
  }

  // A preview belongs to its measured line, never the editable preorder.
  // Copy the five-word records before any title read can grow WASM memory.
  function previewRecords(id, limit) {
    const size = w.blood_ios_mirror_children(book, id, flagsPtr, 5 * limit);
    return new Uint32Array(w.memory.buffer, flagsPtr, size * 5).slice();
  }
  function drawPreview(panel, row) {
    const data = previewRecords(row.id, row.previewLimit || 5);
    panel.replaceChildren();
    function link(parent, target, label) {
      const jump = button(parent, label, (event) => {
        if (!jump.isConnected || !row.line?.contains(jump)) return;
        const mention = event?.target?.closest(".mention[data-target]");
        zoom(mention ? byId.get(+mention.dataset.target) : target, row);
      });
      jump.onmousedown = (e) => e.preventDefault();
      return jump;
    }
    const more = data.at(-1) & 32;
    const local = localOutline();
    panel.classList.toggle("inlineChildren", local);
    panel.ariaLabel = local ? "Mirror children" : "Open in source";
    if (!local)
      link(
        panel,
        row,
        more ? "Preview · Open full source" : "Preview · Open source",
      ).className = "previewSource";
    for (let i = 0; i < data.length; i += 5) {
      const target = byId.get(data[i + 1]),
        instance = rows[data[i + 2]],
        flags = data[i + 4];
      // Blood supplies live source IDs and a completed-ancestor bit. Keep
      // original slots for mirror_path, editing, Undo and repeated instances.
      if (!showing && (target.done || flags & 8)) continue;
      const kind = w.blood_ios_kind(book, target.id);
      const entry = add(panel, "div");
      entry.dataset.previewSlot = 1 + i / 5;
      entry.dataset.occurrence = instance.id;
      entry.style.setProperty("--preview-depth", Math.min(data[i + 3], 4));
      const marker = link(
        entry,
        target,
        instance.ordinal ? instance.ordinal + "." : kind === 3 ? "¶" : "",
      );
      marker.className = "previewMarker";
      if (instance.ordinal)
        marker.style.setProperty("--digits", String(instance.ordinal).length);
      if (!local) marker.tabIndex = -1;
      marker.toggleAttribute(
        "data-folded",
        (flags & 3) === 3 && (showing || !!branches?.[instance.index]),
      );
      marker.toggleAttribute("data-mirror", instance !== target);
      // Blood can return the same instance twice via different paths.
      // Keep ownership on the mounted mirror; only writes use the source.
      const index = 1 + i / 5;
      const preview = local ? mirrorPath(row.id, index, target.id) : [];
      const editable = () =>
        preview.length &&
        !(flags & (4 | 16)) &&
        !storage.stale &&
        localOutline() &&
        byId.get(target.id) === target &&
        byId.get(instance.id) === instance &&
        (w.blood_ios_row_policy(book, row.id) & 7) === 5 &&
        (w.blood_ios_row_policy(book, instance.id) & 3) === 1 &&
        (w.blood_ios_row_policy(book, target.id) & 7) === 1;
      function complete(selection) {
        if (
          composing ||
          $("dialog[open]") ||
          !entry.isConnected ||
          !row.line?.contains(entry) ||
          byId.get(row.id) !== row ||
          !editable()
        )
          return;
        const { a = 0, b = 0 } = selection;
        if (!bookEdit(target.id, 3, "", [a, b, a, b])) {
          status.textContent = "Could not change this row.";
          return;
        }
        remember({
          id: row.id,
          source: target.id,
          selection,
          preview,
          completion: true,
        });
        sync(target, target.id);
        const slot = mirrorSlot(row.id, preview);
        const control = panel
          .querySelector(`[data-preview-slot="${slot}"]`)
          ?.querySelector(
            selection.edit === false ? ".taskCheck" : editorSelector,
          );
        if (!control || !panel.isConnected) {
          row.line
            ?.querySelector(
              ".mirrorToggle:not([hidden]),.rowText [role=textbox]",
            )
            ?.focus();
          return;
        }
        control.focus({ preventScroll: true });
        if (selection.edit !== false) place(control, selection);
      }
      if (kind === 2) {
        const check = button(entry, "", () => complete({ edit: false }));
        check.className = "taskCheck";
        check.role = "checkbox";
        check.ariaChecked = String(target.done);
        check.disabled = !editable();
        check.onmousedown = (e) => e.preventDefault();
      }
      if (flags & 16) add(entry, "span").className = "lockBadge";
      const body = local ? add(entry, "div") : link(entry, target, "");
      body.dataset.previewKey = target.id;
      creatorMark(body);
      body.dir = "auto";
      body.toggleAttribute("data-done", target.done);
      body.toggleAttribute("data-faded", !!(flags & 8));
      if (flags & 16) body.ariaDescription = "Locked";
      const { text, done } = read(target);
      const name = `child ${index} of mirror ${row.index + 1}`;
      function refuse(message = "Can’t change the outline here.") {
        if (!entry.isConnected || entry.querySelector(".mirrorGuard")) return;
        const guard = add(entry, "aside");
        guard.className = "mirrorGuard";
        add(guard, "span", message).role = "status";
        link(guard, target, "Open this bullet in source");
        guard.scrollIntoView({ block: "nearest" });
      }
      function change(action, field, commit = true) {
        // The touch strip probes the same path and boundary as Tab. Don't
        // show a refusal or change the outline just to enable a button.
        const reject = commit ? refuse : () => false;
        const sel = getSelection();
        const parent = preview.at(-2) ?? row.id;
        if (
          !field.contains(sel.anchorNode) ||
          !field.contains(sel.focusNode) ||
          !editable() ||
          ![1, 2, 3, 4].includes(kind) ||
          mirrorSlot(row.id, preview) !== index ||
          instance.parent?.id !==
            (w.blood_ios_mirror_source(book, parent) || parent) ||
          valueOf(field) !== body.dataset.value
        )
          return reject();
        const { a, b } = rangeOf(field);
        const projection = {
          owner: row.id,
          source: target.id,
          preview,
          refuse,
        };
        if (
          !showing &&
          (action === 4 || action === 8) &&
          index > 1 &&
          Number(entry.previousElementSibling?.dataset.previewSlot) !==
            index - 1
        )
          return reject("Show completed bullets first.");
        if (instance !== target) {
          // Only a plain leaf or closed mirror can use Add below. Enter at
          // the start would need Add above; an open mirror would dive into
          // the source. Never split the shared name or its private fallback.
          if (
            action !== 7 ||
            kind !== 1 ||
            a !== b ||
            (!a && body.dataset.value) ||
            body.dataset.value.startsWith("> ") ||
            (flags & 3) === 2 ||
            index > 128
          )
            return reject("This bullet is itself a mirror.");
          return structure(instance, 2, field, true, projection);
        }
        if (action === 4 || action === 5) {
          // Blood's boundary is a physical ancestor, not the surrounding
          // page. Outdent must never cross a projected mirror edge.
          if (
            action === 5 &&
            (preview.at(-2) !== target.parent.id || !target.parent.parent)
          )
            return reject("Can’t move this bullet outside its mirror.");
          const n = w.blood_ios_mirror_children(
            book,
            row.id,
            flagsPtr,
            5 * 256,
          );
          const all = new Uint32Array(w.memory.buffer, flagsPtr, n * 5);
          if (!n || all.at(-1) & 32) return reject();
          if (action === 4) {
            let prev = rows[target.index - 1];
            while (prev.depth > target.depth) prev = prev.parent;
            // Opening a folded branch or growing a separate mirror of the
            // destination could push this occurrence past the slot limit.
            for (let j = 0; j < all.length; j += 5) {
              if (all[j + 1] === prev.id && all[j] !== prev.id) return reject();
            }
            if (
              prev.parent !== target.parent ||
              (prev.folded && prev.end > prev.index + 1) ||
              !movable(prev) ||
              !mirrorSlot(row.id, preview, prev.id)
            )
              return reject("Can’t indent under the previous bullet.");
            projection.boundary = target.parent.id;
            projection.nested = [...preview.slice(0, -1), prev.id, target.id];
          } else {
            projection.boundary = target.parent.parent.id;
            projection.nested = [...preview.slice(0, -2), target.id];
          }
          return structure(target, action, field, commit, projection);
        }
        if (action === 8) {
          if (![1, 3].includes(kind) || body.dataset.value === "> ")
            return refuse();
          const prev = rows[target.index - 1],
            last = past.at(-1);
          // The engine can remove a preceding blank as well as this row.
          // Permit that only as the inverse of Return at this very start.
          const above =
            a === 0 &&
            last?.size === 1 &&
            last.projected?.to.id === row.id &&
            last.projected.to.source === target.id &&
            String(last.projected.to.preview) === String(preview) &&
            prev?.uuid === last.uuid &&
            prev.parent === target.parent &&
            !read(prev).text;
          const blank =
            a === 0 &&
            !valueOf(field) &&
            target.uuid &&
            !rows.some((r) => r.id > target.id);
          if (
            a !== b ||
            (!above && !blank && !w.blood_ios_split_edge(book, target.id, a))
          )
            return refuse("Can’t join these bullets here.");
          if (
            !above &&
            (prev === target.parent
              ? preview.length < 2 || preview.at(-2) !== prev.id
              : prev.parent !== target.parent ||
                !movable(prev) ||
                !mirrorSlot(row.id, preview, prev.id))
          )
            return refuse();
        } else {
          // Even if every earlier slot repeats this leaf, its new sibling
          // must fit in Blood's 256-row projection. Numbered rows insert
          // after the entire branch even at the end of the text.
          if (index > 128) return refuse();
          if (
            (flags & 3) === 2 &&
            !(
              a === b &&
              (a === 0 || (kind !== 4 && a === body.dataset.value.length))
            )
          ) {
            if (
              kind !== 4 &&
              kind !== 2 &&
              !body.dataset.value.startsWith("> ")
            )
              return refuse();
            if (
              w.blood_ios_mirror_children(book, row.id, flagsPtr, 5 * 129) > 128
            )
              return refuse();
          }
        }
        structure(target, action, field, true, projection);
      }
      if (editable()) {
        textEditor(row, body, {
          source: target.id,
          text,
          done,
          name,
          mirror: true,
          projection: {
            preview,
            slot: index,
            instance,
            target,
            editable,
            complete,
            change,
            refuse,
          },
        });
        previewText(body, target);
      } else {
        if (local) {
          body.tabIndex = 0;
          body.role = "textbox";
          body.ariaReadOnly = "true";
          body.ariaLabel = `${flags & 16 ? "Locked" : "Read-only"} ${name}`;
          body.onkeydown = (e) => {
            if (
              e.target !== body ||
              e.isComposing ||
              !["Enter", "Backspace"].includes(e.key)
            )
              return;
            e.preventDefault();
            refuse(
              flags & 16
                ? "This bullet is locked."
                : "This bullet is read-only.",
            );
          };
          entry.onclick = (e) => {
            if (!e.target.closest("button,a"))
              body.focus({ preventScroll: true });
          };
        }
        previewText(body, target, text);
      }
    }
    if (more)
      link(panel, row, "More in source…").className = "previewSourceMore";
  }

  function mirrorToggle(row) {
    const el = row.line;
    const toggle = button(el, "", () => {
      if (
        composing ||
        $("dialog[open]") ||
        !el.isConnected ||
        byId.get(row.id) !== row ||
        row.line !== el
      )
        return;
      toggle.focus({ preventScroll: true });
      renderMirror(row, toggle, !row.previewOpen);
      if (row.previewOpen) el.scrollIntoView({ block: "nearest" });
    });
    toggle.className = "mirrorToggle";
    // Focusing the row can reveal its footer and scroll this control away
    // between press and release. Move focus only on a completed click.
    toggle.onmousedown = (e) => e.preventDefault();
    renderMirror(row, toggle, !!row.previewOpen);
  }
  function renderMirror(row, toggle, expanded) {
    row.previewOpen = expanded;
    toggle.hidden = !showing && !branches?.[row.index];
    if (toggle.hidden) expanded = false;
    toggle.ariaExpanded = String(expanded);
    toggle.title = toggle.ariaLabel =
      (expanded ? "Hide" : "Show") +
      (localOutline() ? " mirror children" : " mirror preview");
    row.line.querySelector(".mirrorPreview")?.remove();
    if (!expanded) return;
    const panel = document.createElement("div");
    panel.className = "mirrorPreview";
    panel.role = "group";
    toggle.after(panel); // Tab reaches the preview before the fixed row actions.
    drawPreview(panel, row);
  }

  function line(row, current) {
    const { id, index } = row,
      policy = w.blood_ios_row_policy(book, id);
    const mirror = !!(policy & 4),
      locked = !!(policy & 2);
    const source = mirror ? w.blood_ios_mirror_source(book, id) : id;
    const canonical = byId.get(source);
    const { text, done } = read(row);
    const el = (row.line = document.createElement("div"));
    el.className = "line";
    el.dataset.id = id;
    el.ariaCurrent = String(current);
    if (canonical) el.dataset.source = source;
    session?.mounted(source);
    if (canonical) canonical.done = done;
    if (controls) {
      const notice = add(el, "small");
      notice.className = "retained";
      notice.role = "status";
      notice.ariaLive = "polite";
    }
    layout(row);
    dim(row);
    el.style.paddingLeft = "var(--indent)";
    const places = w.blood_ios_occurrences?.(book, id);
    const countLabel = places > 1 ? `${places} places` : "";
    const name = `${mirror ? "mirror" : "source"} ${index + 1}${countLabel ? ", " + countLabel : ""}`;
    const rowKind = w.blood_ios_kind(book, id);
    const marker = row.ordinal ? row.ordinal + "." : rowKind === 3 ? "¶" : "";
    const bullet = button(
      el,
      marker,
      () => zoom(row, row),
      "Zoom in: " + shortTitle(row),
    );
    if (marker) el.dataset.marker = row.ordinal ? "numbered" : "paragraph";
    if (row.ordinal)
      bullet.style.setProperty("--digits", String(row.ordinal).length);
    bullet.ariaDescription =
      (row.ordinal ? `Item ${row.ordinal}, ` : marker ? "Paragraph, " : "") +
      name;
    bullet.className = "bullet";
    bullet.title = "Zoom in";
    if (controls && touch.matches) {
      bullet.title = "Zoom in · Hold for bullet actions";
      bullet.ariaDescription =
        (bullet.ariaDescription ? bullet.ariaDescription + ". " : "") +
        "Hold for bullet actions";
    }
    bullet.onmousedown = (e) => e.preventDefault();
    if (controls && !touch.matches) {
      const menu = button(
        el,
        "",
        (event) => {
          if (byId.get(id)?.line !== el) return;
          if (activeRow() !== row || activePreview)
            menu.focus({ preventScroll: true });
          if (activeRow() === row)
            showActions(menu.getBoundingClientRect(), !event.detail);
        },
        "Bullet actions",
      );
      picker.icon(menu, "more");
      menu.className = "rowMenu";
      menu.ariaHasPopup = "dialog";
      menu.ariaKeyShortcuts = "Control+Shift+. Meta+Shift+.";
      menu.title = "Bullet actions";
    }
    let toggle;
    const labSource =
      storage.ordered && (policy & 7) === 1 && (rowKind === 1 || rowKind === 2);
    if ((controls || labSource) && canonical && policy & 1)
      toggle = rowControls(row, source, locked, !!(policy & 8), name);
    else if (policy & 8) {
      const check = add(el, "span");
      check.className = "taskCheck";
      check.role = "checkbox";
      check.ariaLabel = `Task ${name}`;
      check.ariaDisabled = "true";
      check.ariaChecked = String(done);
    }
    const body = add(el, "div");
    body.className = "rowText";
    body.dir = "auto";
    completion(el, done);
    if (labSource && policy & 8) labCheck(el.querySelector(".taskCheck"), row);
    if (countLabel && canonical) {
      const trigger = button(
        el,
        String(places),
        () => openPlaces(trigger, row, canonical, locked),
        `Appears in ${countLabel}, ${mirror ? "mirror" : "source"} ${index + 1}`,
      );
      add(trigger, "span", " places");
      trigger.title = `Appears in ${countLabel}`;
      trigger.className = "places";
      trigger.ariaHasPopup = "dialog";
      trigger.onmousedown = (e) => e.preventDefault();
      if (mirror && canonical.end > canonical.index + 1) mirrorToggle(row);
    }
    if (locked) {
      el.dataset.locked = "";
      const icon = add(
        el.querySelector(".completion:not(.taskCheck)") || el,
        "span",
      );
      icon.className = "lockBadge";
      if (icon.parentNode === el) body.before(icon);
      icon.role = "img";
      icon.ariaLabel = icon.title = "Locked";
    }
    creatorMark(body);
    if (mirror || locked) {
      const info = add(el, "div");
      info.className = "rowInfo";
      info.role = "group";
      info.ariaLabel = `Details for ${name}`;
      // Safari blurs the field before dispatching a button click. Don't let
      // that hide the focused row's actions halfway through a tap.
      info.onmousedown = (e) => e.preventDefault();
      const label = add(info, "span");
      if (mirror || countLabel)
        add(label, "strong", mirror ? "Mirror" : "Source");
      if (mirror) {
        el.dataset.mirror = "";
        button(
          info,
          "Show source",
          () => show(source),
          `Show source of mirror ${index + 1}`,
        ).disabled = !canonical;
      }
      if (locked) {
        const owner = byId.get(w.blood_ios_lock_owner(book, id));
        const bridge = byId.get(w.blood_ios_lock_bridge?.(book, id));
        if (label.firstChild) label.append(" · ");
        const reason = add(label, "span", "Locked");
        if (owner && owner.id !== id) {
          if (bridge === owner) reason.append(" by a mirror");
          else {
            reason.append(bridge ? " through a mirror in " : " by ");
            add(reason, "bdi", title(owner));
          }
          body.ariaDescription =
            (done ? "Completed. " : "") + reason.textContent;
          const action = bridge ? "Show mirror" : "Show lock";
          button(
            info,
            action,
            () => show((bridge || owner).id),
            `${action}: ${reason.textContent}`,
          );
        }
      }
    }
    if (locked) {
      // Keep focus and selection on the read-only text. Navigation, Copy and
      // Undo still work. Holding a key never stacks rejection animations.
      body.onkeydown = (e) => {
        if (e.target !== body) return;
        const typing =
          e.ctrlKey || e.metaKey
            ? ["x", "v"].includes(e.key.toLowerCase())
            : e.key.length === 1 || e.key === "Dead" || e.isComposing;
        if (!typing && !["Backspace", "Delete", "Enter"].includes(e.key))
          return;
        e.preventDefault();
        if (
          controls &&
          !e.metaKey &&
          !e.ctrlKey &&
          (e.key === "Enter" || e.key === "Backspace")
        )
          status.textContent = "This bullet is locked. Nothing changed.";
        el.classList.add("rejected");
      };
      el.onanimationend = () => el.classList.remove("rejected");
    }
    // Text and its save overlay must use an unlocked source, task or not.
    if (
      storage.readonly ||
      locked ||
      !canonical ||
      !(policy & 1) ||
      (w.blood_ios_row_policy(book, source) & 7) !== 1
    ) {
      preview(body, row, text);
      // Touch WebKit can otherwise keep sending input to the previous source
      // after the user taps a mirror or a lock badge.
      body.tabIndex = 0;
      body.role = "textbox";
      body.ariaReadOnly = "true";
      el.onclick = (e) => {
        if (!e.target.closest("button,a,.mirrorPreview"))
          body.focus({ preventScroll: true });
      };
      body.ariaLabel = `${locked ? "Locked" : "Read-only"} ${name}`;
      if (done && !body.ariaDescription) body.ariaDescription = "Completed";
      return el;
    }
    textEditor(row, body, {
      source,
      text,
      done,
      name,
      mirror,
      rowKind,
      toggle,
    });
    if (hasMedia && rowKind === 5) {
      el.dataset.embed = "";
      renderPlayer(row, text);
    }
    return el;
  }

  function textEditor(
    row,
    body,
    { source, text, done, name, mirror, rowKind, toggle, projection },
  ) {
    const { id, line: el } = row;
    const subject = projection?.target ?? row;
    const field = add(body, controls ? "div" : "textarea");
    if (controls) {
      field.contentEditable = "plaintext-only";
      field.className = "reading";
      field.role = "textbox";
      field.ariaMultiLine = "true";
      field.ariaPlaceholder =
        homeOutline && !root && count === 1
          ? "Start typing or press / for commands"
          : "Untitled";
      field.spellcheck = true;
    } else {
      field.rows = 1;
      field.placeholder = "Untitled";
      field.value = text;
    }
    field.dir = "auto";
    field.ariaLabel = `Edit ${name}`;
    if (done) field.ariaDescription = "Completed";
    body.dataset.value = text;
    preview(body, row, text);
    let before,
      silentKey = false,
      escapeTab = false,
      literalPaste = false;
    // A detached editor can still deliver compositionend, native history
    // or delayed input. A recycled transport key is not the original UUID.
    const live = () =>
      field.isConnected &&
      byId.get(id) === row &&
      row.line === el &&
      el.contains(field);
    const selection = () => {
      const { a, b } = rangeOf(field);
      return [a, b];
    };
    const atStart = () => {
      const [at, end] = selection();
      if (projection)
        return (
          at === end && (at === 0 || w.blood_ios_split_edge(book, source, at))
        );
      return (
        at === end &&
        (at === 0 ||
          (at <= 2 && valueOf(field).startsWith("> ")) ||
          w.blood_ios_split_edge(book, id, at))
      );
    };
    function replace(value, range = rangeOf(field)) {
      if (!live() || composing || $("dialog[open]")) return;
      const { a, b } = range,
        end = a + value.length,
        original = valueOf(field);
      before = [a, b];
      commit(null, original.slice(0, a) + value + original.slice(b), {
        a: end,
        b: end,
      });
    }
    function format(action, range, url = "", label = "", valid, prior = range) {
      if (!live() || composing) return;
      const original = body.dataset.value,
        dest = flagsPtr + 32768;
      if (valueOf(field) !== original) return;
      writeSource(original);
      writeSource(url, dest);
      writeSource(label, dest + 4096);
      if (
        !w.blood_ios_format(
          ptr,
          original.length,
          range.a,
          range.b,
          action,
          dest,
          url.length,
          dest + 4096,
          label.length,
          flagsPtr,
          16384,
          ptr + 32768,
          5,
          disabledPlugins(),
        )
      ) {
        status.textContent = "Could not apply formatting. Nothing changed.";
        return;
      }
      const [at, length, size, start, count] = new Uint32Array(
        w.memory.buffer,
        ptr + 32768,
        5,
      );
      // Link's slash edit identifies the query. Replace it only on Save so
      // Cancel leaves it intact and one Undo reverses the whole insertion.
      if (action === 26) return editLink({ a: at, b: at + length }, valid);
      const replacement = decode.decode(
        new Uint16Array(w.memory.buffer, flagsPtr, size),
      );
      before = [prior.a, prior.b];
      // A pasted link (action 9) carries a trailing space; keep the caret past
      // it so the token folds, as the pilot editor and links plugin do.
      let next =
        action === 6 || action === 9
          ? { a: at + size, b: at + size }
          : { a: start, b: start + count, direction: range.direction };
      if (action >= 10 && action <= 16) {
        const map = (pos) =>
          w.blood_ios_highlight_position(pos, ptr + 32768, 5);
        next = { a: map(prior.a), b: map(prior.b), direction: prior.direction };
      }
      commit(
        null,
        original.slice(0, at) + replacement + original.slice(at + length),
        next,
      );
      return next;
    }
    function editLink(range, slashValid) {
      if (!live() || composing || $("dialog[open]")) return;
      const original = body.dataset.value,
        prior = rangeOf(field);
      if (
        host.selectedText(field, original, range.a, range.b).length !==
        range.b - range.a
      )
        return;
      const url = $("#url"),
        label = $("#label"),
        dialog = url.closest("dialog");
      writeSource(original);
      if (slashValid) {
        label.value = "";
        url.value = "";
      } else if (
        w.blood_ios_link(
          ptr,
          original.length,
          range.a,
          range.b,
          ptr + 32768,
          4,
          disabledPlugins(),
        )
      ) {
        const [a, x, y, b] = new Uint32Array(w.memory.buffer, ptr + 32768, 4);
        label.value = original.slice(x, y);
        url.value = original.slice(y + 2, b - 1);
        range = { a, b };
      } else {
        label.value = original.slice(range.a, range.b);
        url.value = "";
      }
      function close(e) {
        e.preventDefault();
        if (
          e.type === "submit" &&
          (label.value.length > 2048 || url.value.length > 2048)
        ) {
          const input = label.value.length > 2048 ? label : url;
          input.setCustomValidity(
            "Keep each link field under 2,049 characters.",
          );
          input.reportValidity();
          input.setCustomValidity("");
          return;
        }
        dialog.close();
        if (
          !live() ||
          original !== body.dataset.value ||
          (slashValid && !slashValid())
        )
          return;
        field.focus({ preventScroll: true });
        place(field, prior);
        if (e.type === "submit")
          format(
            6,
            range,
            url.value,
            label.value.trim().replace(/\s+/g, " ") || url.value,
          );
      }
      dialog.oncancel = $("#cancel").onclick = url.form.onsubmit = close;
      dialog.showModal();
      url.focus();
    }
    function structuralKey(e, action) {
      if (
        document.activeElement !== field ||
        !live() ||
        e.defaultPrevented ||
        !e.cancelable
      )
        return;
      e.preventDefault();
      if (e.repeat) return;
      if (action === 8 && storage.ordered) {
        // Retract only the last unsent Return. Never delete a synced sibling
        // or undo a later edit just because the caret is at the start.
        const step = storage.ordered.journal.steps.at(-1);
        if (
          !outlineSearch &&
          row !== root &&
          activeRow() === row &&
          step?.kind === "split" &&
          step.id === physical(id) &&
          storage.canInsert?.() &&
          w.blood_ios_split_edge(book, id, 0)
        )
          replay(9);
        return;
      }
      if (projection) projection.change(action, field);
      else structure(row, action, field);
    }
    // Blood edits the shared source but records the physical occurrence for
    // focus. A refused prefix must still reach the browser as ordinary text.
    function changeMarker(action, input) {
      if (
        projection ||
        !controls ||
        !live() ||
        composing ||
        rowKind === 5 ||
        $("dialog[open]")
      )
        return;
      const { direction } = rangeOf(field);
      const pos = ptr + 32768;
      new Uint32Array(w.memory.buffer, pos, 4).set(selection());
      if (
        action === rowKind ||
        valueOf(field) !== body.dataset.value ||
        w.blood_ios_marker(book, id, action, pos, 4) !== id
      ) {
        if (!input) {
          if (action !== rowKind)
            status.textContent = "Couldn’t change the marker. Nothing changed.";
          const prior = rangeOf(field);
          field.focus({ preventScroll: true });
          place(field, prior);
        }
        return;
      }
      input?.preventDefault();
      const [, , a, b] = new Uint32Array(w.memory.buffer, pos, 4);
      storage.save(); // A text overlay cannot carry a marker or completion change.
      indexRows();
      remember({ id, source, direction });
      finishStructure(id, { a, b, direction });
    }
    if (controls) {
      function editTarget() {
        const original = body.dataset.value,
          canonical = byId.get(source);
        const allowed = () =>
          live() &&
          !composing &&
          !storage.readonly &&
          !storage.stale &&
          localOutline() &&
          canonical &&
          byId.get(source) === canonical &&
          (w.blood_ios_row_policy(book, source) & 7) === 1 &&
          (projection
            ? projection.editable() && mirrorSlot(id, projection.preview)
            : (w.blood_ios_row_policy(book, id) & 3) === 1 &&
              (w.blood_ios_mirror_source(book, id) || id) === source) &&
          valueOf(field) === original &&
          body.dataset.value === original &&
          read(canonical).text === original;
        return { original, allowed };
      }
      function displayAs() {
        if (!mediaAvailable()) return;
        const { original, allowed } = editTarget(),
          revision = storage.edits;
        const current = selectionSnapshot(row, revision),
          filter = outlineSearch;
        const prior = rangeOf(field);
        const valid = () =>
          current() &&
          visible[row.slot] === row &&
          filter === outlineSearch &&
          !el.contains(activePreview) &&
          mediaAvailable() &&
          allowed() &&
          lockReady();
        function display(action) {
          writeSource(original);
          new Uint32Array(w.memory.buffer, ptr + 32768, 4).set([
            prior.a,
            prior.b,
            0,
            0,
          ]);
          return w.blood_ios_display(
            book,
            id,
            ptr,
            original.length,
            action,
            ptr + 32768,
            4,
          );
        }
        const mode = display(0);
        const customTitle =
          new Uint32Array(w.memory.buffer, ptr + 32768, 4)[2] === 1;
        if (!mode || !valid()) return;
        const item = button(bulletActions, "Display as", (event) => {
          if (!trustedActivation(event) || !item.isConnected || !valid())
            return;
          chooseStyle(row, mode, apply, {
            display: { customTitle, places: w.blood_ios_occurrences(book, id) },
          });
        });
        item.className = "turnInto";
        item.ariaHasPopup = "dialog";
        item.dataset.display = "";
        async function apply(action, event, dialog) {
          if (
            !trustedActivation(event) ||
            dialog.ariaBusy === "true" ||
            action === mode
          )
            return;
          dialog.ariaBusy = "true";
          let saved = true;
          try {
            await storage.checkRevision(revision);
          } catch {
            saved = false;
          }
          if (!dialog.open || !dialog.isConnected) return;
          if (
            !saved ||
            !valid() ||
            display(0) !== mode ||
            display(action) !== id
          ) {
            dialog.close("expired");
            notify(
              "Couldn’t change the display. Check the note and try again.",
            );
            return;
          }
          const [, , a, b] = new Uint32Array(w.memory.buffer, ptr + 32768, 4);
          dialog.close("apply");
          // Text and kind are one Blood patch, not a typing overlay followed by a marker change.
          storage.save();
          indexRows();
          remember({ id, source, direction: prior.direction });
          finishStructure(id, { a, b });
        }
      }
      function highlightColor(offset) {
        if ($("dialog[open]") || !Number.isInteger(offset)) return false;
        const { original, allowed } = editTarget(),
          revision = storage.edits;
        const valid = () =>
          !scribbling() &&
          revision === storage.edits &&
          !calendarView?.blocked() &&
          allowed();
        if (!valid()) return false;
        // Never search for its text: a row may contain identical highlights.
        const range = { a: offset, b: offset },
          prior = rangeOf(field);
        writeSource(original);
        if (
          !w.blood_ios_highlight_at?.(
            ptr,
            original.length,
            offset,
            ptr + 32768,
            4,
            disabledPlugins(),
          )
        )
          return false;
        const [at, , end, color] = new Uint32Array(
          w.memory.buffer,
          ptr + 32768,
          4,
        );
        // Use the folded projection for the sample, not raw Markdown, hidden
        // destinations or revealed spoilers. Exploring never writes the row.
        new Uint32Array(w.memory.buffer, ptr + 32768, 2).fill(0xffffffff);
        if (
          !w.blood_ios_style(
            ptr,
            original.length,
            0,
            0,
            ptr + 32768,
            2,
            flagsPtr,
            original.length,
            disabledPlugins(),
          )
        )
          return false;
        const flags = new Uint16Array(
          w.memory.buffer,
          flagsPtr + 2 * at,
          end - at,
        ).slice();
        const runs = host.rich(original.slice(at, end), flags, true);
        const sample = document.createElement("mark");
        sample.dir = "auto";
        const current = 10 + color;
        for (const part of runs.querySelectorAll(".mark")) {
          const flag = flags[+part.dataset.offset];
          if (flag & 16384) continue;
          const span = add(sample, "span", part.textContent);
          span.style.fontWeight = part.style.fontWeight;
          span.style.fontStyle = part.style.fontStyle;
          span.style.textDecoration = part.style.textDecoration;
        }
        if (!sample.textContent) sample.textContent = "Highlight";
        const swatch = (id) =>
          id === 10
            ? "transparent"
            : host.pairedColor(w.blood_ios_highlight, (id - 10) << 10);
        function paint(id) {
          const fill = swatch(id);
          sample.style.backgroundColor = fill;
          for (const mark of field.querySelectorAll(".mark")) {
            const pos = Number(mark.dataset.offset);
            if (pos >= at && pos < end && !(flags[pos - at] & 16384))
              mark.style.setProperty("--bg", fill);
          }
        }
        const anchor = (
          field.querySelector(
            `.mark[data-offset="${offset}"],.pen[data-start="${offset}"]`,
          ) ?? field
        ).getBoundingClientRect();
        const top = header.getBoundingClientRect().bottom + 8;
        function reveal(dialog) {
          const bottom = dialog.getBoundingClientRect().top - 12;
          const box = field.getBoundingClientRect();
          const rect =
            box.height <= bottom - top
              ? box
              : ([...field.querySelectorAll(".mark")]
                  .find(
                    (el) =>
                      +el.dataset.offset >= at && +el.dataset.offset < end,
                  )
                  ?.getBoundingClientRect() ?? box);
          if (rect.bottom > bottom)
            main.scrollBy(0, Math.min(rect.top - top, rect.bottom - bottom));
        }
        pickHighlight(
          (action) => {
            if (body.dataset.value === original) paint(current);
            if (!valid() || $("dialog[open]")) return;
            field.focus({ preventScroll: true });
            place(field, prior);
            if (action && action !== current && valid())
              format(action, range, "", "", undefined, prior);
          },
          { sample, current, paint, swatch, anchor, top, reveal },
        );
        return true;
      }
      function attachment() {
        if (!w.blood_ios_file) return;
        const { original, allowed } = editTarget(),
          revision = storage.edits;
        if (!allowed()) return;
        return () => {
          if ($("dialog[open]") || !allowed() || storage.edits !== revision)
            return;
          const end = original.length;
          attach(
            host,
            original,
            fileToken,
            allowed,
            (next, at) => {
              if (!commit(null, next, { a: at, b: at }, [end, end], true))
                return false;
              return field.querySelector(`.atom[data-start="${end}"]`) || field;
            },
            imageToken,
          );
        };
      }
      function fileActions(file) {
        const { original, allowed } = editTarget();
        openAttachment(
          file,
          original,
          allowed() &&
            ((next, at, remove) => {
              if (!allowed() || !field.contains(file)) return false;
              const start = Number(file.dataset.start);
              if (!commit(null, next, { a: at, b: at }, [start, start], true))
                return false;
              if (remove) {
                const step = past.at(-1),
                  kind = file.dataset.kind === "0" ? "Image" : "File";
                moved.replaceChildren();
                add(moved, "span", kind + " removed from note").role = "status";
                button(
                  moved,
                  "Undo",
                  () => {
                    if (!moved.hidden && past.at(-1) === step) replay(9);
                  },
                  `Undo ${kind.toLowerCase()} removal`,
                );
                moved.hidden = false;
              }
              return (
                field.querySelector(`.atom[data-start="${start}"]`) || field
              );
            }),
          !!projection || w.blood_ios_occurrences(book, source) > 1,
          allowed,
        );
      }
      commands.set(projection ? body.parentNode : el, {
        field,
        source,
        nest: (action, commit) =>
          projection
            ? projection.change(action, field, commit)
            : !mirror &&
              row !== root &&
              movable(row) &&
              structure(row, action, field, commit),
        file: fileActions,
        attachment,
        consumeSlash(start, at) {
          const { original, allowed } = editTarget();
          if (
            projection ||
            !allowed() ||
            original[start] !== "/" ||
            start >= at
          )
            return;
          // Strip only the source-space query. Canceling a later picker
          // leaves this edit in history; Undo restores the text and caret.
          const next = original.slice(0, start) + original.slice(at);
          return (
            commit(null, next, { a: start, b: start }, [at, at]) &&
            live() &&
            body.dataset.value === next
          );
        },
        slash(bit, start, at, valid) {
          if (bit < 8) return format(20 + bit, { a: at, b: at }, "", "", valid);
          if (bit < 12) return changeMarker(101 + bit - 8);
          if (bit === 13 && !plugins.daily) return;
          const trigger = triggers[bit],
            text = valueOf(field),
            end = start + trigger.length;
          if (
            commit(
              null,
              text.slice(0, start) + trigger + text.slice(at),
              { a: end, b: end },
              [at, at],
            )
          )
            suggest(field, subject, commit);
        },
        openCommands:
          !projection &&
          rowKind !== 5 &&
          (() => {
            const { a, b } = rangeOf(field);
            if (a !== b || !live() || composing || !positionLocal()) return;
            replace(a && !/\s/.test(valueOf(field)[a - 1]) ? " /" : "/");
            suggest(field, subject, commit);
          }),
        displayAs: hasMedia && !projection ? displayAs : undefined,
        // The selection-format toolbar drives the same Blood edit as the
        // keymap. Keep selection endpoints explicit: an assistive click moves
        // focus to its button before this runs. Return the wrapped interior
        // range so the caller can paint its state and restore the field.
        applyFormat: (action, range) => {
          if (
            !live() ||
            composing ||
            storage.stale ||
            !range ||
            !(range.a < range.b) ||
            range.b > body.dataset.value.length
          )
            return null;
          if (document.activeElement !== field)
            field.focus({ preventScroll: true });
          const next = format(action, range);
          if (!next && live()) place(field, range);
          return next ?? null;
        },
        editLink: (range) => editLink(range),
        turnInto:
          !projection &&
          rowKind !== 5 &&
          (() => chooseStyle(row, rowKind, changeMarker)),
        toggle: projection
          ? () => projection.complete(rangeOf(field))
          : toggle &&
            (() => {
              if (!live() || composing) return;
              const prior = rangeOf(field);
              toggle();
              if (live()) {
                field.focus({ preventScroll: true });
                place(field, prior);
              }
            }),
        link: () => {
          if (!live() || composing || storage.stale || $("dialog[open]"))
            return;
          const prior = rangeOf(field);
          field.focus({ preventScroll: true });
          replace("[[", prior);
          suggest(field, subject, commit);
        },
        breakLine: () => {
          if (!live() || composing) return;
          const prior = rangeOf(field);
          field.focus({ preventScroll: true });
          replace("\n", prior);
        },
      });
      field.oncontextmenu = (e) => {
        if (e.defaultPrevented || !e.target.matches(".mark,.pen")) return;
        const { offset, start } = e.target.dataset;
        if (highlightColor(Number(offset ?? start))) {
          e.preventDefault();
          e.stopPropagation();
        }
      };
      field.onclick = (e) => {
        if (!live() || composing || e.target.closest("a")) return;
        if (e.target.matches(".pen")) {
          highlightColor(Number(e.target.dataset.start));
          return;
        }
        if (e.target.matches(".chip")) {
          const at = Number(e.target.dataset.start);
          editLink({ a: at, b: at });
          return;
        }
        // WebKit can refocus the same caret without selectionchange if blur
        // beat Redo's paint. Reveal from the native caret, not the run start.
        if (
          e.target.matches(".mark") &&
          document.activeElement === field &&
          !field.lastFlags
        ) {
          const sel = getSelection();
          if (
            sel.isCollapsed &&
            field.contains(sel.anchorNode) &&
            field.textContent === body.dataset.value
          )
            preview(body, row, body.dataset.value);
          return;
        }
        // A tap inside a non-editable atom otherwise leaves focus on the
        // page, where Select All + Copy would copy the entire outline.
        const atom = e.target.closest("[contenteditable=false]");
        if (atom && getSelection().isCollapsed) {
          field.focus({ preventScroll: true });
          const r = document.createRange();
          r.setStartAfter(atom);
          r.collapse(true);
          getSelection().removeAllRanges();
          getSelection().addRange(r);
        }
      };
      // WebKit suppresses the compatibility click after pointerdown was
      // canceled to keep the caret in the run. Scrolling cancels the pointer.
      field.onpointerup = (e) => {
        if (
          e.isPrimary &&
          e.pointerType === "touch" &&
          e.target.matches(".chip,.pen")
        )
          e.target.click();
      };
      field.onkeydown = (e) => {
        literalPaste = false;
        silentKey =
          e.key === "Unidentified" &&
          !e.isComposing &&
          !composing &&
          !valueOf(field);
        if (
          e.target !== field ||
          composing ||
          e.isComposing ||
          e.keyCode === 229 ||
          e.altKey
        )
          return;
        if (
          (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) &&
          !e.repeat &&
          highlightColor(rangeOf(field).a)
        ) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (!projection) enterSelection(e, row, field);
        if (e.defaultPrevented) return;
        if (e.metaKey || e.ctrlKey) {
          // The paste event carries no modifiers. Arm only this physical
          // field for the browser's immediate response to Mod+Shift+V.
          literalPaste = e.shiftKey && e.key.toLowerCase() === "v";
          if (e.shiftKey && (e.key === "Backspace" || e.key === "Delete")) {
            e.preventDefault();
            if (
              e.isTrusted &&
              !e.repeat &&
              e.metaKey !== e.ctrlKey &&
              !projection &&
              !menu &&
              !outlineSearch &&
              row !== root &&
              field === document.activeElement &&
              activeRow() === row &&
              localOutline() &&
              (movable(row) || mirror)
            )
              removeBranch(row, root, storage.edits, null);
            return;
          }
          if (
            projection &&
            !e.shiftKey &&
            ["enter", "d"].includes(e.key.toLowerCase())
          ) {
            e.preventDefault();
            if (!e.repeat) projection.complete(rangeOf(field));
            return;
          }
          const action = (
            e.shiftKey ? { x: 2, h: 4, s: 5 } : { b: 0, i: 1, u: 3, k: 6 }
          )[e.key.toLowerCase()];
          if (action !== undefined) {
            e.preventDefault();
            if (action === 6) editLink(rangeOf(field));
            else format(action, rangeOf(field));
          }
          return;
        }
        // Escape releases the next Tab (including Shift+Tab) to the browser.
        if (e.key === "Shift") return;
        if (choiceKey(e)) {
          escapeTab = e.key === "Escape";
          return;
        }
        // WebKit can omit beforeinput entirely for a selection ending in
        // a noneditable attachment. Use the same protected splice as Cut.
        if (
          (e.key === "Backspace" || e.key === "Delete") &&
          !getSelection().isCollapsed &&
          field.querySelector('.atom:is([data-kind="0"],[data-kind="1"])')
        ) {
          e.preventDefault();
          replace("");
          return;
        }
        if (
          e.key === "Tab" &&
          !escapeTab &&
          (projection || (!mirror && row !== root))
        )
          structuralKey(e, e.shiftKey ? 5 : 4);
        escapeTab = e.key === "Escape";
        if (e.key === "Enter") structuralKey(e, row === root ? 12 : 7); // Shift+Enter also splits.
        if (e.key === "Backspace" && atStart()) structuralKey(e, 8);
      };
      // Gboard sometimes sends only an Unidentified key pair on an empty
      // field. Any input/composition in between rules out silent Backspace.
      field.onkeyup = (e) => {
        literalPaste = false;
        if (
          silentKey &&
          e.key === "Unidentified" &&
          !e.isComposing &&
          !composing &&
          !valueOf(field)
        )
          structuralKey(e, 8);
        silentKey = false;
      };
      field.oncopy = field.oncut = (e) => {
        if (!live() || composing || !e.cancelable || !e.clipboardData) return;
        const { a, b } = rangeOf(field);
        if (a === b) return;
        e.preventDefault();
        e.clipboardData.setData(
          "text/plain",
          host.selectedText(field, valueOf(field), a, b),
        );
        if (e.type === "cut") replace("", { a, b });
      };
      field.onpaste = (e) => {
        const literal = literalPaste;
        literalPaste = false;
        if (!live() || composing || !e.cancelable || e.defaultPrevented) return;
        e.preventDefault();
        silentKey = false;
        if (document.activeElement !== field || $("dialog[open]")) return;
        const value = e.clipboardData?.getData("text/plain") ?? "";
        // Strip one line terminator before deciding whether to parse. The
        // parser handles its own final terminator, including in literal mode.
        const text = value.replace(/\r\n?/g, "\n").replace(/\n$/, "");
        if (text.length > 10 * 1024 * 1024) {
          status.textContent = "That paste is too large. Nothing changed.";
          return;
        }
        if (!literal && !text.includes("\n")) {
          const range = rangeOf(field);
          const link = host.pastedLink(
            e.clipboardData,
            text,
            range.a !== range.b,
            embedsEnabled(),
          );
          if (link) {
            if (link.href.length > 2048 || link.title.length > 2048) {
              status.textContent =
                "Keep each link field under 2,049 characters. Nothing changed.";
              return;
            }
            return format(link.action, range, link.href, link.title);
          }
        }
        if (!value) {
          status.textContent = "Paste plain text here. Nothing changed.";
          return;
        }
        if (!text.includes("\n") || !text.trim()) return replace(text);
        pasteMarkdown(row, field, text, literal, projection);
      };
    } else if (storage.ordered && !mirror) {
      field.onkeydown = (e) => {
        if (
          composing ||
          e.isComposing ||
          e.keyCode === 229 ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.key === "Shift"
        )
          return;
        if (e.key === "Enter" && !e.shiftKey) return structuralKey(e, 13);
        if (
          e.key === "Backspace" &&
          !field.selectionStart &&
          !field.selectionEnd
        )
          return structuralKey(e, 8);
        if (e.key === "Tab" && !escapeTab) {
          const action = e.shiftKey ? 5 : 4;
          if (structure(row, action, field, false)) structuralKey(e, action);
          else if (storage.ordered.pending) {
            e.preventDefault();
            status.textContent =
              "Sync before another move. Press Esc then Tab to move focus.";
          }
        }
        escapeTab = e.key === "Escape";
      };
    }
    field.onpointerdown = (e) => {
      if (live()) w.blood_ios_break_run(book);
      if (
        e.target.matches(".chip,.pen") ||
        (e.button === 2 && e.target.matches(".mark"))
      )
        e.preventDefault();
    };
    field.onblur = () => {
      if (menu?.field === field) closeChoices();
      if (!live()) return;
      silentKey = escapeTab = literalPaste = false;
      if (!composing) {
        rangeOf(field, true);
        commit();
        if (controls) preview(body, row, body.dataset.value);
      }
      w.blood_ios_break_run(book);
    };
    field.addEventListener("compositionstart", () => {
      if (live()) {
        closeChoices();
        silentKey = false;
        composing = true;
        before = selection();
      }
    });
    field.addEventListener("compositionend", () => {
      if (live()) {
        composing = false;
        commit();
        suggest(field, subject, commit);
      }
    });
    field.onbeforeinput = (e) => {
      silentKey = false;
      if (!live() || composing || e.isComposing) return;
      if (
        (e.inputType === "insertParagraph" ||
          e.inputType === "insertLineBreak") &&
        choiceKey(e, "Enter")
      )
        return;
      before = selection();
      if (
        storage.ordered &&
        !mirror &&
        e.inputType === "deleteContentBackward" &&
        before[0] === 0 &&
        before[1] === 0
      )
        return structuralKey(e, 8);
      if (
        !controls &&
        storage.ordered &&
        !mirror &&
        e.inputType === "insertParagraph"
      )
        return structuralKey(e, 13);
      if (controls) {
        if (
          e.inputType === "insertText" &&
          e.cancelable &&
          /[\r\n]/.test(e.data)
        ) {
          e.preventDefault();
          replace(e.data.replace(/\r\n?/g, "\n"));
          return;
        }
        if (
          e.inputType === "insertText" &&
          e.cancelable &&
          !e.defaultPrevented &&
          !e.dataTransfer &&
          document.activeElement === field &&
          before[0] === before[1] &&
          (before[0] === 1 || before[0] === 2) &&
          (e.data === " " || e.data === "]")
        )
          return changeMarker(e.data.charCodeAt(0), e);
        if (
          e.inputType === "insertParagraph" ||
          e.inputType === "insertLineBreak"
        )
          return structuralKey(e, row === root ? 12 : 7);
        if (e.inputType === "deleteContentBackward" && atStart())
          return structuralKey(e, 8);
      }
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        replay(e.inputType === "historyUndo" ? 9 : 10);
        return;
      }
    };
    field.oninput = (e) => {
      silentKey = false;
      if (!live() || composing || e.isComposing) return;
      if (
        controls &&
        (e.inputType === "insertParagraph" || e.inputType === "insertLineBreak")
      ) {
        // A non-cancelable native line break must not silently replace a
        // selection if the engine refuses the corresponding structural edit.
        const [a, b] = before || [0, 0];
        preview(body, row, body.dataset.value, { a, b });
        before = null;
        if (projection) return projection.refuse();
        status.textContent =
          "Can’t split here. Choose More → Insert line break. Nothing changed.";
        return;
      }
      commit(e.inputType);
      suggest(field, subject, commit);
    };
    function commit(
      type,
      value = valueOf(field),
      restore,
      old = before || [0, 0],
      fileAction = false,
    ) {
      if (!live()) return;
      before = null;
      if (!fileAction && value !== body.dataset.value) {
        const protectedValue = host.protectFiles(
          body.dataset.value,
          value,
          ...old,
        );
        if (protectedValue === null || protectedValue === body.dataset.value) {
          if (controls)
            preview(body, row, body.dataset.value, { a: old[0], b: old[1] });
          else {
            field.value = body.dataset.value;
            field.setSelectionRange(...old);
          }
          status.textContent = "Open the attachment to remove it.";
          return;
        }
        value = protectedValue;
      }
      if (
        value ===
        (controls
          ? body.dataset.value
          : body.dataset.value.replace(/\r\n?/g, "\n"))
      ) {
        if (restore) place(field, restore);
        return;
      }
      const kind =
        { insertText: 1, deleteContentBackward: 2, deleteContentForward: 3 }[
          type
        ] || 0;
      // Blood stores sorted UTF-16 endpoints. Read the original direction
      // before selection() replaces this occurrence's pre-input range.
      const direction =
        controls && old[0] !== old[1]
          ? ranges.get(field)?.direction
          : undefined;
      const after = restore ? [restore.a, restore.b] : selection();
      if (
        value.length > 16384 ||
        (projection && !projection.editable()) ||
        !bookEdit(source, 0, value, [...old, ...after], kind)
      ) {
        if (controls)
          preview(body, row, body.dataset.value, { a: old[0], b: old[1] });
        else {
          field.value = body.dataset.value;
          field.setSelectionRange(...old);
        }
        status.textContent =
          value.length > 16384
            ? "This row can contain up to 16,384 UTF-16 units."
            : "Edit rejected. The original text is unchanged.";
        return;
      }
      if (
        controls &&
        root &&
        source !== root.id &&
        (body.dataset.value.includes("[[") || value.includes("[["))
      ) {
        clearTimeout(pendingLinks);
        pendingLinks = setTimeout(refreshBacklinks, 450);
      }
      if (projection) body.parentNode.querySelector(".mirrorGuard")?.remove();
      remember({
        id,
        source,
        preview: projection?.preview,
        before: body.dataset.value,
        direction,
      });
      calendarView?.edited(byId.get(source).uuid, value);
      refresh(source, value, undefined, restore);
      return true;
    }
  }

  function revealCaret(field, sel) {
    if (
      !field.contains(sel.focusNode) ||
      !field.contains(sel.anchorNode) ||
      visualViewport?.scale > 1
    )
      return;
    // A wrapped field may be taller than the viewport. Reveal the moving
    // endpoint, not the whole row, and only scroll the virtual list.
    const caret = document.createRange();
    caret.setStart(sel.focusNode, sel.focusOffset);
    caret.collapse(true);
    const line = caret.getBoundingClientRect();
    const top = header.getBoundingClientRect().bottom + 6,
      bottom = main.getBoundingClientRect().bottom - 6;
    const row = field.getBoundingClientRect();
    const rect = row.height <= bottom - top || !line.height ? row : line;
    const delta =
      rect.bottom > bottom ? rect.bottom - bottom : Math.min(0, rect.top - top);
    if (Math.abs(delta) >= 1) main.scrollBy(0, delta);
  }
  // Both formatting surfaces (the fine-pointer capsule and the coarse editing
  // bar's format mode) render the same buttons and drive the same Blood
  // `blood_ios_format` rule. Keep their glyphs, metadata, selection read,
  // active state and action path together.
  const formatGlyphs = {
    bold: '<path d="M5 6C5 4.58579 5 3.87868 5.43934 3.43934C5.87868 3 6.58579 3 8 3H12.5789C15.0206 3 17 5.01472 17 7.5C17 9.98528 15.0206 12 12.5789 12H5V6Z"/><path d="M12.4286 12H13.6667C16.0599 12 18 14.0147 18 16.5C18 18.9853 16.0599 21 13.6667 21H8C6.58579 21 5.87868 21 5.43934 20.5607C5 20.1213 5 19.4142 5 18V12"/>',
    italic: '<path d="M12 4H19"/><path d="M8 20L16 4"/><path d="M5 20H12"/>',
    strike:
      '<path d="M4 12H20"/><path d="M17.5 7.66667C17.5 5.08934 15.0376 3 12 3C8.96243 3 6.5 5.08934 6.5 7.66667C6.5 8.15279 6.55336 8.59783 6.6668 9M6 16.3333C6 18.9107 8.68629 21 12 21C15.3137 21 18 19.6667 18 16.3333C18 13.9404 16.9693 12.5782 14.9079 12"/>',
    underline:
      '<path d="M5.5 3V11.5C5.5 15.0899 8.41015 18 12 18C15.5899 18 18.5 15.0899 18.5 11.5V3"/><path d="M3 21H21"/>',
    highlight:
      '<path d="M6.6777 16.2071L8.79289 18.3223M6.6777 16.2071L2.5 20.5H6.5L8.79289 18.3223M6.6777 16.2071C6.28717 15.8166 6.29534 15.1872 6.63537 14.752C7.42742 13.7383 7.71531 12.8216 7.79924 12.1382C7.89158 11.3863 8.07366 10.5734 8.60933 10.0377L9.50122 9.14828M8.79289 18.3223C9.18342 18.7128 9.81278 18.7047 10.248 18.3646C11.2617 17.5726 12.1784 17.2847 12.8618 17.2008C13.6137 17.1084 14.4266 16.9263 14.9623 16.3907L15.8517 15.4988M15.8517 15.4988L9.50122 9.14828M15.8517 15.4988C16.2422 15.8893 16.8754 15.8893 17.2659 15.4988L21.5 11.2647M9.50122 9.14828C9.1107 8.75776 9.1107 8.12459 9.50122 7.73407L13.7353 3.5"/>',
    spoiler:
      '<path d="M19.439 15.439C20.3636 14.5212 21.0775 13.6091 21.544 12.955C21.848 12.5287 22 12.3155 22 12C22 11.6845 21.848 11.4713 21.544 11.045C20.1779 9.12944 16.6892 5 12 5C11.0922 5 10.2294 5.15476 9.41827 5.41827M6.74742 6.74742C4.73118 8.1072 3.24215 9.94266 2.45604 11.045C2.15201 11.4713 2 11.6845 2 12C2 12.3155 2.15201 12.5287 2.45604 12.955C3.8221 14.8706 7.31078 19 12 19C13.9908 19 15.7651 18.2557 17.2526 17.2526"/><path d="M9.85786 10C9.32783 10.53 9 11.2623 9 12.0711C9 13.6887 10.3113 15 11.9289 15C12.7377 15 13.47 14.6722 14 14.1421"/><path d="M3 3L21 21"/>',
    link: '<path d="M9.14339 10.691L9.35031 10.4841C11.329 8.50532 14.5372 8.50532 16.5159 10.4841C18.4947 12.4628 18.4947 15.671 16.5159 17.6497L13.6497 20.5159C11.671 22.4947 8.46279 22.4947 6.48405 20.5159C4.50532 18.5372 4.50532 15.329 6.48405 13.3503L6.9484 12.886"/><path d="M17.0516 11.114L17.5159 10.6497C19.4947 8.67095 19.4947 5.46279 17.5159 3.48405C15.5372 1.50532 12.329 1.50532 10.3503 3.48405L7.48405 6.35031C5.50532 8.32904 5.50532 11.5372 7.48405 13.5159C9.46279 15.4947 12.671 15.4947 14.6497 13.5159L14.8566 13.309"/>',
  };
  const formatSpecs = [
    ["bold", "Bold", "0", "Control+b Meta+b"],
    ["italic", "Italic", "1", "Control+i Meta+i"],
    ["strike", "Strikethrough", "2", "Control+Shift+x Meta+Shift+x"],
    ["underline", "Underline", "3", "Control+u Meta+u"],
    ["highlight", "Highlight", "4", "Control+Shift+h Meta+Shift+h"],
    ["spoiler", "Spoiler", "5", "Control+Shift+s Meta+Shift+s"],
    ["link", "Link", "link", "Control+k Meta+k"],
  ];
  const atomAt = (node) =>
    (node.nodeType === 1 ? node : node.parentElement)?.closest(
      '[contenteditable="false"]',
    ) ?? null;
  function buildFormatButtons(container) {
    const items = formatSpecs.map(([key, label, action, keys], index) => {
      if (index === 4) {
        const divider = add(container, "span");
        divider.className = "formatDivider";
        divider.setAttribute("aria-hidden", "true");
      }
      const item = add(container, "button");
      item.type = "button";
      item.dataset.action = action;
      item.ariaLabel = item.title = label;
      item.ariaKeyShortcuts = keys;
      item.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24">${formatGlyphs[key]}</svg>`;
      if (action !== "link") item.setAttribute("aria-pressed", "false");
      return item;
    });
    return items.filter((item) => item.dataset.action !== "link");
  }
  function selectionFormatTarget(editor) {
    if (
      !w.blood_ios_active ||
      !localOutline() ||
      composing ||
      storage.stale ||
      $("dialog[open]")
    )
      return null;
    const sel = getSelection();
    if (!sel || sel.rangeCount !== 1 || sel.isCollapsed) return null;
    const dom = sel.getRangeAt(0);
    const editable = (node) =>
      (node.nodeType === 1 ? node : node.parentElement)?.closest(
        '[contenteditable="plaintext-only"]',
      ) ?? null;
    const field = editable(dom.startContainer);
    if (
      !field ||
      !field.isConnected ||
      field !== editable(dom.endContainer) ||
      !tree.contains(field) ||
      (editor && editor.field !== field)
    )
      return null;
    const body = field.parentNode;
    if (
      !body ||
      body.dataset.value === undefined ||
      valueOf(field) !== body.dataset.value
    )
      return null;
    const api = commands.get(field.closest(".inlineChildren>div,.line"));
    if (!api || api.field !== field || !api.applyFormat) return null;
    // A lone folded chip has nothing to wrap (Dotflowy's getSelectedAtom).
    if (atomAt(dom.startContainer) || atomAt(dom.endContainer)) return null;
    if (
      dom.startContainer === dom.endContainer &&
      dom.endOffset === dom.startOffset + 1
    ) {
      const child = dom.startContainer.childNodes[dom.startOffset];
      if (child?.nodeType === 1 && child.contentEditable === "false")
        return null;
    }
    // Read the live DOM selection even while keyboard focus sits on a format
    // button. A cached range can lag behind Undo/Redo until the next frame.
    const range = rangeOf(field, true);
    if (!(range.a < range.b) || range.b > body.dataset.value.length)
      return null;
    writeSource(body.dataset.value);
    const active = w.blood_ios_active(
      ptr,
      body.dataset.value.length,
      range.a,
      range.b,
    );
    return { api, field, range, active };
  }
  function paintFormatButtons(toggles, active) {
    for (const item of toggles) {
      const bit = 1 << Number(item.dataset.action);
      item.setAttribute("aria-pressed", String((active & bit) !== 0));
    }
  }
  function applyFormatButton(item, target) {
    const { api, range } = target;
    if (item.dataset.action === "link") {
      api.editLink(range);
      return null;
    }
    return api.applyFormat(Number(item.dataset.action), range);
  }
  if (localOutline() && matchMedia("(pointer:coarse)").matches)
    installEditingBar();
  if (controls && w.blood_ios_format && w.blood_ios_active)
    installSelectionFormat();
  function installEditingBar() {
    const bar = add(document.body, "div");
    bar.id = "editingBar";
    bar.role = "toolbar";
    bar.ariaLabel = "Outline editing";
    bar.hidden = true;
    // Free Hugeicons ListIndentDecrease/Increase, CheckmarkSquare01 and ArrowDown01.
    function icon(name, path) {
      const item = button(bar, "", null, name);
      item.title = name;
      item.tabIndex = -1;
      item.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>`;
      return item;
    }
    const lines = "M11 12H21M11 19H21M11 5H21";
    const outdent = icon("Outdent", lines + "M7 16S3 13.054 3 12S7 8 7 8");
    const indent = icon("Indent", lines + "M3 16S7 13.054 7 12S3 8 3 8");
    const complete = icon(
      "Complete",
      "M2.5 12C2.5 7.52 2.5 5.28 3.89 3.89S7.52 2.5 12 2.5S18.72 2.5 20.11 3.89S21.5 7.52 21.5 12S21.5 18.72 20.11 20.11S16.48 21.5 12 21.5S5.28 21.5 3.89 20.11S2.5 16.48 2.5 12ZM8 13.75S9.6 14.66 10.4 16C10.4 16 12.8 10.75 16 9",
    );
    const palette = icon("Command menu", "M8 20L16 4");
    const dismiss = icon(
      "Dismiss keyboard",
      "M7 7H8M11.5 7H12.5M16 7H17M7 12H17M8 19L12 22L16 19M7 3H17Q22 3 22 8V11Q22 16 17 16H7Q2 16 2 11V8Q2 3 7 3Z",
    );
    // Format mode swaps these in for the edit actions on a text selection
    // (ADR 0069). Coarse pointers never install the floating desktop bar, so
    // the single bar above the keyboard changes modes instead of stacking.
    bar.dataset.mode = "edit";
    let barMode = "edit";
    const formatActions = add(bar, "div");
    formatActions.className = "formatActions";
    const formatToggles = buildFormatButtons(formatActions);
    let frame,
      press,
      heldFormat = null,
      formatTarget = null;
    function keyboardUp() {
      const v = visualViewport;
      // iOS may shrink innerHeight as well as pan the visual viewport.
      // Pinch zoom and browser chrome alone don't indicate a keyboard.
      return !(
        v &&
        Math.max(innerHeight, document.documentElement.clientHeight) -
          v.height * v.scale <=
          100
      );
    }
    function current() {
      if (!keyboardUp()) return;
      const field = document.activeElement;
      if (
        !tree.contains(field) ||
        !field.isContentEditable ||
        composing ||
        menu ||
        document.hidden ||
        !document.hasFocus() ||
        storage.stale ||
        $("dialog[open]") ||
        !localOutline()
      )
        return;
      const entry = field.closest(".inlineChildren>div,.line");
      const editor = commands.get(entry);
      if (
        editor?.field === field &&
        activeRow()?.line === field.closest(".line")
      )
        return editor;
    }
    function setEditingViewport() {
      const v = visualViewport;
      document.body.style.setProperty(
        "--editing-height",
        (v?.height ?? innerHeight) + "px",
      );
      document.body.style.setProperty(
        "--editing-top",
        (v?.offsetTop ?? 0) + "px",
      );
    }
    function update() {
      frame = 0;
      const editor = current();
      const barFocused = bar.contains(document.activeElement);
      if (!editor) {
        // Keyboard focus on a format button is not an editing target, but the
        // bar keeps its saved selection and mode alive while the keyboard is up.
        if (
          barFocused &&
          formatTarget &&
          !bar.hidden &&
          keyboardUp() &&
          !composing &&
          !menu &&
          !document.hidden &&
          document.hasFocus() &&
          !storage.stale &&
          !$("dialog[open]") &&
          localOutline()
        ) {
          const fresh = selectionFormatTarget();
          if (fresh) {
            formatTarget = fresh;
            paintFormatButtons(formatToggles, fresh.active);
          }
          setEditingViewport();
          return;
        }
        press = null;
        heldFormat = null;
        formatTarget = null;
        if (!bar.hidden) {
          bar.hidden = true;
          placeHistory();
          document.body.style.removeProperty("--editing-height");
          document.body.style.removeProperty("--editing-top");
          // Restoring the header and footer can move the caret without a
          // scroll event. Anchor suggestions to the new row in this frame.
          if (menu) positionChoices(true);
        }
        barMode = "edit";
        bar.dataset.mode = "edit";
        bar.ariaLabel = "Outline editing";
        return;
      }
      const live = selectionFormatTarget(editor);
      const held = press?.format ? press.target : heldFormat;
      const next = live ?? held ?? (barFocused ? formatTarget : null);
      if (live || held) formatTarget = live ?? held;
      else if (!barFocused) formatTarget = null;
      const formatting = !!next;
      if (bar.hidden) {
        bar.hidden = false;
        barMode = "edit";
        bar.dataset.mode = "edit";
        bar.ariaLabel = "Outline editing";
        // Move, don't clone: a single pair owns history and its disabled state.
        if (!formatting) complete.before(undo, redo);
      }
      setEditingViewport();
      if (formatting) {
        if (barMode !== "format") {
          barMode = "format";
          bar.dataset.mode = "format";
          bar.ariaLabel = "Format selection";
          placeHistory();
        }
        paintFormatButtons(formatToggles, next.active);
        return;
      }
      if (barMode !== "edit") {
        barMode = "edit";
        bar.dataset.mode = "edit";
        bar.ariaLabel = "Outline editing";
        complete.before(undo, redo);
      }
      const sel = getSelection(),
        { field } = editor;
      const inside =
        field.contains(sel.anchorNode) && field.contains(sel.focusNode);
      outdent.disabled = !inside || !editor.nest(5, false);
      indent.disabled = !inside || !editor.nest(4, false);
      complete.disabled = !inside || !editor.toggle;
      palette.hidden =
        !editor.openCommands || !inside || !sel.isCollapsed || !positionLocal();
      const done = byId.get(editor.source).done;
      complete.title = complete.ariaLabel = done ? "Reopen" : "Complete";
      revealCaret(field, sel);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    for (const event of [
      "focusin",
      "focusout",
      "selectionchange",
      "visibilitychange",
      "compositionstart",
      "compositionend",
      "input",
    ])
      document.addEventListener(event, schedule);
    for (const event of ["resize", "focus", "blur", "pageshow", "storage"])
      window.addEventListener(event, schedule);
    visualViewport?.addEventListener("resize", schedule);
    visualViewport?.addEventListener("scroll", schedule);
    new ResizeObserver(schedule).observe(main);
    const state = new MutationObserver(schedule);
    state.observe(choices, { attributes: true, attributeFilter: ["hidden"] });
    state.observe($("#localState"), {
      attributes: true,
      attributeFilter: ["data-state"],
    });

    function run(item, editor) {
      if (!editor || item.disabled || bar.hidden) return;
      if (item === dismiss) editor.field.blur();
      else if (item === palette) editor.openCommands?.();
      else if (item === undo || item === redo) replay(item === undo ? 9 : 10);
      else if (item === complete) editor.toggle();
      else if (item === indent || item === outdent)
        editor.nest(item === indent ? 4 : 5, true);
      schedule();
    }
    function runFormat(item, target) {
      if (!target || item.disabled || bar.hidden) return;
      if (!localOutline() || composing || storage.stale || $("dialog[open]"))
        return;
      const { field, range } = target;
      if (document.activeElement !== field)
        field.focus({ preventScroll: true });
      place(field, range);
      const next = applyFormatButton(item, target);
      if (next) formatTarget = { ...target, range: next };
      schedule();
    }
    // Keep DOM focus through the gesture. WebKit can collapse a backward
    // selection during a tap. Never restore it to a remounted occurrence.
    bar.onpointerdown = (e) => {
      e.preventDefault();
      press = null;
      const item = e.target.closest("button");
      if (!e.isPrimary || e.button !== 0 || !item || item.disabled) return;
      const revision = storage.edits;
      if (item.closest(".formatActions")) {
        const live = selectionFormatTarget(current());
        if (!live) return;
        formatTarget = live;
        heldFormat = live;
        press = {
          item,
          format: true,
          target: live,
          x: e.clientX,
          y: e.clientY,
          id: e.pointerId,
          revision,
        };
        return;
      }
      const editor = current(),
        sel = getSelection();
      if (!editor) return schedule();
      const range =
        editor.field.contains(sel.anchorNode) &&
        editor.field.contains(sel.focusNode) &&
        rangeOf(editor.field);
      if (range || item === dismiss)
        press = {
          item,
          editor,
          range,
          x: e.clientX,
          y: e.clientY,
          id: e.pointerId,
          revision,
        };
    };
    bar.onpointercancel = () => {
      press = null;
      heldFormat = null;
    };
    bar.onpointermove = (e) => {
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10)
        press = null;
    };
    const releaseFormat = () => {
      if (!heldFormat) return;
      heldFormat = null;
      schedule();
    };
    window.addEventListener("pointerup", releaseFormat);
    window.addEventListener("pointercancel", releaseFormat);
    bar.onpointerup = (e) => {
      const tap = press;
      press = null;
      if (tap?.format) {
        heldFormat = null;
        if (
          tap.id !== e.pointerId ||
          tap.item !== e.target.closest("button") ||
          tap.revision !== storage.edits ||
          tap.item.disabled ||
          Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10
        )
          return schedule();
        runFormat(tap.item, tap.target);
        return;
      }
      if (
        !tap ||
        tap.id !== e.pointerId ||
        tap.editor !== current() ||
        tap.revision !== storage.edits ||
        tap.item !== e.target.closest("button") ||
        tap.item.disabled ||
        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10
      )
        return schedule();
      if (tap.range) place(tap.editor.field, tap.range);
      run(tap.item, tap.editor);
    };
    bar.addEventListener(
      "touchend",
      (e) => {
        if (e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    bar.addEventListener(
      "click",
      (e) => {
        e.stopPropagation();
        const item = e.target.closest("button");
        if (e.detail || !item) return;
        if (item.closest(".formatActions")) {
          // Keyboard Enter/Space or assistive activation on a format button.
          const saved = selectionFormatTarget() ?? formatTarget;
          if (saved) runFormat(item, saved);
        } else run(item, current()); // Assistive activation without a pointer.
      },
      true,
    );
  }
  // Dotflowy's selection-format toolbar: a floating capsule over a non-collapsed
  // selection inside one editable bullet or title. Every button drives the same
  // Blood `blood_ios_format` rule as the Mod+B/I/U/X/H/S/K keymap, so wrapping,
  // mirrors, protection and Undo stay identical. A pointer press keeps focus in
  // the field and the selection alive; a keyboard or assistive activation
  // returns focus to the field and selects the wrapped interior again.
  function installSelectionFormat() {
    // ADR 0069 / ADR 0036: the floating capsule is fine-pointer only. Coarse
    // pointers format from the editing bar's format mode, never both bars.
    if (!matchMedia("(pointer: fine)").matches) return;
    const bar = add(document.body, "div");
    bar.id = "formatBar";
    bar.hidden = true;
    bar.role = "toolbar";
    bar.ariaLabel = "Format selection";
    const toggles = buildFormatButtons(bar);
    let target = null,
      press = null,
      frame = 0,
      dragging = false;
    function hide() {
      if (!bar.hidden) bar.hidden = true;
      bar.style.visibility = "";
      target = null;
    }
    function placeBar() {
      if (!target || bar.hidden) return;
      const sel = getSelection();
      if (!sel || sel.rangeCount !== 1 || sel.isCollapsed) return hide();
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect.width && !rect.height) return hide();
      const view = visualViewport;
      // Clear the padding on a short row, but follow the selected line in a
      // wrapped bullet, which may be taller than the viewport.
      const row = target.field.closest(".line")?.getBoundingClientRect();
      const anchorTop =
        row && rect.top - row.top < rect.height
          ? Math.min(rect.top, row.top)
          : rect.top;
      const anchorBottom =
        row && row.bottom - rect.bottom < rect.height
          ? Math.max(rect.bottom, row.bottom)
          : rect.bottom;
      const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
      const left = (view?.offsetLeft ?? 0) + 8,
        top = Math.max((view?.offsetTop ?? 0) + 8, headerBottom + 8),
        right = (view?.offsetLeft ?? 0) + (view?.width ?? innerWidth) - 8,
        bottom = (view?.offsetTop ?? 0) + (view?.height ?? innerHeight) - 8;
      if (
        rect.bottom < top ||
        rect.top > bottom ||
        rect.right < left ||
        rect.left > right
      )
        return hide();
      const box = bar.getBoundingClientRect(),
        gap = 8;
      const center = Math.max(
        left + box.width / 2,
        Math.min(rect.left + rect.width / 2, right - box.width / 2),
      );
      const above = anchorTop - box.height - gap >= top;
      const y = above
        ? anchorTop - gap
        : Math.min(anchorBottom + gap, bottom - box.height);
      bar.style.left = `${Math.round(center)}px`;
      bar.style.top = `${Math.round(y)}px`;
      bar.style.transform = `translate(-50%, ${above ? "-100%" : "0"})`;
    }
    function show(next) {
      const opening = bar.hidden;
      if (opening) {
        bar.style.visibility = "hidden";
        bar.hidden = false;
      }
      paintFormatButtons(toggles, next.active);
      placeBar();
      if (opening) bar.style.visibility = "";
    }
    function update() {
      if (dragging) return hide();
      const next = selectionFormatTarget();
      if (!next) {
        // Keep the bar alive while keyboard or assistive focus sits on one of
        // its buttons, then act on the saved selection.
        if (bar.contains(document.activeElement) && target) return;
        return hide();
      }
      target = next;
      show(next);
    }
    function schedule() {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          update();
        });
    }
    function run(item, current) {
      press = null;
      if (!current || item.disabled) return;
      if (!localOutline() || composing || storage.stale || $("dialog[open]"))
        return;
      const next = applyFormatButton(item, current);
      if (next) target = { ...current, range: next };
      schedule();
    }
    bar.onpointerdown = (e) => {
      // Keep focus and the text selection across the press, like Dotflowy's
      // ToolbarButton. Touch runs from the pointerup below; touch WebKit can
      // omit click after a canceled pointerdown.
      e.preventDefault();
      press = null;
      if (!e.isPrimary || e.button !== 0 || !target) return;
      const item = e.target.closest("button");
      if (!item || item.disabled) return;
      press = {
        item,
        target,
        x: e.clientX,
        y: e.clientY,
        id: e.pointerId,
        revision: storage.edits,
      };
    };
    bar.onpointercancel = () => {
      press = null;
    };
    bar.onpointermove = (e) => {
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10)
        press = null;
    };
    bar.onpointerup = (e) => {
      const tap = press;
      press = null;
      if (
        !tap ||
        e.pointerId !== tap.id ||
        e.target.closest("button") !== tap.item ||
        tap.revision !== storage.edits ||
        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10
      )
        return schedule();
      run(tap.item, tap.target);
    };
    bar.addEventListener(
      "touchend",
      (e) => {
        if (e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    bar.addEventListener(
      "click",
      (e) => {
        e.stopPropagation();
        const item = e.target.closest("button");
        // Keyboard Enter/Space and assistive activation have no pointer detail.
        if (!e.detail && item && target) run(item, target);
      },
      true,
    );
    document.addEventListener("selectionchange", schedule);
    document.addEventListener(
      "pointerdown",
      (e) => {
        // Hide while a mouse drag is still selecting; drop the flag on release.
        if (
          e.pointerType === "mouse" &&
          e.isPrimary &&
          !bar.contains(e.target)
        ) {
          dragging = true;
          hide();
        }
      },
      true,
    );
    document.addEventListener(
      "pointerup",
      () => {
        if (dragging) {
          dragging = false;
          schedule();
        }
      },
      true,
    );
    document.addEventListener(
      "pointercancel",
      () => {
        if (dragging) {
          dragging = false;
          schedule();
        }
      },
      true,
    );
    for (const type of ["focusin", "focusout"])
      document.addEventListener(type, schedule);
    window.addEventListener("resize", schedule);
    visualViewport?.addEventListener("resize", schedule);
    visualViewport?.addEventListener("scroll", schedule);
    main.addEventListener("scroll", schedule, { passive: true });
  }
  // Wait for the host's initial row window. Zoom without focusing the
  // writing line, so opening an empty date never summons the keyboard.
  function startToday() {
    if (
      daily &&
      calendarView &&
      !calendarView.hasDraft &&
      !pageRoot() &&
      localOutline()
    )
      zoom(null, activeRow(), null, today());
  }
  return { rows: visible, line, busy: () => composing, startToday };
}
