import { isBoolean, isString } from "./predicates.js";
// Only the copy created from the last lab reply can send edits. A restored
// file (even a backup of that same copy) gets a different ID and no link.
const linkKey = "dotflowy:pilot:lab:current";
const arrivalKey = "dotflowy:pilot:lab:arrival";
const selectionKey = "dotflowy:pilot:lab:selection";
const recoveryPrefix = "dotflowy:pilot:lab:recovery:";
const recoveryKey = (id) => recoveryPrefix + id;
const reopen = "Compare with shared";
const changed =
  "The shared copy changed. Find the latest test outline in Recovery Center → Saved copies.";
const missingSource = "Can’t find that bullet in the shared copy.";
const invalid = "The sync lab returned an unexpected reply.";
const partial = "Some or all of the original edits may already have synced.";
const hidden = () => document.documentElement.classList.contains("scribble");
const dismissHint =
  "Dismiss hides the reminder. Both copies stay in Recovery Center.";

// Format dates only in location labels, never in the text being compared or copied.
const calendar = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

// The text-only protocol sends final values, not every journal step. Undo
// across several bullets can leave steps behind even when the text matches.
function textChanges(steps) {
  const edits = new Map();
  for (const step of steps)
    if (step.kind === "text") {
      const before = edits.get(step.id)?.before ?? step.before;
      edits.set(step.id, { before, text: step.text });
    }
  return [...edits]
    .filter(([, edit]) => edit.before !== edit.text)
    .map(([id, edit]) => ({ id, ...edit }));
}

const sources = (rows) => rows.filter((n) => n.mirrorOf === null);
// Removal is never a local journal entry. A retry compares the intact copy
// with the *pre-removal* rows, not with the deliberate gap in the request.
function sameBook(rows, expected) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (
    rows.length === expected.length &&
    byId.size === rows.length &&
    expected.every((row) => {
      const other = byId.get(row.id);
      return (
        other &&
        Object.keys(row).length === Object.keys(other).length &&
        Object.keys(row).every((key) => row[key] === other[key])
      );
    })
  );
}
function siblings(rows, parentId) {
  const children = rows.filter((row) => row.parentId === parentId);
  const next = new Map(children.map((row) => [row.prevSiblingId, row]));
  const list = [];
  for (let row = next.get(null); row; row = next.get(row.id)) {
    if (!next.delete(row.prevSiblingId)) return;
    list.push(row);
  }
  if (list.length === children.length) return list;
}
const structural = (command) =>
  command.kind === "move" ||
  command.kind === "outdent" ||
  command.kind === "insert" ||
  command.kind === "mirror" ||
  command.kind === "split";
const moveCount = (count) => `${count} move${count === 1 ? "" : "s"}`;
const splitCount = (count) => `${count} split${count === 1 ? "" : "s"}`;
const firstChildCount = (count) =>
  count === 1 ? "1 first child added" : `${count} first children added`;
const mirrorCount = (count) => `${count} mirror${count === 1 ? "" : "s"}`;
const textChanged = 1,
  locationChanged = 2,
  completionChanged = 4;
// A swap relinks the anchor and possibly a follower too. Only its actual
// source carries position history; Move down's selected row is the anchor.
function sentFields(nodes, commands, journal) {
  // After freezing, only Undo can remove a swap. Don't credit an earlier
  // swap still in both copies if its source became a later swap's anchor.
  const kept =
    journal?.steps.filter((step) => step.beforeId !== undefined) ?? [];
  const moves =
    commands?.filter((c) => c.kind === "move" && c.before !== undefined) ?? [];
  const moved = new Set(
    moves
      .filter((c, i) => kept[i]?.id !== c.id || kept[i].beforeId !== c.before)
      .map((c) => c.id),
  );
  return sources(nodes).map(
    ({ id, text, parentId, completed, prevSiblingId }) => ({
      id,
      text,
      parentId,
      completed,
      ...(moved.has(id) && { prevSiblingId }),
    }),
  );
}
function laterFields(previous, sentRows) {
  if (
    !Array.isArray(sentRows) ||
    !sentRows.every(
      (n) =>
        isString(n?.id) &&
        isString(n.text) &&
        (n.parentId === null || isString(n.parentId)),
    )
  )
    return;
  const sent = new Map(sentRows.map((n) => [n.id, n]));
  const rows = sources(previous);
  if (
    rows.length !== sent.size ||
    sent.size !== sentRows.length ||
    rows.some((n) => !sent.has(n.id))
  )
    return;
  return rows
    .map((row) => {
      const original = sent.get(row.id);
      const relocated =
        row.parentId !== original.parentId ||
        ("prevSiblingId" in original &&
          row.prevSiblingId !== original.prevSiblingId);
      return (
        (row.text !== original.text ? textChanged : 0) |
        (relocated ? locationChanged : 0) |
        (isBoolean(original.completed) && row.completed !== original.completed
          ? completionChanged
          : 0)
      );
    })
    .join("");
}

// After dismissal retain only field flags, bound to the exact previous copy.
// Its sealed journal supplies the random base; neither that base nor individual
// note fingerprints belong in the marker. Edits or a different owner invalidate it.
const markerFormat = /^[0-7]+\.[a-f0-9]{64}$/;
async function reviewMarker(copy, journal, previous, fields) {
  if (!fields || !journal?.base || journal.invalid) return;
  const rows = sources(previous).map(
    ({ id, text, parentId, completed, prevSiblingId }) => [
      id,
      text,
      parentId,
      completed,
      prevSiblingId,
    ],
  );
  const bytes = new TextEncoder().encode(
    JSON.stringify([copy, journal.base, rows, fields]),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    fields +
    "." +
    Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("")
  );
}

// Key reminders by the copy left behind, independently of any incoming copy.
// Retries replace the same reminder, never another handoff's saved pointer.
function reminders() {
  const items = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(recoveryPrefix)) continue;
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (isString(saved?.previous) && saved.previous)
        items.push({ ...saved, key });
    } catch {
      /* A damaged reminder cannot hide unrelated copies. */
    }
  }
  return items.sort((a, b) => (b.at || 0) - (a.at || 0));
}

function linkedCopy() {
  const raw = localStorage.getItem(linkKey);
  if (!raw) return null;
  try {
    const link = JSON.parse(raw);
    if (
      isString(link?.copy) &&
      link.copy &&
      isString(link.base) &&
      link.base &&
      (link.frozen === undefined || Array.isArray(link.frozen))
    )
      return link;
  } catch {
    /* A damaged link cannot authorize a send. */
  }
  return null;
}

async function post(body, cancel) {
  let response;
  try {
    const timeout = AbortSignal.timeout(30000);
    response = await fetch("/lab", {
      method: "POST",
      mode: "same-origin",
      redirect: "error",
      signal: cancel ? AbortSignal.any([cancel, timeout]) : timeout,
      headers: { "Content-Type": "application/json", "X-Blood-Lab": "1" },
      body: JSON.stringify({ client: "web", ...body }),
    });
  } catch {
    throw Error("No reply from the sync lab.");
  }
  const result = await response.json().catch(() => null);
  if (body.action === "check") {
    if (
      response.ok &&
      ["unchanged", "changed", "expired"].includes(result?.state)
    )
      return result;
    throw Error(invalid);
  }
  if (result?.state === "error" && isString(result.message) && result.message) {
    if (body.action !== "open" && result.code === "reopen") return result;
    throw Error(result.message);
  }
  if (!response.ok) throw Error(`Sync lab error (HTTP ${response.status}).`);
  if (
    result?.state === "ready" &&
    isString(result.base) &&
    result.base &&
    Array.isArray(result.nodes)
  )
    return result;
  if (body.commands && result?.state === "conflict")
    return {
      state: "error",
      message:
        "Sync stopped. Review your saved copy before opening the shared copy again.",
    };
  if (
    body.action !== "open" &&
    result?.state === "conflict" &&
    isString(result.review) &&
    result.review &&
    isString(result.note) &&
    result.note &&
    isString(result.mine) &&
    (isString(result.server) || result.server === null) &&
    isBoolean(result.canKeep)
  )
    return result;
  throw Error(invalid);
}

export function installLab({ w, book, storage, add, button, more, busy }) {
  const url = new URL(location.href),
    params = url.searchParams,
    copy = params.get("copy");
  if (
    url.origin !== "http://127.0.0.1:4767" ||
    url.pathname !== "/" ||
    !["pilot", "local", "lab"].every((key) => params.has(key)) ||
    params.size !== (copy ? 4 : 3) ||
    storage.readonly ||
    !w.blood_ios_from_json ||
    !storage.outlineFile
  )
    return;
  if (copy && (!storage.textOnly || !storage.key.endsWith(":copy:" + copy)))
    return;

  const decoder = new TextDecoder("utf-16le", { ignoreBOM: true });
  function conceal(text) {
    if (!text.includes("||")) return text;
    // Even ||a|| grows from five to nine units. Fail closed on a short buffer.
    const n = text.length,
      ptr = w.blood_alloc(6 * n, 16);
    if (!ptr) return "[spoiler]";
    try {
      const source = new Uint16Array(w.memory.buffer, ptr, n);
      for (let i = 0; i < n; i++) source[i] = text.charCodeAt(i);
      const size = w.blood_ios_review_text(ptr, n, ptr + 2 * n, 2 * n);
      return size > 0 && size <= 2 * n
        ? decoder.decode(new Uint16Array(w.memory.buffer, ptr + 2 * n, size))
        : "[spoiler]";
    } finally {
      w.blood_free(ptr, 6 * n);
    }
  }
  function locationTitle(row) {
    const first = conceal(row?.text || "")
      .split("\n")[0]
      .trim();
    return (
      first.replace(/\[\[(\d{4}-\d{2}-\d{2})\]\]/gu, (token, iso) => {
        const day = new Date(iso + "T00:00:00Z");
        return Number.isFinite(day.getTime()) &&
          day.toISOString().startsWith(iso)
          ? calendar.format(day)
          : token;
      }) || "Untitled"
    );
  }
  const { ordered } = storage;
  function activeBase() {
    try {
      const current = linkedCopy();
      if (
        copy &&
        ordered &&
        current?.copy === copy &&
        current.base === ordered.journal.base &&
        !current.attempt &&
        !current.frozen &&
        !current.reopen &&
        !current.note &&
        !current.commands &&
        !ordered.journal.invalid &&
        !storage.stale &&
        storage.book === book &&
        location.href === url.href &&
        !url.hash
      )
        return current.base;
    } catch {
      /* An unreadable link is never a reason to contact the lab. */
    }
  }
  const canChangeStructure = () =>
    !!activeBase() && ordered.journal.steps.length < 128;
  // Defined for every ordered lab copy so a direct call is false, not a
  // TypeError, before a copy is linked. Return is journaled only for an
  // ordinary writable source: a sibling cut or an empty first child.
  if (ordered)
    storage.canSplit = (id, firstChild) =>
      ordered.canSplit(id, firstChild) && canChangeStructure();
  if (copy && ordered) {
    ordered.submittedMirror = (id) => {
      try {
        const current = linkedCopy();
        return (
          current?.copy === copy &&
          current.base === ordered.journal.base &&
          current.frozen &&
          current.commands?.some(
            (step) => step.kind === "mirror" && step.id === id,
          )
        );
      } catch {
        return false;
      }
    };
    storage.canMove = () => !ordered.pending && canChangeStructure();
    storage.canPosition = () => ordered.canPosition && canChangeStructure();
    storage.canInsert = () => ordered.canInsert && canChangeStructure();
    // Unlike a Quick add draft, a mirror can't be recovered as separate text.
    storage.canMirror = () =>
      peerState !== "expired" && peerState !== "changed" && storage.canInsert();
    storage.canRemoveMirror = () =>
      !hidden() &&
      !busy() &&
      !ordered.journal.steps.length &&
      storage.canMirror();
    storage.reviewRemoval = (removal) => show("remove", removal);
    storage.canComplete = (id) =>
      ordered.canComplete(id) && canChangeStructure();
  }
  const css = add(document.head, "link");
  css.rel = "stylesheet";
  css.href = new URL("./lab.css", import.meta.url).href;
  const label = copy ? "Sync test outline" : "Open shared test outline";
  const action = button(more, label, () =>
    show(peerState === "expired" ? "peer" : undefined),
  );
  action.ariaHasPopup = "dialog";
  more.prepend(action);
  const notice = add(document.querySelector("main>header"), "section");
  notice.id = "labNotice";
  notice.hidden = true;
  const message = add(notice, "span");
  message.role = "status";
  const finish = button(notice, "Finish sync", show);
  finish.ariaHasPopup = "dialog";
  // Both labels change when a sync becomes terminal. Use their visible text.
  action.removeAttribute("aria-label");
  finish.removeAttribute("aria-label");
  function openCopy(id, replace = false) {
    const next = new URL(url);
    next.hash = "";
    next.searchParams.set("copy", id);
    if (replace) location.replace(next.href);
    else location.assign(next.href);
  }
  async function sharedFile(result) {
    const file = new File(
      [JSON.stringify(result.nodes)],
      "Shared test outline",
      { type: "application/json" },
    );
    const incoming = await storage.outlineFile(file, true);
    if (!incoming.textOnly || !incoming.rows) throw Error(invalid);
    return incoming;
  }
  let arrived,
    recovery = [];
  const review = button(notice, "Compare copies", () => show("copies"));
  review.ariaHasPopup = "dialog";
  try {
    const receipt = JSON.parse(sessionStorage.getItem(arrivalKey));
    if (copy && receipt?.copy === copy) {
      arrived = receipt.removed
        ? "Mirror removed. You’re in the shared copy."
        : "Sync complete. You’re in the shared copy.";
      sessionStorage.removeItem(arrivalKey);
    }
  } catch {
    /* The link and saved copy are independent of the one-time notice. */
  }
  function dismissItem(item) {
    if (item) {
      const marker =
        isString(item.marker) && markerFormat.test(item.marker)
          ? item.marker
          : null;
      localStorage.setItem(item.key, JSON.stringify(marker));
    }
    arrived = false;
    refresh();
  }
  const dismiss = button(notice, "Dismiss", () => dismissItem(recovery[0]));
  // Once the reader has interacted with a copy, keep updates in the header.
  const heading = ordered && document.querySelector("main>header>strong");
  let peerState, timer, checking;
  const copyLabel = heading && add(heading, "span"),
    peer = heading && add(heading, "span");
  if (heading) {
    heading.replaceChildren(copyLabel, peer);
    peer.id = "labPeer";
    peer.role = "status";
    peer.ariaAtomic = "true";
  }
  function displayPeer(state) {
    if (!peer || peerState === state) return;
    peerState = state;
    if (!!storage.labDraftNotice !== (state === "expired")) {
      storage.labDraftNotice =
        state === "expired"
          ? "Done saves only in this copy. It won’t sync."
          : "";
      storage.refreshLabDraft?.();
    }
    copyLabel.hidden = !!state;
    if (!state || state === "offline") {
      peer.textContent = state ? "Can’t check for updates. Retrying…" : "";
      return;
    }
    // Preserve keyboard focus if the link expires after a change arrives.
    if (!peer.firstElementChild) {
      peer.replaceChildren();
      const compare = button(peer, "", () => show("peer"));
      compare.removeAttribute("aria-label");
      compare.ariaHasPopup = "dialog";
    }
    peer.firstElementChild.textContent =
      state === "expired" ? "Link expired · Compare" : "Review shared changes";
  }
  function stopWatching() {
    clearTimeout(timer);
    checking?.abort();
  }
  function watch() {
    stopWatching();
    if (!activeBase()) return displayPeer();
    if (
      peerState === "expired" ||
      document.visibilityState !== "visible" ||
      document.querySelector("#lab[open]")
    )
      return;
    if (!navigator.onLine) {
      if (peerState !== "changed") displayPeer("offline");
      return;
    }
    timer = setTimeout(poll, 0);
  }
  // One tab can't inspect another's Quick add drafts or Undo history. Count
  // live views of this copy (including hidden ones), not just polling tabs.
  const viewKey = linkKey + ":view:" + copy;
  let viewing = false,
    touched =
      performance.getEntriesByType("navigation")[0]?.type === "back_forward";
  function markView() {
    if (!navigator.locks) return;
    const done = new Promise((resolve) =>
      window.addEventListener(
        "pagehide",
        () => {
          viewing = false;
          resolve();
        },
        { once: true },
      ),
    );
    navigator.locks
      .request(viewKey, { mode: "shared" }, () => {
        viewing = true;
        return done;
      })
      .catch(() => {
        viewing = false;
      });
  }
  async function alone() {
    const { held } = await navigator.locks.query();
    return viewing && held.filter((lock) => lock.name === viewKey).length === 1;
  }
  async function refreshIdle(base, signal) {
    const main = document.querySelector("main"),
      here = `dotflowy:pilot:${storage.key}:`;
    function idle() {
      // Blurring a field or undoing to an empty journal is NOT a reset.
      return (
        !signal.aborted &&
        !touched &&
        !peerState &&
        !busy() &&
        !hidden() &&
        notice.hidden &&
        document.readyState === "complete" &&
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        navigator.onLine &&
        document.activeElement === document.body &&
        getSelection()?.isCollapsed &&
        !document.querySelector("dialog[open]") &&
        !main.scrollTop &&
        !main.scrollLeft &&
        !scrollX &&
        !scrollY &&
        document.querySelector('#tree[data-root="0"]:not([hidden])') &&
        storage.edits === 0 &&
        ordered.journal.steps.length === 0 &&
        w.blood_ios_history(book) === 0 &&
        activeBase() === base &&
        localStorage.getItem(linkKey) === JSON.stringify({ copy, base }) &&
        [...main.querySelectorAll("#tree textarea")].every(
          (field) =>
            field.selectionStart === field.selectionEnd &&
            field.value ===
              field.parentNode.dataset.value?.replace(/\r\n?/g, "\n"),
        ) &&
        !Object.keys(sessionStorage).some(
          (key) => key === here + "draft" || key.startsWith(here + "labDraft:"),
        )
      );
    }
    if (!idle() || !(await alone()) || !(await storage.canRefreshLab())) return;
    await storage.checkRevision(0);
    if (!idle()) return;
    const result = await post({ action: "open" }, signal);
    if (!idle() || result.base === base) return;
    const incoming = await sharedFile(result);
    // A delayed open can itself be outdated, or the adapter could have
    // restarted. Never silently adopt an expired or superseded ticket.
    if (
      !idle() ||
      (await post({ action: "check", base }, signal)).state !== "changed" ||
      (await post({ action: "check", base: result.base }, signal)).state !==
        "unchanged"
    )
      return;
    return navigator.locks.request(
      linkKey,
      { ifAvailable: true },
      async (lock) => {
        if (!lock || !(await alone()) || !idle()) return;
        // Like an explicit switch, store a new sealed copy, never overwrite
        // this one. Recheck both the persisted head and live UI after saving.
        const id = await incoming.restore(result.base, { automatic: true });
        if (!idle() || !(await alone())) return;
        await storage.checkRevision(0);
        if (!idle()) return;
        localStorage.setItem(recoveryKey(id), "null");
        localStorage.setItem(
          linkKey,
          JSON.stringify({ copy: id, base: result.base }),
        );
        // The old document can still receive input until the next one loads.
        // If editing starts in that gap, stop navigation and surface Local only.
        document.addEventListener(
          "focusin",
          () => {
            window.stop();
            refresh();
          },
          { capture: true, once: true },
        );
        openCopy(id, true);
        return true;
      },
    );
  }
  async function poll() {
    const base = activeBase();
    if (!base) return displayPeer();
    if (
      document.visibilityState !== "visible" ||
      !navigator.onLine ||
      document.querySelector("#lab[open]")
    )
      return;
    const request = (checking = new AbortController());
    let state;
    try {
      // No journal, rows or draft data are sent. A second visible tab
      // skips this turn instead of queuing a check behind another slow one.
      state = await navigator.locks.request(
        linkKey + ":check",
        { ifAvailable: true },
        async (lock) => {
          if (lock && !request.signal.aborted && activeBase() === base)
            return (await post({ action: "check", base }, request.signal))
              .state;
        },
      );
    } catch {
      if (peerState !== "changed") state = "offline";
    }
    if (state === "changed" && !peerState) {
      try {
        if (await refreshIdle(base, request.signal)) return;
      } catch {
        /* Uncertain freshness or storage: offer explicit comparison. */
      }
    }
    if (request.signal.aborted || document.visibilityState !== "visible")
      return;
    checking = null;
    if (activeBase() !== base) return displayPeer();
    if (state) {
      const previous = peerState;
      displayPeer(state === "unchanged" ? undefined : state);
      if (
        previous !== peerState &&
        (state === "expired" || state === "changed" || previous === "changed")
      )
        refresh();
    }
    if (state === "expired") return;
    // Only schedule after the reply, including a failed or timed-out read.
    timer = setTimeout(poll, 5000);
  }
  if (copy && ordered) {
    markView();
    for (const event of [
      "pointerdown",
      "keydown",
      "click",
      "focusin",
      "beforeinput",
      "input",
      "compositionstart",
      "scroll",
      "hashchange",
      "popstate",
      "beforeunload",
      "pagehide",
    ])
      window.addEventListener(
        event,
        () => {
          touched = true;
        },
        { capture: true, once: true },
      );
    document.addEventListener("visibilitychange", watch);
    window.addEventListener("pagehide", stopWatching);
    for (const event of ["online", "offline", "hashchange"])
      window.addEventListener(event, watch);
  }
  if (copy)
    document.querySelector("#localState").addEventListener("localsaved", () => {
      arrived = false;
      refresh();
    });
  function refresh() {
    if (!copy) return;
    storage.refreshCompletion?.();
    let current,
      previous,
      retired = false;
    recovery = [];
    try {
      current = linkedCopy();
      if (current?.copy === copy)
        recovery = reminders().filter((item) => item.previous !== copy);
      else {
        previous = reminders().find((item) => item.previous === copy);
        retired =
          !!previous ||
          localStorage.getItem(recoveryKey(copy)) !== null ||
          localStorage.getItem(recoveryKey("from:" + copy)) !== null;
      }
    } catch {
      /* No accessible link, no send. */
    }
    action.hidden = current?.copy !== copy;
    if (!activeBase()) displayPeer();
    const expired = peerState === "expired";
    const blocked = !action.hidden && current.reopen;
    const moving =
      !action.hidden &&
      (current.commands || current.hadMove || ordered?.pending);
    const steps = !action.hidden && ordered ? ordered.journal.steps : [];
    const typing = textChanges(steps).length;
    const positions = steps.filter(
      (step) => step.beforeId !== undefined,
    ).length;
    const additions = steps.filter((step) => step.kind === "insert").length;
    const splits = steps.filter(
      (step) => step.kind === "split" && !step.firstChild,
    ).length;
    const firstChildren = steps.filter(
      (step) => step.kind === "split" && step.firstChild,
    ).length;
    const mirrors = steps.filter((step) => step.kind === "mirror").length;
    const completed = steps.some((step) => step.kind === "complete");
    const pending =
      !action.hidden &&
      (blocked || current.frozen || current.note || moving || typing);
    const incoming = pending && peerState === "changed";
    if (copyLabel)
      copyLabel.textContent = action.hidden ? "Local only" : "Test outline";
    action.textContent =
      blocked || expired ? reopen : incoming ? "Review before sending" : label;
    notice.hidden = !(
      retired ||
      pending ||
      recovery.length ||
      (!action.hidden && arrived)
    );
    if (notice.hidden) return;
    finish.hidden = !pending || expired || incoming;
    finish.textContent = blocked
      ? reopen
      : current?.frozen
        ? "Review retry"
        : "Review sync";
    review.hidden = !((retired && current) || recovery.length);
    notice.classList.toggle(
      "recovery",
      !review.hidden && (!!pending || recovery.length === 1),
    );
    dismiss.hidden = retired || !!pending || recovery.length > 1;
    if (previous?.removedMirror)
      message.textContent =
        "Local only. Your newer text and the old mirror stayed here.";
    else if (retired)
      message.textContent = current
        ? "Local only. Open the shared copy to edit and sync."
        : "Local only. Edits here won’t sync.";
    else if (expired && pending)
      message.textContent = "Your edits stay in this copy. They won’t sync.";
    else if (incoming)
      message.textContent =
        "Comparing won’t send your edits. To sync, use More → Review before sending.";
    else if (blocked)
      message.textContent = current.removal
        ? "Mirror removal stopped. Check the shared copy."
        : "Sync stopped. Some edits may have synced.";
    else if (current?.commands?.[0]?.kind === "removeMirror")
      message.textContent = "Removal unconfirmed. Retry won’t send newer text.";
    else if (current?.frozen)
      message.textContent = current.note
        ? "A bullet needs review. Newer edits won’t be sent."
        : "Sync unconfirmed. Newer edits won’t be retried.";
    else if (current?.note) message.textContent = "A bullet needs review.";
    else if (
      positions ||
      splits ||
      firstChildren ||
      completed ||
      additions ||
      mirrors
    ) {
      const edits = [
        positions && moveCount(positions),
        splits && splitCount(splits),
        firstChildren && firstChildCount(firstChildren),
        completed && "Completion",
        additions &&
          (additions === 1 ? "Quick add" : `${additions} Quick adds`),
        mirrors && mirrorCount(mirrors),
      ].filter(Boolean);
      message.textContent =
        edits.join(" · ") +
        (typing ? " pending with text edits." : " pending.");
    } else if (ordered?.pending?.kind === "outdent")
      message.textContent = typing
        ? "Outdent pending with text edits."
        : "Outdent pending. Sync before another move.";
    else if (moving)
      message.textContent = typing
        ? "Move pending with text edits."
        : "Move pending. Sync before another move.";
    else if (typing) message.textContent = "Text pending. Not yet synced.";
    else if (recovery.length > 1)
      message.textContent = `${recovery.length} previous copies may have unsent edits.`;
    else if (recovery.length)
      message.textContent = recovery[0].reopened
        ? "Your previous copy may have unsent edits."
        : "Newer edits stayed in your previous copy.";
    else message.textContent = arrived;
    if (arrived && recovery.length && !pending) message.prepend(arrived + " ");
    dismiss.removeAttribute("aria-describedby");
    if (!dismiss.hidden && recovery.length) {
      const hint = add(message, "small", dismissHint);
      hint.id = "labDismissHint";
      dismiss.setAttribute("aria-describedby", hint.id);
    }
  }
  refresh();
  watch();
  // Carry only a one-use selection between pages. Never put draft text in
  // the URL, the handoff, or Quick add's kept-draft slot to switch copies.
  try {
    const raw = sessionStorage.getItem(selectionKey);
    sessionStorage.removeItem(selectionKey);
    const request = JSON.parse(raw);
    if (copy && request?.linked === copy && !hidden()) show("copies", request);
  } catch {
    /* The previous copy and Compare copies remain available. */
  }
  window.addEventListener("storage", (event) => {
    if (hidden())
      document.querySelector("#lab[open],#capture.recoverChild[open]")?.close();
    if (
      !event.key ||
      event.key === linkKey ||
      event.key.startsWith(recoveryPrefix)
    ) {
      document.querySelector("#lab.copies[open]")?.close();
      refresh();
      if (!event.key || event.key === linkKey) watch();
    }
  });
  window.addEventListener("pageshow", (event) => {
    // Back may restore the old document with its progress sheet still open.
    if (event.persisted && copy && ordered) markView();
    if (event.persisted) document.querySelector("#lab[open]")?.close();
    refresh();
    if (event.persisted) watch();
  });

  function show(mode, handoff) {
    stopWatching();
    const comparing = mode === "peer";
    const dialog = add(document.body, "dialog");
    dialog.id = "lab";
    dialog.className = "sheet mode";
    dialog.setAttribute("aria-labelledby", "labTitle");
    const panel = add(dialog, "section");
    panel.tabIndex = 0;
    const title = add(panel, "h2", comparing ? reopen : label);
    title.id = "labTitle";
    const details = add(panel, "section");
    const status = add(panel, "output");
    status.role = "status";
    const footer = add(dialog, "footer");
    let link,
      snapshot,
      nodes,
      local,
      commands,
      pending = false,
      back,
      lastCopied;
    let sent = false,
      retired = "",
      newer = false,
      bullet = 0;
    const undo =
      "Both copies stay saved. Switching clears Undo history for this session.";

    function reset() {
      bullet = 0;
      details.replaceChildren();
      footer.replaceChildren();
      status.textContent = "";
      status.role = "status";
      panel.scrollTop = 0;
      panel.focus({ preventScroll: true });
    }
    function close() {
      dialog.close();
    }
    function fail(error, revealing = handoff?.kind === "show") {
      reset();
      title.textContent =
        dialog.classList.contains("copies") || link?.reopen
          ? "Check your saved copies"
          : comparing
            ? "Couldn’t compare copies"
            : copy
              ? "Couldn’t finish syncing"
              : "Couldn’t open the test outline";
      if (hidden()) title.textContent = "Scribble is on";
      status.role = "alert";
      status.textContent =
        error instanceof DOMException
          ? "Check local storage and available space."
          : error.message;
      if (revealing && !hidden() && link) {
        back = null;
        title.textContent =
          copy === link.copy
            ? "You’re viewing the shared copy"
            : "You’re viewing the previous copy";
        if (
          error.message === changed ||
          error.message.startsWith("The saved outline changed.")
        )
          status.textContent =
            "A saved copy changed before we could show the bullet.";
        button(footer, "Stay here", close);
        button(footer, "Compare again", () => {
          // Re-read both revisions without replaying the one-use selection.
          dialog.addEventListener("close", () => show("copies"), {
            once: true,
          });
          close();
        }).className = "primary";
        return;
      }
      if (sent && !retired) {
        title.textContent = "Couldn’t confirm sync";
        if (commands?.[0]?.kind === "removeMirror") {
          add(
            details,
            "p",
            "The mirror may already be gone from the shared copy. It’s still in this copy.",
          ).className = "warning";
          button(footer, "Close", close);
          refresh();
          try {
            check();
          } catch {
            return;
          }
          if (link?.frozen && !link.reopen && !finish.hidden) {
            add(
              details,
              "p",
              "Review the same removal before retrying. Newer text won’t be sent.",
            );
            button(footer, "Review retry", () => {
              dialog.addEventListener("close", () => show(), { once: true });
              close();
            }).className = "primary";
          }
          return;
        }
        add(details, "p", partial).className = "warning";
        add(
          details,
          "p",
          "This copy is still open. Close this message and choose Review retry. It sends the same edits, not anything you change next.",
        );
      }
      if (retired && !link)
        add(
          details,
          "p",
          "This copy can no longer sync. Go back to the original and open the shared test outline again.",
        );
      button(footer, "Close", close);
      refresh();
    }
    function check() {
      if (
        !dialog.open ||
        location.search !== url.search ||
        storage.book !== book
      )
        throw Error("The open outline changed.");
      if (hidden()) throw Error("Turn off Scribble to review or copy text.");
      if (busy()) throw Error("Finish editing or selecting nodes first.");
      if (storage.stale)
        throw Error(
          "Another tab changed this outline. Back up this tab before reloading.",
        );
      const now = linkedCopy();
      if (
        (comparing && !activeBase()) ||
        JSON.stringify(now) !== JSON.stringify(link) ||
        (copy && !retired && mode !== "copies" && copy !== now?.copy)
      )
        throw Error(changed);
    }

    function remember(progress) {
      const next = {
        copy,
        base: link.base,
        attempt: crypto.randomUUID(),
        ...progress,
      };
      localStorage.setItem(linkKey, JSON.stringify(next));
      link = next;
      storage.refreshCompletion?.();
    }

    function comparisonCard(parent, name, current, badge, place) {
      const group = add(parent, "section");
      const heading = add(group, "header");
      const title = add(heading, "h3", name);
      if (current) {
        group.ariaCurrent = "true";
        add(title, "span", "Viewing");
      }
      if (badge) add(title, "small", badge).className = "editBadge";
      const context = place && add(group, "section");
      if (place) add(context, "small", place).className = "place";
      return { group, heading, context, card: add(group, "div") };
    }
    const separate = "Paste this text into another note to keep both versions.";
    function textCard(
      parent,
      name,
      text,
      {
        place,
        state,
        action,
        current,
        badge,
        paste = separate,
        locationOnly,
        number = ++bullet,
        primary,
      } = {},
    ) {
      const { group, heading, context, card } = comparisonCard(
        parent,
        name,
        current,
        badge,
        place,
      );
      if (state) {
        // The region name already announces the state. Keep it out of both
        // clipboard paths, including manual selection when access is denied.
        const line = add(card, "span");
        line.className = "completion";
        line.ariaHidden = "true";
        add(line, "span", state === "Completed" ? "☑︎" : "☐︎");
        line.append(state);
      }
      const value = state ? add(card, "span") : card;
      // Number both sides alike, including when titles repeat. Derive every
      // accessible name from concealed text, never a raw note or hidden ID.
      const suffix =
        ` · Bullet ${number}: ${locationTitle({ text }).slice(0, 48)}` +
        (state ? " · " + state : "");
      value.role = "region";
      value.ariaLabel = name + suffix;
      if (text == null) return add(value, "em", "Not in this version");
      if (!text) return add(value, "em", "Empty bullet");
      const masked = conceal(text);
      value.textContent = masked;
      value.dir = "auto";
      if (!text.trim()) add(heading, "small", "Whitespace only");
      if (locationOnly) return;
      const feedback = add(context || group, "output");
      let label = masked === text ? action || "Copy text" : "Copy visible text";
      const copyText = button(
        heading,
        label,
        async () => {
          if (hidden() || !dialog.open || !value.isConnected) return;
          if (lastCopied) {
            lastCopied.button.textContent = lastCopied.label;
            lastCopied.feedback.textContent = "";
          }
          status.textContent = "";
          const request = (lastCopied = { button: copyText, label, feedback });
          const redacted = value.textContent !== text;
          try {
            await navigator.clipboard.writeText(value.textContent);
            if (
              lastCopied !== request ||
              !value.isConnected ||
              !dialog.open ||
              hidden()
            )
              return;
            copyText.textContent = "Copied";
            feedback.textContent = redacted
              ? "Hidden words weren’t copied. Choose Show spoilers to copy the full text."
              : paste;
          } catch {
            if (
              lastCopied === request &&
              value.isConnected &&
              dialog.open &&
              !hidden()
            ) {
              window.getSelection().selectAllChildren(value);
              feedback.textContent =
                "Couldn’t copy automatically. Copy the selected text manually. " +
                (redacted
                  ? "The selection excludes hidden words. Choose Show spoilers to include them."
                  : paste);
            }
          }
        },
        (label === action ? label : label + " from " + name.toLowerCase()) +
          suffix,
      );
      if (primary) copyText.className = "copyLocal";
      if (masked !== text) {
        const toggle = button(
          context || group,
          "Show spoilers",
          () => {
            if (hidden() || !dialog.open || !value.isConnected) return;
            if (lastCopied?.button === copyText) lastCopied = null;
            feedback.textContent = "";
            const reveal = value.textContent === masked;
            value.textContent = reveal ? text : masked;
            toggle.textContent = reveal ? "Hide spoilers" : "Show spoilers";
            toggle.ariaLabel = toggle.textContent + " in " + name.toLowerCase();
            copyText.textContent = label = reveal
              ? "Copy full text"
              : "Copy visible text";
            copyText.ariaLabel = label + " from " + name.toLowerCase() + suffix;
          },
          "Show spoilers in " + name.toLowerCase(),
        );
        toggle.className = "spoilers";
        if (context) feedback.before(toggle);
        else copyText.before(toggle);
      }
    }

    // Quick add drafts live in this tab, outside both saved books. A new link
    // can retire their destination, so offer Copy before leaving this copy.
    function tabDrafts() {
      const here = `dotflowy:pilot:${storage.key}:`;
      const lab =
        !copy && link
          ? `${here}copy:${link.copy}:labDraft:`
          : here + "labDraft:";
      const drafts = [];
      for (const key of Object.keys(sessionStorage)) {
        if (key !== here + "draft" && !key.startsWith(lab)) continue;
        const raw = sessionStorage.getItem(key),
          draft = JSON.parse(raw);
        if (isString(draft?.value) && draft.value)
          drafts.push({
            key,
            raw,
            value: draft.value,
            parentId: key.startsWith(lab) ? key.slice(lab.length) : null,
          });
      }
      return drafts;
    }
    function showDrafts(drafts) {
      add(
        details,
        "p",
        "Quick add text is only in this tab. It won’t sync or move to another copy. Copy it before switching.",
      ).className = "warning";
      for (const draft of drafts)
        textCard(details, "Quick add draft", draft.value, {
          paste: "Paste it somewhere safe before switching copies.",
        });
    }

    function differences(
      left,
      right,
      leftName,
      rightName,
      {
        fields,
        sentRows,
        removedMirror,
        journal,
        retry,
        offerAdd,
        offerShow,
        linkedJournal,
        container = details,
      } = {},
    ) {
      const rows = (list) => new Map(sources(list).map((n) => [n.id, n]));
      const a = rows(left),
        b = rows(right);
      const removed =
        removedMirror &&
        !right.some((n) => n.id === removedMirror) &&
        left.find((n) => n.id === removedMirror && n.mirrorOf !== null);
      const baseline =
        fields &&
        new Map([...a.keys()].map((id, i) => [id, Number(fields[i])]));
      const sent =
        fields && sentRows && new Map(sentRows.map((n) => [n.id, n.text]));
      const followers = (list) =>
        new Map(
          list
            .filter((n) => n.prevSiblingId !== null)
            .map((n) => [n.prevSiblingId, n.id]),
        );
      const afterLeft = followers(left),
        afterRight = followers(right);
      const place = (map, node, position, exact) => {
        if (!node) return "";
        const title = (row) =>
          node.mirrorOf !== null
            ? `“${locationTitle(row)}”`
            : locationTitle(row);
        const parent =
          node.parentId === null
            ? "Home"
            : "Under " + title(map.get(node.parentId));
        if (!position) return parent;
        const previous = map.get(node.prevSiblingId);
        const label =
          parent +
          (node.prevSiblingId === null
            ? " · First"
            : " · After " + (previous ? title(previous) : "a mirror"));
        const next = (map === a ? afterLeft : afterRight).get(node.id);
        return exact && next !== undefined
          ? label +
              " · Before " +
              (map.has(next) ? locationTitle(map.get(next)) : "a mirror")
          : label;
      };
      const saved = dialog.classList.contains("copies");
      const linkedHere = link.copy === copy;
      const reviewSync =
        !link.attempt && !link.reopen && !link.frozen && !link.note
          ? " Then choose Review sync."
          : "";
      const localOnly = "Only on this device · won’t be sent";
      const other = document.createDocumentFragment();
      // A journal proves an edit was made here, not whether the server saw
      // it. Only the frozen retry comparison below can prove an omission.
      const steps =
        !baseline && journal && !journal.invalid ? journal.steps : [];
      const typed = new Set(textChanges(steps).map((edit) => edit.id));
      const toggled = new Set(
        steps.filter((step) => step.kind === "complete").map((step) => step.id),
      );
      const changes = new Set(steps.filter(structural).map((step) => step.id));
      // A split adds a new bullet; a sibling split also cuts its source text.
      const addedHere = new Set(
        steps
          .filter((step) => step.kind === "insert" || step.kind === "split")
          .map((step) => step.id),
      );
      const splitHere = new Set(
        steps
          .filter((step) => step.kind === "split" && !step.firstChild)
          .map((step) => step.sourceId),
      );
      const positions = new Set(
        steps
          .filter((step) => step.beforeId !== undefined)
          .map((step) => step.id),
      );
      // A peer can interpose a row without changing the moved row at all.
      const gapChanged = (id) =>
        positions.has(id) && afterLeft.get(id) !== afterRight.get(id);
      const ids = [...new Set([...a.keys(), ...b.keys()])];
      function priority(id) {
        const one = a.get(id),
          two = b.get(id);
        if ((typed.has(id) || splitHere.has(id)) && one?.text !== two?.text)
          return 2;
        if (toggled.has(id) && one?.completed !== two?.completed) return 3;
        if (
          changes.has(id) &&
          (one?.parentId !== two?.parentId ||
            one?.prevSiblingId !== two?.prevSiblingId ||
            gapChanged(id))
        )
          return 1;
        return 0;
      }
      // In a peer review, changes outside the local journal are the point.
      // Don't tuck them into the recovery sheet's “Other differences”.
      const ranked = !comparing && ids.some(priority);
      if (comparing) ids.sort((x, y) => priority(x) - priority(y));
      else if (ranked) ids.sort((x, y) => priority(y) - priority(x));
      let count = 0,
        others = 0;
      // A swap proves the resulting order, not which row the writer chose.
      // Read physical links, not response order. Keep per-bullet comparisons
      // for missing rows, edits and incomplete chains.
      const orders = document.createDocumentFragment();
      const compared = new Set();
      for (const id of ids) {
        const omitted = baseline?.get(id) & locationChanged;
        if (!omitted && !positions.has(id)) continue;
        const one = a.get(id),
          two = b.get(id);
        if (
          !one ||
          !two ||
          one.parentId !== two.parentId ||
          compared.has(one.parentId) ||
          (one.prevSiblingId === two.prevSiblingId && !gapChanged(id))
        )
          continue;
        const parentId = one.parentId;
        const here = siblings(left, parentId),
          there = siblings(right, parentId);
        if (!here || !there) continue;
        // Omit unrelated siblings. When one side inserts into a gap, keep
        // the two edges of that gap on both sides, with their real numbers.
        let start = 0,
          tail = 0;
        const common = Math.min(here.length, there.length);
        while (start < common && here[start].id === there[start].id) start++;
        while (
          tail < common - start &&
          here.at(-1 - tail).id === there.at(-1 - tail).id
        )
          tail++;
        if (start + tail === common) {
          start = Math.max(0, start - 1);
          tail = Math.max(0, tail - 1);
        }
        compared.add(parentId);
        const pair = add(orders, "section");
        pair.className = "pair";
        const order = (name, map, list, current, badge) => {
          const label =
            parentId === null
              ? "Order at Home"
              : "Order under " + locationTitle(map.get(parentId));
          const { card } = comparisonCard(pair, name, current, badge, label);
          const sequence = add(card, "ol");
          sequence.ariaLabel = name + " · " + label;
          sequence.start = start + 1;
          for (const row of list.slice(start, list.length - tail)) {
            add(
              add(sequence, "li"),
              "bdi",
              row.mirrorOf === null ? locationTitle(row) : "Mirror",
            );
          }
        };
        const difference =
          there.length !== here.length
            ? "Different bullet counts"
            : "Order differs";
        order(
          leftName,
          a,
          here,
          saved && !linkedHere,
          retry ? localOnly : omitted ? "Order not sent" : difference,
        );
        order(rightName, b, there, saved && linkedHere);
        if (saved)
          add(
            orders,
            "p",
            "Check the order in the shared copy before using Move up or Move down.",
          );
      }
      for (const id of ids) {
        const one = a.get(id),
          two = b.get(id);
        const added = addedHere.has(id) && !!one;
        const text = one?.text !== two?.text,
          moved = one && two && one.parentId !== two.parentId;
        // A follower relink is part of the confirmed removal, not a second
        // private change. Still show any real move or text edit on that row.
        const relink =
          removed &&
          one?.prevSiblingId === removed.id &&
          two?.prevSiblingId === removed.prevSiblingId;
        const shifted =
          one &&
          two &&
          !moved &&
          !relink &&
          (one.prevSiblingId !== two.prevSiblingId || gapChanged(id));
        const completion = one?.completed !== two?.completed;
        const shown = shifted && compared.has(one.parentId);
        if (!text && !moved && (!shifted || shown) && !completion) continue;
        const state = (row) =>
          completion && row
            ? row.completed
              ? "Completed"
              : "Not completed"
            : null;
        // Compare each field with the retry, not just with today's linked
        // copy. Undoing a move doesn't make a peer's rename an unsent draft.
        const changed = baseline?.get(id);
        const draft = text && changed & textChanged;
        const move = (moved || shifted) && changed & locationChanged;
        const position = shifted && (move || positions.has(id));
        const unsent = completion && changed & completionChanged;
        const localEdit = priority(id);
        const secondary = baseline
          ? !draft && !move && !unsent
          : ranked && !localEdit;
        const parent = secondary ? other : container;
        const pair = add(parent, "section");
        pair.className = "pair";
        const number = ++bullet;
        const undone =
          retry && !one
            ? commands?.find(
                (c) =>
                  (c.kind === "insert" || c.kind === "split") && c.id === id,
              )
            : undefined;
        const badge = retry
          ? one
            ? localOnly
            : ""
          : unsent
            ? draft
              ? "Text and completion not sent"
              : "Completion not sent"
            : position
              ? draft
                ? "Text not sent"
                : !shown
                  ? "Order differs"
                  : ""
              : draft && move
                ? "Text and location not sent"
                : draft
                  ? "Text not sent"
                  : move
                    ? "Location not sent" + (text ? "" : " · Same text")
                    : added
                      ? "Added here"
                      : localEdit === 3
                        ? "Completion changed here"
                        : localEdit === 2
                          ? splitHere.has(id) && !typed.has(id)
                            ? "Split here"
                            : "Edited here"
                          : localEdit && !positions.has(id)
                            ? "Moved here"
                            : "";
        const dest = move && b.get(one.parentId);
        // Undo after a lost outdent can leave an unsent location. The picker
        // only appends and cannot detach a bullet followed by a mirror or lock.
        const unsupported =
          move &&
          (left.some((n) => n.prevSiblingId === id) ||
            right.some(
              (n) =>
                n.prevSiblingId === id && (n.mirrorOf !== null || n.locked),
            ));
        const canMove =
          move &&
          !position &&
          !unsupported &&
          two &&
          !two.locked &&
          (one.parentId === null || (dest && !dest.locked));
        // Dismissal keeps field flags, not the text we sent. Those flags alone
        // cannot tell us whether the shared copy is still safe to replace.
        const peerChanged =
          draft && two && sent?.has(id) && sent.get(id) !== two.text;
        const unchanged =
          draft &&
          two &&
          sent?.get(id) === two.text &&
          !two.locked &&
          conceal(one.text) === one.text;
        const paste =
          (linkedHere ? "Close this comparison. " : "Open the shared copy. ") +
          (canMove ? "Move the bullet first. " : "") +
          "Paste over this bullet in the shared copy only if its text still matches the version shown here.";
        textCard(pair, leftName, one?.text, {
          number,
          state: state(one),
          primary: !comparing && !!(draft || localEdit === 2),
          current: saved && !linkedHere,
          badge,
          locationOnly: !text,
          place: place(a, one, shifted && !shown, position),
          action: draft
            ? "Copy unsent text"
            : saved
              ? "Copy previous text"
              : null,
          paste: unchanged ? paste + (canMove ? "" : reviewSync) : separate,
        });
        textCard(pair, rightName, two?.text, {
          number,
          state: state(two),
          current: saved && linkedHere,
          locationOnly: !text,
          place: place(b, two, shifted && !shown, position),
          action: saved ? "Copy shared text" : null,
        });
        if (undone)
          add(
            parent,
            "p",
            undone.kind === "split"
              ? undone.firstChild
                ? "Retry includes this first child even though you undid it here."
                : "Retry includes this split even though you undid it here."
              : "Retry includes this Quick add even though you undid it here.",
          ).className = "warning";
        if (draft && !two && saved)
          add(
            parent,
            "p",
            "The original is gone. Copy your newer draft into a new bullet to keep it elsewhere.",
          );
        if (draft) offerAdd?.(pair.firstElementChild, one, two);
        if (unsent && two && !retry) {
          offerShow?.(pair.lastElementChild, two, draft);
          const how = two.isTask
            ? (one.completed ? "check" : "uncheck") +
              " the task in the shared copy"
            : "select the original bullet in the shared copy and choose More → " +
              (one.completed ? "Complete" : "Reopen");
          const blocked = linkedJournal?.steps.some(
            (step) =>
              (step.kind === "move" && step.beforeId === undefined) ||
              step.kind === "outdent",
          );
          const hint = add(
            pair.lastElementChild,
            "small",
            (blocked ? "Finish the pending move first. " : "") +
              "To change only completion, " +
              how +
              "." +
              reviewSync,
          );
          hint.className = "actionHint";
          hint.id = "completionHint" + number;
        }
        if (peerChanged)
          add(
            parent,
            "p",
            "Both versions changed. Keep the shared text and save your draft in another note.",
          ).className = "warning";
        if (saved && (moved || shifted) && !shown && !added && !baseline)
          add(
            parent,
            "p",
            "Locations differ. Check the shared copy before moving this bullet.",
          );
        if (move && !retry && !shown) {
          if (position) {
            add(
              parent,
              "p",
              "Check the order in the shared copy before using Move up or Move down.",
            );
          } else if (unsupported) {
            add(
              parent,
              "p",
              "Move bullet can’t restore this exact position. Keep the previous copy for reference.",
            );
          } else if (!canMove) {
            add(
              parent,
              "p",
              "The bullet or its previous destination is missing or locked in the shared copy.",
            );
          } else {
            const first =
              link.attempt || (linkedHere && ordered?.pending)
                ? "Finish the current sync first. "
                : "";
            const guide = add(
              parent,
              "p",
              first +
                (text && !draft ? "Only the move is unsent. " : "") +
                "In the shared copy, select “",
            );
            add(guide, "bdi", locationTitle(two).slice(0, 72));
            guide.append("” and choose More → Move bullet… → ");
            add(guide, "bdi", dest ? locationTitle(dest) : "Home");
            guide.append("." + reviewSync);
          }
        }
        if (secondary) others++;
        else count++;
      }
      // A mirror is a place, not another draft. Compare physical identities
      // and label them from each book's own source, never the saved fallback.
      const mirrors = (list) =>
        new Map(
          list
            .filter((row) => row.mirrorOf !== null)
            .map((row) => [row.id, row]),
        );
      const here = mirrors(left),
        there = mirrors(right);
      const placements = steps.filter(
        (step) =>
          step.kind === "mirror" && here.has(step.id) && !there.has(step.id),
      );
      let eligible;
      if (
        placements.length &&
        !retry &&
        (!saved ||
          (reviewSync &&
            linkedJournal?.base === link.base &&
            !linkedJournal.invalid &&
            !linkedJournal.steps.length &&
            peerState !== "changed" &&
            peerState !== "expired"))
      ) {
        try {
          eligible = storage.labMirrorTargets?.(right, placements);
        } catch {
          /* Show differences without a suggestion. */
        }
      }
      let mirrorNumber = 0;
      for (const id of new Set([...here.keys(), ...there.keys()])) {
        const one = here.get(id),
          two = there.get(id);
        // Mirrors can't move in this lab. Outdenting a source in front of one
        // relinks the follower; the source card already explains that splice.
        if (
          one &&
          two &&
          one.mirrorOf === two.mirrorOf &&
          one.parentId === two.parentId
        )
          continue;
        add(container, "h3", `Mirror ${++mirrorNumber}`).className =
          "mirrorHeading";
        const pair = add(container, "section");
        pair.className = "pair";
        const added = placements.some((step) => step.id === id);
        const history = retry ? ordered?.journal : journal;
        const late =
          !one && !history?.invalid && history?.lateMirrorUndo?.includes(id);
        const occurrence = (row, map, name, current, badge) => {
          const { card } = comparisonCard(
            pair,
            name,
            current,
            badge,
            place(map, row, true),
          );
          card.role = "region";
          card.ariaLabel = `${name} · Mirror ${mirrorNumber}`;
          if (!row) return add(card, "em", "Not in this version");
          card.append("Mirror of ");
          add(card, "bdi", `“${locationTitle(map.get(row.mirrorOf))}”`);
        };
        occurrence(
          one,
          a,
          leftName,
          saved && !linkedHere,
          removed?.id === id ? "Kept here" : added && "Mirror added here",
        );
        occurrence(
          two,
          b,
          rightName,
          saved && linkedHere,
          removed?.id === id
            ? "Mirror removed"
            : !one &&
                !retry &&
                !late &&
                placements.length &&
                "Different mirror in the shared copy",
        );
        if (
          !one &&
          retry &&
          commands?.some((c) => c.kind === "mirror" && c.id === id)
        ) {
          add(
            container,
            "p",
            late
              ? "You undid this mirror after sending it. Retry still includes it. Undo won’t change the shared copy."
              : "This mirror is missing here. Retry still includes it.",
          ).className = "warning";
        } else if (late) {
          offerShow?.(pair.lastElementChild, two);
          add(
            container,
            "p",
            "You undid this mirror after sending it. Undo stayed in the previous copy. The shared copy still has this mirror.",
          ).className = "warning";
        } else if (eligible?.has(id)) {
          const guide = add(
            container,
            "p",
            (saved && linkedHere
              ? "Close this comparison. "
              : "Open the shared copy. ") + "To recreate this mirror, select ",
          );
          guide.className = "mirrorGuide";
          add(guide, "bdi", `“${locationTitle(b.get(one.mirrorOf))}”`);
          guide.append(" and choose More → Mirror to… → ");
          if (
            right.some(
              (row) =>
                (row.id === one.mirrorOf || row.mirrorOf === one.mirrorOf) &&
                row.parentId === one.parentId,
            )
          )
            guide.append("Mirror again in ");
          add(
            guide,
            "bdi",
            one.parentId === null
              ? "Home"
              : `“${locationTitle(b.get(one.parentId))}”`,
          );
          guide.append(". Then choose Review sync.");
        }
        count++;
      }
      // Keep the two versions of the edit together. Order is the primary
      // comparison only when there's no changed bullet to review above it.
      if (compared.size && count) {
        const order = add(container, "details");
        order.className = "orderDetails";
        // With a baseline, only a flagged omission can enter the order comparison.
        add(
          order,
          "summary",
          retry
            ? "Compare order · not in retry"
            : baseline
              ? "Order not sent · Compare"
              : "Order differs · Compare",
        );
        order.append(orders);
      } else if (compared.size) container.append(orders);
      else if (!count)
        add(
          container,
          "p",
          baseline
            ? "No later edits differ from the shared copy."
            : "Bullet text, completion and locations match.",
        );
      if (others) {
        const more = add(container, "details");
        more.className = "other";
        add(more, "summary", `Other differences (${others})`);
        more.append(other);
      }
    }

    async function compareSaved(item, resume) {
      reset();
      back = null;
      title.textContent = "Compare saved copies";
      status.textContent = "Reading both copies…";
      try {
        const id = item ? item.previous : link.copy;
        const target = (await storage.copies()).find(
          (c) => c.id === id && !c.current,
        );
        if (!target || (item ? link.copy !== copy : link.copy === copy))
          throw Error(changed);
        const {
          rows: other,
          journal,
          parents,
        } = await target.savedRows(item ? undefined : storage.labParents);
        const previous = item ? other : local;
        const linked = item ? local : other,
          linkedJournal = item ? ordered?.journal : journal;
        const reminder =
          item || reminders().find((entry) => entry.previous === copy);
        let fields =
          reminder?.reopened === false
            ? laterFields(previous, reminder.sentRows)
            : undefined;
        // Do not promote a mere difference, a dismissed reminder, or a later
        // edit of the old copy into a guided recovery. Verify the retry marker
        // against the entire previous revision, not just the selected text.
        const proven =
          fields &&
          reminder.marker &&
          reminder.marker ===
            (await reviewMarker(
              reminder.previous,
              item ? journal : ordered?.journal,
              previous,
              fields,
            ).catch(() => undefined));
        if (!item && !reminder) {
          try {
            const marker = JSON.parse(
              localStorage.getItem(recoveryKey("from:" + copy)),
            );
            if (isString(marker) && markerFormat.test(marker)) {
              const flags = marker.split(".")[0];
              if (
                (await reviewMarker(copy, ordered?.journal, local, flags)) ===
                marker
              )
                fields = flags;
            }
          } catch {
            /* An unavailable marker proves nothing about the two copies. */
          }
        }
        const revision = storage.edits;
        await snapshot.download();
        check();
        status.textContent = "";
        if (retired) title.textContent = retired;
        if (retired)
          add(
            details,
            "p",
            "The previous copy is saved on this device. Changes after the first attempt weren’t sent.",
          ).className = "warning";
        add(
          details,
          "p",
          (item
            ? "You’re in the shared copy. "
            : "You’re in the previous copy. ") +
            "Only the shared copy can sync.",
        );
        const pendingHere =
          item &&
          ordered &&
          (ordered.pending || textChanges(ordered.journal.steps).length);
        if (link.reopen)
          add(
            details,
            "p",
            "Sync stopped in the shared copy. Some edits may have synced.",
          );
        else if (link.frozen)
          add(
            details,
            "p",
            "Sync is unconfirmed in the shared copy. A retry excludes later edits.",
          );
        else if (link.note)
          add(details, "p", "A bullet in the shared copy needs review.");
        // Only the open, linked journal can establish pending changes.
        else if (pendingHere) {
          add(
            details,
            "p",
            "The shared copy has pending edits. Review them before syncing.",
          ).className = "warning";
        } else if (!fields && !retired)
          add(details, "p", "Some earlier edits may already have synced.");
        const verified =
          proven &&
          target.revision &&
          snapshot.revision &&
          linkedJournal?.base === link.base &&
          !linkedJournal.invalid;
        const eligible =
          verified &&
          !linkedJournal.steps.length &&
          !link.attempt &&
          !link.frozen &&
          !link.note &&
          !link.reopen &&
          !link.commands &&
          storage.recoverChild;
        const writable = eligible && (item ? storage.labParents() : parents);
        const kept = () => {
          const prefix = "dotflowy:pilot:" + storage.key.slice(0, -copy.length);
          return Object.keys(sessionStorage).some((key) =>
            [reminder.previous, link.copy].some(
              (id) =>
                key === prefix + id + ":draft" ||
                key.startsWith(prefix + id + ":labDraft:"),
            ),
          );
        };
        let blocked = true;
        try {
          if (eligible) blocked = kept();
        } catch {
          /* Copy is still safe. */
        }
        let selected;
        differences(previous, linked, "Previous copy", "Shared copy", {
          removedMirror: reminder?.removedMirror,
          fields,
          sentRows: reminder?.sentRows,
          journal: item ? journal : ordered?.journal,
          linkedJournal,
          offerAdd,
          offerShow:
            verified && storage.showLabOccurrence ? offerShow : undefined,
        });
        if (resume) {
          if (
            resume.previousRevision !== target.revision ||
            resume.linkedRevision !== snapshot.revision
          )
            throw Error(changed);
          if (!selected)
            throw Error(resume.kind === "show" ? missingSource : changed);
          return start(selected, resume.kind);
        }
        function offerShow(group, two, draft) {
          if (resume?.kind === "show" && resume.bullet === two.id)
            selected = two;
          const mirror = two.mirrorOf !== null,
            label = mirror ? "Show mirror" : "Show in shared copy";
          const action = button(group, item ? label : label + "…", () => {
            if (!action.isConnected || hidden() || pending) return;
            if (item) return start(two, "show");
            try {
              check();
              const drafts = tabDrafts();
              reset();
              title.textContent = "Show in shared copy?";
              add(details, "p", undo + " Nothing will be sent or changed.");
              if (drafts.length) showDrafts(drafts);
              back = () => compareSaved();
              button(footer, "Back", back);
              button(footer, mirror ? "Show mirror" : "Show bullet", () =>
                start(two, "show"),
              ).className = "primary";
            } catch (error) {
              fail(error, true);
            }
          });
          action.className = draft ? "showSource choice" : "showSource primary";
          if (!item) action.ariaHasPopup = "dialog";
          const text = group.querySelector("div");
          text.id = "showSource" + bullet;
          action.setAttribute(
            "aria-describedby",
            mirror ? text.id : text.id + " completionHint" + bullet,
          );
        }
        function offerAdd(group, one, two) {
          if (
            !writable ||
            !one?.parentId ||
            two?.parentId !== one.parentId ||
            !writable.has(one.parentId) ||
            !one.text.trim() ||
            one.text.length > 16384 ||
            /\r|[\ud800-\udfff]/u.test(one.text) ||
            conceal(one.text) !== one.text ||
            linked.some(
              (row) => row.parentId === one.parentId && row.text === one.text,
            )
          )
            return;
          if (blocked) {
            add(
              group,
              "small",
              "Finish your Quick add draft first.",
            ).className = "place";
            return;
          }
          if (resume?.kind === "add" && resume.bullet === one.id)
            selected = one;
          const action = button(group, "Add as new bullet…", () => {
            if (!action.isConnected || hidden()) return;
            if (item) return start(one, "add");
            reset();
            title.textContent = "Switch to the shared copy?";
            const guide = add(
              details,
              "p",
              "Quick add will open with this draft. Done adds a separate bullet at the end of “",
            );
            add(
              guide,
              "bdi",
              locationTitle(linked.find((row) => row.id === one.parentId)),
            );
            guide.append(
              "”. The original stays unchanged. Nothing syncs until you approve it.",
            );
            textCard(details, "Unsent text", one.text);
            add(details, "p", undo);
            back = () => compareSaved();
            button(footer, "Back", back);
            button(footer, "Switch and open Quick add", () =>
              start(one, "add"),
            ).className = "primary";
          });
          action.className = "addDraft primary";
          action.ariaHasPopup = "dialog";
          const text = group.querySelector("div");
          text.id = "addDraft" + bullet;
          const hint = add(
            group,
            "small",
            "Keep this text in a second bullet. The original stays unchanged.",
          );
          hint.className = "actionHint";
          hint.id = "addHint" + bullet;
          action.setAttribute("aria-describedby", text.id + " " + hint.id);
        }
        async function start(row, kind) {
          if (pending) return;
          pending = true;
          back = null;
          try {
            await storage.checkRevision(revision, undefined, target);
            check();
            const { key, ...record } = reminder,
              expected = JSON.stringify(record);
            // Locating an original is navigation, even with pending edits.
            // Only Quick add needs an empty journal and an unused draft slot.
            const valid = () =>
              !hidden() &&
              localStorage.getItem(key) === expected &&
              JSON.stringify(linkedCopy()) === JSON.stringify(link) &&
              (kind === "show" || !linkedJournal.steps.length);
            if (!valid() || (kind === "add" && kept())) throw Error(changed);
            if (!item) {
              sessionStorage.setItem(
                selectionKey,
                JSON.stringify({
                  kind,
                  linked: link.copy,
                  linkedRevision: target.revision,
                  previous: copy,
                  previousRevision: snapshot.revision,
                  bullet: row.id,
                }),
              );
              try {
                await target.open();
              } catch (error) {
                sessionStorage.removeItem(selectionKey);
                throw error;
              }
            } else if (kind === "show") {
              if (!storage.showLabOccurrence(row, dialog))
                throw Error(missingSource);
            } else if (
              !storage.recoverChild({
                parentId: row.parentId,
                text: row.text,
                source: target,
                valid,
                review: dialog,
              })
            )
              throw Error(changed);
          } catch (error) {
            if (dialog.open) fail(error, kind === "show");
          } finally {
            pending = false;
          }
        }
        add(
          footer,
          "p",
          "Switching clears Undo history. Edits stay in each copy.",
        );
        button(footer, "Close", close);
        button(footer, item ? "Open previous copy" : "Open shared copy", () => {
          try {
            check();
            const drafts = tabDrafts();
            // A previously synced journal can have steps even on a fresh
            // load. Only changes in this session give a local copy Undo to lose.
            const leavingEdits = item
              ? pendingHere || link.attempt
              : !retired && storage.edits;
            if (!drafts.length && !leavingEdits) return switchCopy();
            reset();
            title.textContent = "Switch copies?";
            if (drafts.length) showDrafts(drafts);
            if (item)
              add(
                details,
                "p",
                "Your edits stay in the shared copy on this device. Switching won’t sync them. The previous copy is local only.",
              );
            else
              add(
                details,
                "p",
                "Your local edits stay in the previous copy. To sync text, copy it first and paste it into the shared copy.",
              );
            add(details, "p", undo);
            back = () => compareSaved(item);
            button(footer, "Back", back);
            button(footer, "Switch copies", switchCopy).className = "choice";
          } catch (error) {
            fail(error);
          }
        }).className = "choice";
        async function switchCopy() {
          try {
            // copies().open checks both IDB heads again. Never navigate to a
            // raw URL or write the reviewed text back to either book.
            back = null;
            await snapshot.download();
            check();
            await target.open();
          } catch (error) {
            if (dialog.open) fail(error);
          }
        }
      } catch (error) {
        if (dialog.open) fail(error);
      }
    }

    // An explicit choice to leave read-only drafts applies only to those
    // unchanged slots, including when a peer edit forces a second comparison.
    let leftDrafts = [];
    function leavingDrafts(drafts) {
      return (
        drafts.length === leftDrafts.length &&
        leftDrafts.every(({ key, raw }) => sessionStorage.getItem(key) === raw)
      );
    }
    async function offerOpen(shared) {
      reset();
      title.textContent = comparing ? reopen : "Sync stopped";
      status.textContent = "Checking the shared copy…";
      const result = shared || (await post({ action: "open" }));
      await snapshot.download();
      check();
      renderOpen(result, !!shared);
    }
    function renderOpen(result, again) {
      reset();
      back = null;
      title.textContent = comparing ? reopen : "Sync stopped";
      if (comparing) {
        add(
          details,
          "p",
          (peerState === "expired" ? "This link expired. " : "") +
            "Comparing won’t send your edits.",
        ).className = "kept";
      } else if (link.removal) {
        const { id, sourceId } = link.removal;
        const occurrence = result.nodes.find((row) => row.id === id);
        const same =
          occurrence?.mirrorOf === sourceId &&
          result.nodes.some(
            (row) => row.id === sourceId && row.mirrorOf === null,
          );
        title.textContent = "Mirror removal not confirmed";
        const warning = add(
          details,
          "p",
          !occurrence
            ? "This mirror isn’t in the shared copy."
            : same
              ? "This mirror is in the shared copy and still points to the same source."
              : "This mirror has changed in the shared copy. It no longer points to the same source.",
        );
        warning.className = "warning";
        warning.role = "alert";
        add(
          details,
          "p",
          "This copy stays in Recovery Center → Saved copies. Open the shared copy to continue syncing.",
        );
      } else {
        add(
          details,
          "p",
          "Your edits stay on this device in Recovery Center → Saved copies.",
        ).className = "kept";
        const warning = add(details, "p", partial);
        warning.className = "warning";
        warning.role = "alert";
        if (
          (commands ?? link.commands)?.some(
            (c) =>
              c.kind === "mirror" &&
              !local.some((n) => n.id === c.id) &&
              !result.nodes.some((n) => n.id === c.id),
          )
        )
          add(
            details,
            "p",
            "The mirror from your earlier edit is in neither copy.",
          );
      }
      if (again)
        add(
          details,
          "p",
          "The shared copy changed again. Review the new differences before switching.",
        );
      if (!comparing && !link.removal)
        add(
          details,
          "p",
          "Open the shared copy to continue syncing. Local edits that differ won’t carry over to the shared copy.",
        );
      const drafts = comparing ? tabDrafts() : [];
      const hint = add(footer, "p");
      hint.id = "labSwitchHint";
      button(footer, "Close", close);
      if (drafts.length && !leavingDrafts(drafts)) {
        const many = drafts.length > 1;
        const list = many ? add(details, "section") : footer;
        if (many) {
          list.className = "labDrafts";
          add(list, "h3", "Quick add drafts");
        }
        const redraw = () => {
          try {
            check();
            renderOpen(result, again);
          } catch (error) {
            fail(error);
          }
        };
        // Storage enumeration order differs across engines and insertions.
        // Keep destination labels in outline order, then missing slots.
        const parents = new Map(
          sources(local).map((row, index) => [row.id, { row, index }]),
        );
        const rank = (draft) =>
          parents.get(draft.parentId)?.index ?? parents.size;
        drafts.sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key));
        let writable = false;
        for (const [i, { parentId, key, raw, value }] of drafts.entries()) {
          const parent = parents.get(parentId)?.row;
          const resume =
            parent &&
            storage.resumeLabDraft?.({
              parentId,
              review: dialog,
              resume: true,
              valid: () => !hidden(),
            });
          const name = parent ? locationTitle(parent) : "Missing destination";
          const destination =
            name.length > 64 ? name.slice(0, 64).toWellFormed() + "…" : name;
          const label = many
            ? `Open draft ${i + 1} · ${destination}${resume ? "" : " · Read only"}`
            : "Open draft";
          const draft = button(list, label, () => {
            if (!draft.isConnected || !dialog.open) return;
            try {
              check();
              if (sessionStorage.getItem(key) !== raw || (resume && !resume()))
                throw Error(
                  "The draft changed. Close this comparison and check Quick add.",
                );
              if (resume) return;
              // Never retarget a missing, locked or otherwise unavailable
              // parent. Replace the comparison before rendering any text.
              reset();
              title.textContent = destination;
              add(
                details,
                "p",
                "Read only. You can’t add to this destination. Copy the text somewhere safe before switching.",
              );
              textCard(details, "Quick add draft", value, {
                paste: "Paste it somewhere safe before switching copies.",
              });
              back = redraw;
              button(footer, "Back", back);
              button(footer, "Close", close);
            } catch (error) {
              fail(error);
            }
          });
          if (resume) {
            writable = true;
            draft.ariaHasPopup = "dialog";
          }
          if (!many) draft.className = "primary";
          draft.setAttribute("aria-describedby", hint.id);
        }
        hint.textContent =
          (many
            ? "Quick add drafts are only in this tab. "
            : "Your Quick add draft is only in this tab. ") +
          (writable
            ? (storage.labDraftNotice ? storage.labDraftNotice + " " : "") +
              (many
                ? "Save or clear editable drafts to switch."
                : "Save or clear the draft to switch.")
            : many
              ? "Copy them first. Closing this tab deletes them."
              : "Copy it first. Closing this tab deletes it.");
        if (!writable)
          button(
            footer,
            many ? "Continue without drafts" : "Continue without draft",
            () => {
              leftDrafts = drafts;
              redraw();
            },
          );
      } else {
        hint.textContent = comparing
          ? (drafts.length
              ? "Drafts stay in this tab with the old copy. "
              : "") +
            "Local edits that differ won’t carry over. This copy stays in Recovery Center. Switching clears Undo. Only the shared copy can sync."
          : "Switching sends nothing and clears Undo history.";
        const open = button(footer, "Open shared copy", () => {
          if (!open.isConnected || !dialog.open) return;
          try {
            check();
            if (comparing && !leavingDrafts(tabDrafts()))
              return renderOpen(result, again);
            run(null, result.nodes);
          } catch (error) {
            fail(error);
          }
        });
        open.className = "primary";
        open.setAttribute("aria-describedby", hint.id);
      }
      differences(local, result.nodes, "This copy", "Shared copy", {
        journal: ordered?.journal,
      });
      refresh();
    }

    function compare(result, previous) {
      reset();
      back = null;
      // Newer edits may belong to a different bullet in the frozen outline.
      const current =
        newer &&
        local.find(
          (row) =>
            row.id === result.note &&
            row.mirrorOf === null &&
            row.text !== result.mine,
        );
      const missing = result.server === null,
        canKeep = result.canKeep && !missing;
      title.textContent = missing
        ? "Bullet deleted"
        : !previous
          ? current
            ? "Review this bullet"
            : "Review both versions"
          : previous === result.note
            ? "Review this bullet again"
            : "Review the next bullet";
      const stays = current
        ? missing
          ? "“Keep deleted” keeps your draft here without sending it."
          : "Your newer text stays on this device and won’t be sent."
        : "Newer edits to other bullets stay on this device and won’t be sent.";
      if (newer)
        add(details, "p", stays).className = missing ? "kept" : "warning";
      if (missing)
        add(details, "p", "This bullet was deleted from the shared copy.");
      else if (!canKeep)
        add(details, "p", "You can’t replace this shared text.");
      else if (!newer)
        add(
          details,
          "p",
          "Other edits may already have synced. You can cancel and finish this review later.",
        );
      const samePreview =
        !missing &&
        result.mine !== result.server &&
        conceal(result.mine) === conceal(result.server);
      if (samePreview)
        add(
          details,
          "p",
          "The visible text matches. Show spoilers to compare the hidden words.",
        );
      else if (!missing)
        add(
          details,
          "p",
          "Copy and paste any text you want to keep elsewhere.",
        );
      const number = ++bullet;
      textCard(
        details,
        newer ? (missing ? "Earlier edit" : "Earlier text sent") : "My text",
        result.mine,
        { number, badge: missing && newer ? "Unconfirmed" : "" },
      );
      if (missing && current && result.mine) {
        const hint =
          conceal(result.mine) === result.mine
            ? "Copy it first if you need it."
            : "Show spoilers before copying to include hidden words.";
        add(
          details.lastElementChild,
          "p",
          "This edit may be lost. " + hint,
        ).className = "warning";
      }
      textCard(details, "Shared text", result.server, { number });
      const shared = details.lastElementChild;
      if (current)
        textCard(details, "Newer text on this device", current.text, {
          number,
          badge: "Not sent",
        });
      button(footer, "Cancel", close);
      if (canKeep)
        button(footer, newer ? "Use earlier text" : "Keep mine", () =>
          confirm("keep-mine"),
        ).className = "choice";
      button(footer, missing ? "Keep deleted" : "Use shared text", () =>
        confirm("use-server"),
      ).className = "choice";
      if (
        shared.getBoundingClientRect().top >
        panel.getBoundingClientRect().bottom - 60
      ) {
        const jump = button(details, "Jump to shared text", () => {
          shared.tabIndex = -1;
          shared.focus({ preventScroll: true });
          shared.scrollIntoView({ block: "start" });
        });
        jump.className = "jump";
        details.querySelector("section").before(jump);
      }

      function confirm(choice) {
        if (!shared.isConnected || !dialog.open || hidden()) return;
        reset();
        const mine = choice === "keep-mine";
        title.textContent = mine
          ? "Replace the shared text?"
          : missing
            ? "Keep this bullet deleted?"
            : "Use the shared text?";
        if (newer && !missing) {
          add(
            details,
            "p",
            mine
              ? "The earlier text will replace the shared text. Go back to copy the shared text first if you need it."
              : "The shared text will stay unchanged. Go back to copy the earlier text first if you need it.",
          );
          textCard(
            details,
            mine ? "Earlier text sent" : "Shared text",
            mine ? result.mine : result.server,
            { locationOnly: true },
          );
        } else if (mine)
          add(
            details,
            "p",
            "Your text will replace the shared text. To keep both versions, go back, copy the shared text and paste it elsewhere first.",
          );
        else if (missing && current && result.mine)
          add(
            details,
            "p",
            "Your earlier edit may be lost. Go back and copy it first if you need it.",
          ).className = "warning";
        else
          add(
            details,
            "p",
            "Your text stays in this copy only. Find it in Recovery Center → Saved copies.",
          );
        const losing = mine ? result.server : result.mine;
        if (samePreview)
          add(
            details,
            "p",
            "The hidden words differ. Go back and choose Show spoilers to compare them before choosing.",
          );
        else if (losing && conceal(losing) !== losing && (mine || current))
          add(
            details,
            "p",
            "To keep hidden words, go back and choose Show spoilers, then Copy full text.",
          );
        if (newer)
          add(details, "p", stays).className = missing ? "kept" : "warning";
        add(
          details,
          "p",
          "Switching copies clears Undo history for this session.",
        );
        back = () => compare(result, previous);
        button(footer, "Back", back);
        const submit = button(
          footer,
          mine
            ? "Replace shared text"
            : missing
              ? "Keep deleted"
              : "Use shared text",
          () => {
            if (submit.isConnected && dialog.open && !hidden())
              run({ review: result.review, choice });
          },
        );
        submit.className = "primary";
      }
    }

    async function run(resolution, reviewed) {
      if (pending) return;
      pending = true;
      back = null;
      reset();
      const syncing = copy && !link.reopen && !comparing;
      const removing = syncing && commands?.[0]?.kind === "removeMirror";
      title.textContent = comparing || (copy && link.reopen) ? reopen : label;
      status.textContent = syncing
        ? "Syncing the shared copy…"
        : "Opening the shared test outline…";
      try {
        // Serialize both the request and the link handoff across tabs. Never
        // queue a second send behind a request with an unknown outcome.
        await navigator.locks.request(
          linkKey,
          { ifAvailable: true },
          async (lock) => {
            if (!lock)
              throw Error(
                "Another tab is using the test outline. Try again when it finishes.",
              );
            check();
            // Reuse the original download guard across review and the round trip:
            // it checks the live edit count AND the stored revision without saving.
            await snapshot.download();
            check();
            // Persist before POST. A lost reply (including resolve) is checked
            // by re-syncing exactly those edits, never replaying a stale choice.
            const previous = link?.note;
            if (removing && mode === "remove" && !handoff.current())
              throw Error(changed);
            if (syncing)
              remember(
                commands
                  ? { frozen: nodes, commands }
                  : {
                      frozen: nodes.map(({ id, text }) => ({ id, text })),
                      note: previous,
                      edited:
                        link.edited ??
                        textChanges(ordered?.journal.steps || []).map(
                          (edit) => edit.id,
                        ),
                    },
              );
            sent = !!syncing;
            const result = await post(
              !syncing
                ? { action: "open" }
                : {
                    action: resolution ? "resolve" : "sync",
                    base: link.base,
                    nodes,
                    commands,
                    ...resolution,
                  },
            );
            // Another tab can type during the round trip without changing the
            // localStorage link. Keep the frozen attempt if our IDB head moved.
            await snapshot.download();
            check();
            if (result.state === "error") {
              // Keep only the reviewed identity, never a retryable ticket. A
              // fresh comparison after reload may see a different occurrence.
              sent = false;
              remember({
                reopen: result.message,
                hadMove: !!commands,
                ...(removing && { removal: commands[0] }),
              });
              return offerOpen();
            }
            if (removing && !sameBook(result.nodes, nodes))
              throw Error(invalid);
            if (result.state === "conflict") {
              // Cancel or reload must not promote a private edit to the next submission.
              remember({
                note: result.note,
                ...(newer && { frozen: link.frozen, edited: link.edited }),
              });
              sent = false;
              compare(result, previous);
              return;
            }
            if (
              reviewed &&
              JSON.stringify(result.nodes) !== JSON.stringify(reviewed)
            )
              return offerOpen(result);
            // Open from the original replaces link.copy, not the visible outline.
            // A ready sync must retire its base even if restore fails. Save the
            // pointer first: the incoming copy might never get an ID.
            const pointer = link && recoveryKey("from:" + link.copy);
            if (pointer) {
              // Keep only the comparison fields with this reminder. The live
              // link is replaced below, and either saved copy can change later.
              const sentRows =
                syncing && newer
                  ? sentFields(nodes, commands, ordered?.journal)
                  : undefined;
              let marker;
              if (sentRows && ordered?.journal.base === link.base) {
                marker = await reviewMarker(
                  copy,
                  ordered.journal,
                  local,
                  laterFields(local, sentRows),
                ).catch(() => undefined);
                await snapshot.download();
                check();
              }
              localStorage.setItem(
                pointer,
                JSON.stringify({
                  previous: link.copy,
                  reopened: !newer,
                  at: Date.now(),
                  sentRows,
                  marker,
                  ...(removing && newer && { removedMirror: commands[0].id }),
                }),
              );
            }
            if (syncing) {
              localStorage.removeItem(linkKey);
              link = null;
              retired = previous ? "Review complete" : "Earlier edits synced";
            }
            const incoming = await sharedFile(result);
            await snapshot.download();
            check();
            const id = await incoming.restore(result.base);
            await snapshot.download();
            check();
            localStorage.setItem(recoveryKey(id), "null");
            localStorage.setItem(
              linkKey,
              JSON.stringify({ copy: id, base: result.base }),
            );
            if (syncing && (!newer || removing)) {
              // A confirmed removal opens the shared book even when the
              // previous one still needs a reminder about private text.
              if (!newer) localStorage.removeItem(pointer);
              try {
                sessionStorage.setItem(
                  arrivalKey,
                  JSON.stringify({ copy: id, removed: removing }),
                );
              } catch {
                /* The saved copy is already linked. */
              }
            } else if (syncing) {
              link = linkedCopy();
              sent = false;
              refresh();
              if (link?.copy !== id) throw Error(changed);
              dialog.classList.add("copies");
              return compareSaved();
            }
            openCopy(id);
          },
        );
      } catch (error) {
        if (!dialog.open) return;
        fail(error);
      } finally {
        pending = false;
      }
    }

    dialog.oncancel = (e) => {
      if (pending || back) e.preventDefault();
      back?.();
    };
    dialog.onclose = () => {
      dialog.remove();
      refresh();
      watch();
    };
    dialog.showModal();
    function listCopies() {
      reset();
      if (handoff) {
        const item = recovery.find(
          (entry) => entry.previous === handoff.previous,
        );
        if (!item) throw Error(changed);
        return compareSaved(item, handoff);
      }
      if (link.copy !== copy || recovery.length === 1)
        return compareSaved(recovery[0]);
      title.textContent = "Previous copies";
      add(details, "p", dismissHint).id = "labListHint";
      for (const [index, item] of recovery.entries()) {
        const group = add(details, "section");
        group.role = "group";
        const name = index ? `Earlier copy ${index}` : "Most recent";
        group.ariaLabel = name;
        add(
          group,
          "h3",
          name + (item.at ? " · " + new Date(item.at).toLocaleString() : ""),
        );
        add(
          group,
          "p",
          item.reopened
            ? "Check this copy for unsent edits."
            : "Newer edits weren’t sent.",
        );
        const actions = add(group, "header");
        button(actions, "Compare", () => compareSaved(item));
        button(actions, "Dismiss", () => {
          dismissItem(item);
          close();
        }).setAttribute("aria-describedby", "labListHint");
      }
      button(footer, "Close", close);
      return;
    }
    function reviewRemoval() {
      const command = commands[0],
        { id, sourceId } = command;
      if (
        commands.length !== 1 ||
        command.kind !== "removeMirror" ||
        Object.keys(command).length !== 3 ||
        !id ||
        !sourceId ||
        !nodes ||
        link.note ||
        ordered?.journal.base !== link.base
      )
        throw Error(changed);
      const mirror = local.find((row) => row.id === id);
      if (
        mirror?.mirrorOf !== sourceId ||
        mirror.locked ||
        local.some((row) => row.parentId === id)
      )
        throw Error(changed);
      const sent = new Map(nodes.map((row) => [row.id, row]));
      if (sent.get(sourceId)?.mirrorOf !== null || sent.get(sourceId).locked)
        throw Error(changed);
      // Only text can change while this ticket is frozen. Never regenerate
      // the projection or substitute later titles into the original review.
      const before = link.frozen
        ? local.map((row) =>
            row.mirrorOf === null
              ? { ...row, text: sent.get(row.id)?.text }
              : row,
          )
        : local;
      const expected = before
        .filter((row) => row.id !== id)
        .map((row) =>
          row.prevSiblingId === id
            ? { ...row, prevSiblingId: mirror.prevSiblingId }
            : row,
        );
      if (!sameBook(nodes, expected)) throw Error(changed);
      newer = !sameBook(local, before);
      reset();
      title.textContent = link.frozen
        ? "Retry mirror removal?"
        : "Remove this mirror?";
      const plan = add(details, "section");
      if (link.frozen) {
        plan.className = "retryPlan";
        add(
          plan,
          "h3",
          "Retry sends the same removal. It may already have synced.",
        );
      }
      const location = add(plan, "div");
      location.append("Mirror of ");
      add(location, "bdi", locationTitle(sent.get(sourceId)));
      // Number each level so identical titles and adjacent mirrors of the
      // same source cannot make two physical locations look alike.
      const path = [];
      for (let row = mirror; row; row = sent.get(row.parentId)) {
        const list = siblings(before, row.parentId),
          index = list?.findIndex((n) => n.id === row.id);
        if (!(index >= 0) || path.length >= before.length) throw Error(changed);
        path.unshift({ row, index, list });
      }
      location.append("\nHome");
      for (const { row, index, list } of path) {
        location.append(" › ");
        if (row !== mirror) {
          location.append(`${index + 1}. `);
          add(location, "bdi", locationTitle(row));
          continue;
        }
        location.append(`Bullet ${index + 1} of ${list.length}`);
        for (const [label, neighbor] of [
          ["After", list[index - 1]],
          ["Before", list[index + 1]],
        ]) {
          if (!neighbor) continue;
          location.append(
            "\n" + label + (neighbor.mirrorOf === null ? " " : " mirror of "),
          );
          add(
            location,
            "bdi",
            locationTitle(sent.get(neighbor.mirrorOf ?? neighbor.id)),
          );
        }
      }
      add(
        plan,
        "p",
        "Only this mirror is removed from the shared copy. The source, its children and other mirrors stay.",
      );
      add(
        plan,
        "p",
        "The local sync lab receives the entire resulting test outline, including locked notes and mirrors.",
      );
      if (newer) {
        const changes = add(details, "section");
        changes.className = "localChanges";
        add(
          changes,
          "p",
          "Newer text stays in this copy. It won’t be sent.",
        ).className = "warning";
        differences(local, before, "This copy", "Text when you chose Remove", {
          container: changes,
          retry: true,
        });
      }
      add(
        details,
        "p",
        "When removal succeeds, the shared copy opens and Undo clears. To add it back, mirror the source again. This copy keeps the mirror in Recovery Center → Saved copies.",
      );
      button(footer, "Cancel", close);
      const submit = button(
        footer,
        link.frozen ? "Retry same version" : "Remove mirror",
        () => {
          if (dialog.open && submit.isConnected) run();
        },
      );
      submit.className = "primary";
    }
    async function preview(reviewedDrafts = false) {
      try {
        if (mode === "copies") dialog.classList.add("copies");
        if (!reviewedDrafts) link = linkedCopy();
        check();
        if (!navigator.locks)
          throw Error("This browser cannot coordinate sync across tabs.");
        if (!reviewedDrafts && mode !== "copies" && !comparing) {
          const drafts = tabDrafts();
          if (drafts.length) {
            reset();
            title.textContent = "Review Quick add before switching";
            showDrafts(drafts);
            button(footer, "Cancel", close);
            button(footer, "Continue without draft", () => {
              reset();
              title.textContent = label;
              preview(true);
            }).className = "choice";
            return;
          }
        }
        status.textContent = "Checking the saved outline…";
        snapshot = await storage.outlineFile(null, !!copy);
        if (!dialog.open) return;
        check();
        if (snapshot.warning)
          throw Error(
            "The saved outline changed or has unsaved edits. Back up this tab before reloading.",
          );
        if (copy && !snapshot.textOnly) throw Error(changed);
        if (copy) {
          const bytes = await snapshot.download();
          check();
          local = nodes = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          );
          if (!link) throw Error(changed);
          if (mode === "copies") return listCopies();
          if (mode === "remove") {
            if (!handoff.current()) throw Error(changed);
            commands = [handoff.command];
            nodes = handoff.project(local);
            return reviewRemoval();
          }
          if (comparing || link.reopen) return await offerOpen();
          if (link.commands) {
            // Undo, Redo or typing after an unknown outcome must not change
            // the retry. Even identical final rows can have different histories.
            if (!link.frozen || !Array.isArray(link.commands))
              throw Error(changed);
            commands = link.commands;
            if (commands.some((c) => c.kind === "removeMirror")) {
              nodes = link.frozen;
              return reviewRemoval();
            }
            if (!commands.some((c) => structural(c) || c.kind === "complete"))
              throw Error(changed);
            newer =
              JSON.stringify(nodes) !== JSON.stringify(link.frozen) ||
              JSON.stringify(commands) !== JSON.stringify(ordered?.commands);
            nodes = link.frozen;
          } else if (link.frozen) {
            // Text-only attempts freeze just the immutable rows' text.
            if (
              link.frozen.length !== nodes.length ||
              link.frozen.some((n) => "parentId" in n)
            )
              throw Error(changed);
            nodes = local.map((node, i) => {
              const prior = link.frozen[i];
              if (prior?.id !== node.id || !isString(prior.text))
                throw Error(changed);
              newer ||= node.text !== prior.text;
              return { ...node, text: prior.text };
            });
          } else if (ordered) {
            if (ordered.journal.base !== link.base || ordered.journal.invalid)
              throw Error(changed);
            commands = ordered.commands;
            if (commands && link.attempt)
              throw Error(
                "A text review is in progress. Undo the structural change before continuing.",
              );
            if (commands?.length > 128)
              throw Error(
                "Too many edits to sync together. Keep this copy and open the shared copy again from the original.",
              );
          }
        }
        reset();
        const positions = commands?.filter(
          (c) => c.kind === "move" && c.before !== undefined,
        ).length;
        let plan = details;
        if (copy) {
          const disclosure = add(
            details,
            "p",
            "Sync and Retry send hidden words. Earlier wording in mirrors or the edit sequence is sent even after you replace it.",
          );
          disclosure.id = "labDisclosure";
        }
        if (copy && link.frozen) {
          title.textContent = "Retry the same version?";
          if (newer) {
            const changes = add(details, "section");
            changes.className = "localChanges";
            add(
              changes,
              "p",
              "Newer edits stay in this copy. Undo can’t change the retry.",
            );
            differences(local, nodes, "This copy now", "Version in retry", {
              container: changes,
              retry: true,
              fields: positions
                ? laterFields(
                    local,
                    sentFields(nodes, commands, ordered?.journal),
                  )
                : undefined,
            });
          }
          plan = add(details, "section");
          plan.className = "retryPlan";
          add(plan, "h3", "Retry sends · may already have synced").id =
            "labRetryPlan";
          plan.setAttribute("aria-labelledby", "labRetryPlan");
          add(
            plan,
            "p",
            "The local sync lab receives the full original test outline, including locked notes and mirrors. " +
              (commands
                ? "It retries only the original edits, in order."
                : "It retries only the original text edits."),
          );
          if (!commands)
            for (const row of nodes) {
              if (
                link.edited?.includes(row.id) &&
                row.text === local.find((n) => n.id === row.id)?.text
              )
                textCard(plan, "Retry sends", row.text);
            }
        } else if (copy) {
          if (link.note) title.textContent = "Finish sync";
          if (commands)
            add(
              details,
              "p",
              commands.length > 1
                ? "If sync stops at a conflict, earlier changes may already be saved."
                : "If this change conflicts with another edit, sync will stop for review.",
            ).className = "warning";
          add(
            details,
            "p",
            positions
              ? "The local sync lab receives the entire test outline, including locked notes and mirrors. Only the changes below are applied."
              : "Send this entire test outline to the local sync lab, including your latest edits, locked notes and mirrors.",
          );
          if (!commands && ordered)
            for (const edit of textChanges(ordered.journal.steps))
              textCard(details, "Pending text", edit.text);
        } else {
          add(
            details,
            "p",
            "Open a copy from the local sync lab. Nothing from your current outline will be sent.",
          );
          if (link)
            add(
              details,
              "p",
              (link.attempt && !link.reopen
                ? "This disconnects your unfinished sync. "
                : "") +
                "Edits in the current shared copy will stay local. Find that copy in Recovery Center → Saved copies.",
            ).className = "warning";
        }
        if (commands) {
          const at = commands.findIndex(structural),
            move = commands[at],
            lift = move?.kind === "outdent";
          const insert = move?.kind === "insert";
          const completions = commands.filter(
            (c) => c.kind === "complete",
          ).length;
          const additions = commands.filter((c) => c.kind === "insert").length;
          const splits = commands.filter(
            (c) => c.kind === "split" && !c.firstChild,
          ).length;
          const firstChildren = commands.filter(
            (c) => c.kind === "split" && c.firstChild,
          ).length;
          const mirrors = commands.filter((c) => c.kind === "mirror").length;
          const orderedChanges =
            positions || completions || splits || firstChildren || mirrors;
          const name = (id) =>
            id === null
              ? "Home"
              : locationTitle(nodes.find((n) => n.id === id)).slice(0, 48);
          const summary = add(plan, "section");
          summary.className = "moveSummary";
          const destination = insert
            ? move.parentId
            : lift
              ? nodes.find((n) => n.id === move.id).prevSiblingId
              : move?.to;
          if (orderedChanges) {
            const texts = commands.filter((c) => c.kind === "text").length;
            add(
              summary,
              "h3",
              [
                positions && moveCount(positions),
                splits && splitCount(splits),
                firstChildren && firstChildCount(firstChildren),
                completions &&
                  `${completions} completion change${completions === 1 ? "" : "s"}`,
                additions &&
                  `${additions} Quick add${additions === 1 ? "" : "s"}`,
                mirrors && mirrorCount(mirrors),
                texts && `${texts} text edit${texts === 1 ? "" : "s"}`,
              ]
                .filter(Boolean)
                .join(" · "),
            );
          } else if (!link.frozen && additions > 1) {
            add(summary, "h3", `${additions} Quick adds`);
          } else if (!link.frozen) {
            add(
              summary,
              "h3",
              insert
                ? "Quick add"
                : lift
                  ? "Outdent one level"
                  : "Move to the end",
            );
            const path = add(summary, "div");
            path.className = "words";
            add(path, "bdi", insert ? conceal(move.text) : name(move.id));
            path.append(insert ? " → Under " : lift ? " → After " : " → ");
            add(path, "bdi", name(destination));
          }
          if (orderedChanges || link.frozen || commands.length > 1) {
            const single = orderedChanges && commands.length === 1;
            const edits = single ? summary : add(summary, "details");
            if (!single)
              add(
                edits,
                "summary",
                link.frozen
                  ? `Retry sequence · ${commands.length} ${commands.length === 1 ? move.kind : "changes"}`
                  : orderedChanges || additions > 1
                    ? `Review in order · ${commands.length} changes`
                    : `Text edits: ${at} before ${insert ? "Quick add" : "the move"}, ${commands.length - at - 1} after`,
              );
            const list = add(edits, "ol");
            // Each parent may itself have been added or renamed earlier in
            // this sequence. Never substitute a later name at an earlier step.
            const prior = new Map();
            const before = ordered?.reviewBefore(link.base, commands) || [];
            const atMove = (id, quote = false) => {
              if (id === null) return "Home";
              const edit = prior.get(id);
              const rename = commands.findIndex(
                (c) => c.kind === "text" && c.id === id,
              );
              if (!edit && rename >= 0 && !isString(before[rename]))
                return "the bullet renamed below";
              const title = edit
                ? locationTitle(edit).slice(0, 48)
                : rename < 0
                  ? name(id)
                  : locationTitle({ text: before[rename] }).slice(0, 48);
              return quote ? `“${title}”` : title;
            };
            for (const [index, command] of commands.entries()) {
              const step = add(list, "li");
              if (command.kind === "complete") {
                step.append(command.completed ? "Complete " : "Reopen ");
                add(step, "bdi", atMove(command.id));
                step.ariaLabel = step.textContent;
              } else if (command.kind === "move" && command.before === null) {
                step.append("Indent ");
                add(step, "bdi", atMove(command.id));
                step.append(" under ");
                add(step, "bdi", atMove(command.to));
              } else if (
                command.kind === "move" &&
                command.before !== undefined
              ) {
                step.append("New order: ");
                add(step, "bdi", atMove(command.id));
                step.append(" then ");
                add(step, "bdi", atMove(command.before));
              } else if (command.kind === "mirror") {
                step.append("Mirror ");
                add(step, "bdi", atMove(command.sourceId, true));
                step.append(" to the end of ");
                add(step, "bdi", atMove(command.parentId, true));
              } else if (command.kind === "insert") {
                step.append("Add ");
                add(step, "bdi", conceal(command.text));
                step.append(" to the end of ");
                add(step, "bdi", atMove(command.parentId));
                prior.set(command.id, command);
              } else if (command.kind === "split" && command.firstChild) {
                step.append("Add first child under ");
                add(step, "bdi", atMove(command.sourceId));
                prior.set(command.id, command);
              } else if (command.kind === "split") {
                step.append("Split ");
                add(step, "bdi", atMove(command.sourceId));
                for (const [separator, half] of [
                  [" → ", command.leftText],
                  [" then ", command.text],
                ]) {
                  step.append(separator);
                  if (half.trim())
                    add(step, "bdi", `“${conceal(half.trim())}”`);
                  else
                    add(step, "em", half ? "Whitespace only" : "Empty bullet");
                }
                prior.set(command.id, command);
                prior.set(command.sourceId, { text: command.leftText });
              } else if (structural(command)) {
                step.append(lift ? "Outdent " : "Move ");
                add(step, "bdi", atMove(command.id));
                step.append(lift ? " after " : " to the end of ");
                add(step, "bdi", atMove(destination));
              } else {
                // An earlier insert or rename in this exact sequence survives Undo.
                const previous = prior.get(command.id)?.text ?? before[index];
                prior.set(command.id, command);
                step.append("Edit text");
                const change = add(step, "dl");
                for (const [label, text] of [
                  ["Before", previous],
                  ["After", command.text],
                ]) {
                  if (!isString(text)) continue;
                  const term = add(change, "dt", label);
                  const value = add(change, "dd");
                  if (!text) add(value, "em", "Empty bullet");
                  else {
                    value.className = "words";
                    value.dir = "auto";
                    value.textContent = conceal(text);
                    if (!text.trim()) add(term, "small", "Whitespace only");
                  }
                }
              }
            }
          }
        }
        if (copy && link.frozen && newer)
          add(
            details,
            "p",
            "After sync, compare both copies before switching. Switching clears Undo history.",
          );
        else if (link)
          add(details, "p", "Only the shared copy can sync. " + undo);
        else add(details, "p", "Opening a new copy clears Undo.");
        button(footer, "Cancel", close);
        const submit = button(
          footer,
          !copy
            ? "Open as copy"
            : link.frozen
              ? "Retry same version"
              : "Sync now",
          () => run(),
        );
        submit.className = "primary";
        if (copy) submit.setAttribute("aria-describedby", "labDisclosure");
      } catch (error) {
        if (dialog.open) fail(error);
      }
    }
    preview();
  }
}
