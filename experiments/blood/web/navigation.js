import { isString } from "./predicates.js";
import {
  plugins,
  pluginSettings,
  locked,
  showWeekStrip,
} from "./preferences.js";
import { installSpotlight } from "./spotlight.js";
import { sheet, transfer } from "./transfer.js";

export const dayKey = (date) =>
  date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
export const today = () => dayKey(new Date());
export const iso = (day) =>
  String(day).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");
export const calendarDate = (day) =>
  new Date(
    Math.floor(day / 10000),
    (Math.floor(day / 100) % 100) - 1,
    day % 100,
    12,
  );
export const longDate = (day) =>
  calendarDate(day).toLocaleDateString("en-US", { dateStyle: "full" });
export const dateTarget = (day) =>
  plugins.daily && day === today()
    ? "Today"
    : calendarDate(day).toLocaleDateString("en-US", { dateStyle: "medium" });
const monthName = (date) =>
  date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
const shift = (date, days) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
const initials = ["SMTWTFS", "MTWTFSS"];
const weekdayColumn = (date, first) => (date.getDay() + 7 - first) % 7;

export function observeLocalDay(refresh) {
  let midnight;
  const rollover = () => {
    refresh();
    clearTimeout(midnight);
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    midnight = setTimeout(rollover, next.getTime() - Date.now());
  };
  document.addEventListener("visibilitychange", rollover);
  rollover();
}

// The two editors have different histories and insertion contracts. Share
// the local calendar, never a book mutation or a navigation stack.
export function weekStrip(
  { add, button },
  strip,
  { action, icon, dayButton, weekStart },
  browse,
  showMonth,
  returnToday,
) {
  strip.id = "week";
  strip.role = "navigation";
  strip.ariaLabel = "Week calendar";
  strip.hidden = true;
  return function drawWeek(day, offset = 0) {
    const focused =
      strip.contains(document.activeElement) &&
      document.activeElement.ariaLabel;
    strip.replaceChildren();
    strip.hidden = !day || !showWeekStrip();
    if (strip.hidden) return;
    const anchor = calendarDate(day),
      first = weekStart();
    const start = shift(anchor, 7 * offset - weekdayColumn(anchor, first)),
      end = shift(start, 6);
    const month = offset ? shift(start, 3) : anchor;
    strip.dataset.weekKey = iso(dayKey(start));
    const head = add(strip, "header");
    action(head, "Previous week", "back", () =>
      drawWeek(day, offset - 1),
    ).disabled = dayKey(start) <= 10000101;
    const center = add(head, "div");
    icon(
      button(
        center,
        monthName(month),
        () => showMonth(month),
        "Open calendar for " + monthName(month),
      ),
      "down",
    );
    const short = (date) =>
      date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    add(
      center,
      "span",
      short(start) +
        "–" +
        (start.getMonth() === end.getMonth() ? end.getDate() : short(end)),
    );
    if (offset)
      button(
        center,
        "This week",
        () => drawWeek(day),
        "Back to the current week",
      );
    else if (returnToday && day !== today())
      button(center, "Today", returnToday);
    action(head, "Next week", "back", () =>
      drawWeek(day, offset + 1),
    ).disabled = dayKey(end) >= 99991231;
    const days = add(strip, "div");
    for (let i = 0; i < 7; i++)
      dayButton(days, shift(start, i), initials[first][i], browse);
    if (focused) {
      const same = [...strip.querySelectorAll("button:enabled")].find(
        (el) => el.ariaLabel === focused,
      );
      (
        same ||
        strip.querySelector("[aria-pressed=true]") ||
        center.firstElementChild
      ).focus({ preventScroll: true });
    }
  };
}

export function emptyDate({ add }, placeholder) {
  placeholder.id = "emptyDay";
  placeholder.dataset.streamItem = "placeholder";
  placeholder.hidden = true;
  const title = add(placeholder, "h2");
  const badge = document.createElement("time");
  badge.textContent = "Today";
  badge.dataset.dailyToday = "";
  const entry = add(add(placeholder, "div"), "textarea");
  entry.rows = 1;
  entry.dir = "auto";
  function label(day, hasTitle = false) {
    const current = day === today();
    if (current && !hasTitle) {
      badge.dataset.dailyDate = badge.dateTime = iso(day);
      title.after(badge);
    } else badge.remove();
    title.hidden = hasTitle;
    title.textContent = longDate(day);
    entry.ariaLabel = "Write something for " + title.textContent;
    entry.placeholder = current
      ? "What’s on your mind today?"
      : "Write something…";
    placeholder.dataset.section = entry.dataset.streamEntry = iso(day);
  }
  return { entry, label };
}

export function dateBadge(badge, key, renamed) {
  const current = key === today();
  const short = calendarDate(key).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  badge.toggleAttribute("data-daily-today", current);
  badge.textContent = current
    ? renamed
      ? "Today · " + short
      : "Today"
    : short;
}

// Recovery can reopen a retired lab copy without ?lab, and dismissing its
// reminder leaves a null marker in storage.
export function labCopy() {
  const params = new URLSearchParams(location.search),
    copy = params.get("copy");
  if (params.has("lab")) return true;
  if (!copy) return false;
  try {
    const prefix = "dotflowy:pilot:lab:recovery:";
    return (
      localStorage.getItem(prefix + copy) !== null ||
      localStorage.getItem(prefix + "from:" + copy) !== null ||
      JSON.parse(localStorage.getItem("dotflowy:pilot:lab:current"))?.copy ===
        copy ||
      Object.keys(localStorage).some(
        (key) =>
          key.startsWith(prefix) &&
          JSON.parse(localStorage.getItem(key))?.previous === copy,
      )
    );
  } catch {
    return true;
  }
}

export function trustedActivation(event) {
  return (
    event.isTrusted &&
    event.eventPhase &&
    (event.type === "click" ||
      (event.type === "keydown" &&
        event.key === "Enter" &&
        !event.repeat &&
        !event.isComposing &&
        event.keyCode !== 229))
  );
}
export function pageScope(id, markdown = false) {
  return id < 0
    ? "No bullets on this date"
    : (id ? "This page" : "Entire outline") +
        (markdown ? ", including hidden bullets" : "");
}

const markdownIcon =
  '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7.5 14.5C7.5 11.2 7.5 9.55 8.53 8.53S11.2 7.5 14.5 7.5S19.45 7.5 20.47 8.53S21.5 11.2 21.5 14.5S21.5 19.45 20.47 20.47S17.8 21.5 14.5 21.5S9.55 21.5 8.53 20.47S7.5 17.8 7.5 14.5Z M7.5 16.5C6.1 16.5 5.41 16.5 4.84 16.3C3.84 15.95 3.05 15.16 2.7 14.16C2.5 13.59 2.5 12.9 2.5 11.5V9.5C2.5 6.2 2.5 4.55 3.53 3.53S6.2 2.5 9.5 2.5H11.5C12.9 2.5 13.59 2.5 14.16 2.7C15.16 3.05 15.95 3.84 16.3 4.84C16.5 5.41 16.5 6.1 16.5 7.5"/></svg>';

// The page and row menus share the same label and scope description.
// Keep the accessible name fixed while the scope sits beneath it.
export function markdownItem(host, parent, { description, id, click }) {
  const { add, button } = host;
  const item = button(parent, "Copy as Markdown", click);
  const scope = add(item, "small", description);
  scope.id = id;
  const label = add(item, "span");
  label.append(item.firstChild, scope);
  item.setAttribute("aria-label", "Copy as Markdown");
  item.setAttribute("aria-describedby", id);
  // Hugeicons Free Copy01.
  item.insertAdjacentHTML("afterbegin", markdownIcon);
  return { item, scope };
}

// More and Find copy the whole page. The selection sheet and row menu pass
// keys. Locks prevent edits, not reads. Negative routes are uncreated Daily pages.
export function markdownAction(
  w,
  book,
  more,
  { add, button, storage, busy },
  page,
  notify,
) {
  const excluded = () =>
    storage.ordered ||
    labCopy() ||
    new URLSearchParams(location.search).has("sync");
  if (!w.blood_ios_markdown || excluded()) return;
  const { item, scope } = markdownItem({ add, button }, more, {
    description: "",
    id: "markdownScope",
    click: (event) => copy(event, more),
  });
  async function copy(event, owner, selection) {
    if (
      !trustedActivation(event) ||
      item.disabled ||
      excluded() ||
      (!selection && owner.hasAttribute("data-bullet"))
    )
      return;
    const report = selection?.notify ?? notify;
    if (busy()) return report("Finish editing or selecting bullets first.");
    if (document.documentElement.classList.contains("scribble"))
      return report("Turn off Scribble to copy as Markdown.");
    const id = page();
    if (id < 0) return report("Nothing to copy on this date.");
    const encode = selection
      ? (out, size) =>
          w.blood_ios_selected_markdown(
            book,
            selection.ptr,
            selection.count,
            out,
            size,
          )
      : (out, size) => w.blood_ios_markdown(book, id, out, size);
    const smaller = selection
      ? (selection.smaller ?? "Select fewer bullets.")
      : "Try a smaller page.";
    let text;
    try {
      const size = encode(0, 0) >>> 0;
      if (!size || size > 8 * 1024 * 1024)
        return report("Nothing copied. " + smaller);
      const ptr = w.blood_alloc(size, 16);
      if (!ptr) return report("Not enough memory. " + smaller);
      try {
        if (encode(ptr, size) !== size)
          return report("Couldn’t prepare Markdown. Nothing copied.");
        text = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(new Uint8Array(w.memory.buffer, ptr, size));
      } finally {
        w.blood_free(ptr, size);
      }
    } catch {
      return report("Couldn’t prepare Markdown. Nothing copied.");
    }
    if (!selection) item.disabled = true;
    report("");
    const clipboard = navigator.clipboard;
    const saved = selection && storage.checkRevision(selection.revision);
    try {
      // As with note links, start the write inside WebKit's trusted gesture,
      // but never release a stale or canceled selection to the clipboard.
      if (selection && clipboard?.write && window.ClipboardItem) {
        const data = saved.then(() => {
          if (!selection.current()) throw Error("Selection changed");
          return new Blob([text], { type: "text/plain" });
        });
        data.catch(() => {}); // The browser can reject the write before reading data.
        await Promise.all([
          data,
          clipboard.write([new ClipboardItem({ "text/plain": data })]),
        ]);
      } else {
        if (selection) {
          await saved;
          if (!selection.current()) return;
        }
        await clipboard.writeText(text);
      }
      if (!selection || selection.current())
        report(
          selection
            ? (selection.success ?? "Copied")
            : id
              ? "Page copied as Markdown"
              : "Outline copied as Markdown",
          true,
        );
    } catch {
      // A permission prompt can outlive its page, selection or privacy mode.
      if (selection) {
        try {
          await saved;
          await storage.checkRevision(selection.revision);
        } catch (error) {
          return report("Nothing copied. " + error.message);
        }
        if (!selection.current()) return;
      } else if (
        page() !== id ||
        busy() ||
        excluded() ||
        document.querySelector("dialog[open],html.scribble")
      )
        return report("Nothing copied. Try Copy as Markdown again.");
      const { dialog, copy, details, footer, cancel } = sheet(
        { add, button },
        "Copy Markdown manually",
      );
      add(
        details,
        "p",
        matchMedia("(pointer:coarse)").matches
          ? "The browser blocked automatic copying. Touch and hold the selected text, then choose Copy."
          : "The browser blocked automatic copying. Press Ctrl+C or ⌘C to copy the selected text.",
      );
      const preview = add(copy, "textarea");
      preview.ariaLabel = "Markdown";
      preview.readOnly = true;
      preview.value = text;
      const select = () => {
        preview.focus({ preventScroll: true });
        preview.select();
      };
      button(footer, "Select all", select);
      cancel.textContent = cancel.ariaLabel = "Done";
      cancel.className = "primary";
      footer.append(cancel);
      const privacy = () => {
        if (document.documentElement.classList.contains("scribble"))
          dialog.close();
      };
      addEventListener("storage", privacy);
      dialog.addEventListener(
        "close",
        () => removeEventListener("storage", privacy),
        { once: true },
      );
      dialog.showModal();
      select();
    } finally {
      if (!selection) item.disabled = false;
    }
  }
  more.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return;
    scope.textContent = pageScope(page(), true);
  });
  return { item, copy };
}

// Browsing changes the saved book, but never uses an authoring command. Hold
// the invoking dialog open for the revision check. Each opening owns its intent.
export function foldActions(
  w,
  book,
  more,
  { button, storage, busy },
  page,
  notify,
  resume,
  refresh,
) {
  if (!w.blood_ios_fold_view || storage.readonly) return;
  const tree = document.querySelector("#tree");
  const excluded = () =>
    storage.ordered ||
    labCopy() ||
    new URLSearchParams(location.search).has("sync");
  let opening, parked;
  // Only a direct Expand can resume a selection hidden by Collapse. New edits,
  // a different page or moving focus in the tree supersede that selection.
  tree.addEventListener("focusin", () => (parked = null));
  more.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return;
    opening = { dialog: more, id: page(), revision: storage.edits };
    for (const item of items) {
      item.hidden = busy() || excluded();
      item.ariaDescription = pageScope(opening.id);
    }
  });
  async function fold(
    event,
    collapsed,
    intent = opening,
    current = () => intent === opening,
  ) {
    if (!trustedActivation(event) || !intent || intent.pending || excluded())
      return;
    const { dialog, id, revision } = intent;
    if (!dialog.open || dialog.hasAttribute("data-bullet") || !current())
      return;
    function refuse(message) {
      dialog.close();
      resume();
      notify(message);
    }
    if (id < 0) return refuse("No bullets on this date.");
    if (tree.hasAttribute("data-filtered"))
      return refuse("Clear the outline filter first.");
    let problem;
    const cancel = () => (intent.pending = null);
    intent.pending = cancel;
    dialog.addEventListener("beforetoggle", cancel, { once: true });
    try {
      await storage.checkRevision(
        revision,
        "The saved outline changed. Reload before changing this view.",
      );
    } catch (error) {
      problem = error.message;
    }
    dialog.removeEventListener("beforetoggle", cancel);
    if (intent.pending !== cancel) return;
    intent.pending = null;
    if (
      !dialog.isConnected ||
      !dialog.open ||
      dialog.hasAttribute("data-bullet") ||
      !current()
    )
      return;
    if (problem) return refuse(problem);
    if (
      busy() ||
      storage.stale ||
      excluded() ||
      page() !== id ||
      storage.edits !== revision ||
      tree.hidden ||
      Number(tree.dataset.root) !== id ||
      tree.hasAttribute("data-filtered")
    )
      return refuse("The view changed. Try again.");
    const result = w.blood_ios_fold_view(book, id, collapsed);
    if (!result) return refuse("Couldn’t change this view.");
    dialog.close();
    if (result > 1) storage.save();
    const prior =
      parked?.id === id && parked.revision === revision
        ? parked.selection
        : null;
    const hidden = refresh(collapsed, result > 1, prior);
    parked = hidden ? { id, revision: storage.edits, selection: hidden } : null;
    if (result === 1)
      notify(collapsed ? "Already collapsed" : "Already expanded", true);
    else notify("");
  }
  // Hugeicons Free ArrowShrink and ArrowExpand, as in View options.
  const items = [true, false].map((collapsed) => {
    const item = button(
      more,
      collapsed ? "Collapse all" : "Expand all",
      (event) => fold(event, collapsed),
    );
    item.dataset.foldView = "";
    const path = collapsed
      ? "M14.23 17.99C14.22 17.24 13.7 14.76 14.23 14.23C14.76 13.71 17.24 14.22 17.99 14.24M21 21L14.61 14.61M9.77 17.99C9.78 17.24 10.3 14.76 9.77 14.23C9.24 13.71 6.76 14.22 6.01 14.24M3 21L9.38 14.61M6.01 9.76C6.76 9.77 9.24 10.28 9.77 9.76C10.29 9.23 9.77 6.75 9.76 6M9.38 9.37L3 3M17.99 9.76C17.24 9.77 14.76 10.28 14.23 9.76C13.71 9.23 14.23 6.75 14.24 6M14.62 9.37L21 3"
      : "M8 3.1S4.03 2.74 3.39 3.39C2.74 4.03 3.1 8 3.1 8M8 20.9S4.03 21.26 3.39 20.61C2.74 19.97 3.1 16 3.1 16M16 3.1S19.97 2.74 20.61 3.39C21.26 4.03 20.9 8 20.9 8M16 20.9S19.97 21.26 20.61 20.61C21.26 19.97 20.9 16 20.9 16M14.01 10L20.06 3.95M10 14L3.64 20.38M10 10L3.85 3.86M13.98 14L20.53 20.5";
    item.insertAdjacentHTML(
      "afterbegin",
      `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>`,
    );
    return item;
  });
  return { items, fold };
}

export function markdownNotice(toast, timer, message, success) {
  clearTimeout(timer);
  toast.hidden = !message;
  if (!message) return;
  const label = document.createElement("span");
  label.className = "markdownNotice";
  label.textContent = message;
  const mark = document.createElement("b");
  mark.ariaHidden = "true";
  mark.textContent = success ? "✓" : "!";
  toast.replaceChildren(mark, label);
  return setTimeout(() => (toast.hidden = true), success ? 2600 : 6500);
}

export function copyDraft(button, container, draft, notify) {
  function masked(event) {
    if (!document.documentElement.classList.contains("scribble")) return false;
    event?.preventDefault();
    notify("Turn off Scribble to copy this text.");
    return true;
  }
  draft.addEventListener("copy", masked);
  draft.addEventListener("cut", masked);
  const copy = button(container, "Copy text", async () => {
    if (masked()) return;
    const value = draft.value;
    const live = () => draft.value === value && copy.getClientRects().length;
    try {
      await navigator.clipboard.writeText(value);
      if (!live()) return;
      copy.textContent = copy.ariaLabel = "Copied";
      notify("");
    } catch {
      if (!live() || masked()) return;
      draft.focus({ preventScroll: true });
      draft.select();
      notify(
        "Clipboard unavailable. Text selected — choose Copy or press Ctrl/Cmd+C.",
      );
    }
  });
  return copy;
}

export function draftRecovery({ add, button }, dialog, draft, feedback) {
  draft.placeholder = "Capture a thought…";
  const hint = add(dialog, "small", "Drafts last until you close this tab.");
  const copy = copyDraft(button, dialog, draft, (message) => {
    if (message) feedback.textContent = message;
  });
  return (waiting, offerCopy = false) => {
    const empty = !draft.value.trim();
    hint.hidden = !!feedback.textContent;
    hint.style.visibility = empty ? "hidden" : "";
    copy.hidden =
      waiting || (offerCopy ? !draft.value : empty || !feedback.textContent);
    copy.textContent = copy.ariaLabel = "Copy text";
  };
}

export function sheetDismissal(el, dismiss) {
  el.addEventListener("click", (e) => {
    if (e.target !== el) return;
    const box = el.getBoundingClientRect();
    if (
      e.clientX < box.left ||
      e.clientX > box.right ||
      e.clientY < box.top ||
      e.clientY > box.bottom
    )
      dismiss();
  });
  let touch;
  el.addEventListener(
    "touchstart",
    (e) => {
      touch =
        e.touches.length === 1 &&
        (e.target === el || e.target.closest("header")) &&
        !e.target.matches("input") &&
        e.touches[0];
    },
    { passive: true },
  );
  el.addEventListener(
    "touchend",
    (e) => {
      if (touch && e.changedTouches[0].clientY - touch.clientY > 70) {
        e.preventDefault();
        dismiss();
      }
      touch = null;
    },
    { passive: false },
  );
}

// View state is keyed by stable IDs, never by mounted DOM or preorder indices.
// Search, scope, capture, and edit history all use the same live Blood book.
export function navigation(w, book, host) {
  const { add, button, row, rows, root, storage, write, out } = host;
  const $ = (selector) => document.querySelector(selector);
  const main = $("main"),
    header = $("main>header"),
    modes = $("#modes");
  const home = $("h1"),
    status = $("#status");
  const original = $("#localStrip > a");
  if (original) {
    home.textContent = "Restored copy";
    original.before(add($("#localStrip"), "strong", home.textContent));
  } else home.textContent = "Home";
  document.body.classList.add("navigator");
  visualViewport?.addEventListener("resize", () => {
    document.body.classList.toggle(
      "keyboard",
      innerHeight - visualViewport.height > 90 && visualViewport.scale === 1,
    );
  });
  const name = (id) => (id ? row(id)?.value || "Untitled" : "Home");
  // Protection is part of the book, independent of the calendar UI.
  const hasCalendar = !!(
    w.blood_ios_day &&
    w.blood_ios_day_key &&
    w.blood_ios_capture_day
  );
  let daily = hasCalendar && plugins.daily;
  const TODAY = -1; // A destination intent, never a persisted Blood ID.
  const picker = linkPicker(w, book, host, out, name);
  const { icon, action, monthGrid, suggest, describeOption, pickDate } = picker;
  const dayOf = (id) => (hasCalendar && id ? w.blood_ios_day_key(book, id) : 0);
  const isGroup = (key) => key !== 0 && (key < 10000000 || key >= 100000000);
  function parseDay(query) {
    const word = query.toLowerCase();
    if (["yesterday", "today", "tomorrow"].includes(word)) {
      const date = new Date();
      date.setDate(
        date.getDate() + (word === "today" ? 0 : word === "tomorrow" ? 1 : -1),
      );
      return dayKey(date);
    }
    const numeric = /^(\d{4})-(\d\d)-(\d\d)$/.exec(query);
    const prose = /^([a-z]+) (\d{1,2}),? (\d{4})$/.exec(word);
    let key;
    if (numeric) key = +numeric[1] * 10000 + +numeric[2] * 100 + +numeric[3];
    else if (prose) {
      const names =
        "january february march april may june july august september october november december".split(
          " ",
        );
      const month = names.findIndex(
        (m) => m === prose[1] || m.slice(0, 3) === prose[1],
      );
      if (month < 0) return;
      key = +prose[3] * 10000 + (month + 1) * 100 + +prose[2];
    }
    if (key >= 10000000 && dayKey(calendarDate(key)) === key) return key;
  }
  // Negative routes are calendar pages, never IDs passed into the editor.
  // Viewing one does not allocate a single node, even for today's date.
  let emptyDay = 0;
  const currentRoute = () => (emptyDay ? -emptyDay : root());
  const lookup = (day) => w.blood_ios_day(book, day, 0);
  function openDay(day, focus = false, search = null) {
    if (!daily || !day || host.busy()) return;
    const id = lookup(day);
    if ((id || -day) !== currentRoute() || search) zoom(id || -day, search);
    if (!focus) return;
    if (!id) return entry.focus();
    const parent = row(id);
    if (parent.end === parent.index + 1) return plus.focus();
    let last = rows()[parent.end - 1];
    while (last.parent !== id) last = row(last.parent);
    host.focusEntry(last.id, last.raw.length);
  }
  const key = "dotflowy:pilot:" + storage.key + ":";
  function ids(group) {
    try {
      return JSON.parse(localStorage.getItem(key + group) || "[]").filter(
        (id) => Number.isInteger(id) && row(id),
      );
    } catch {
      return [];
    }
  }
  function store(group, values) {
    try {
      localStorage.setItem(key + group, JSON.stringify(values));
      return true;
    } catch {
      status.textContent = "Could not save " + group + " on this device.";
      return false;
    }
  }
  function sheet(id, label) {
    const el = add(document.body, "dialog");
    el.id = id;
    el.className = "sheet";
    el.ariaLabel = label;
    sheetDismissal(el, () => {
      if (id === "capture" && draft.value.trim()) save(false);
      else if (id === "plugins") settingsActions.dismiss();
      else el.close();
    });
    if (id !== "more") el.addEventListener("close", host.restoreCaret);
    return el;
  }
  function ancestors(id) {
    const trail = [];
    for (let at = row(id)?.parent; at; at = row(at)?.parent) trail.push(at);
    return [0, ...trail.reverse()];
  }
  const path = (id) => ancestors(id).map(name).join("  ›  ");
  const places = new Map();
  let searchReturn,
    priorFocus = false;
  const hash = (id) =>
    location.pathname +
    location.search +
    (id < 0 ? "#date-" + iso(-id) : id ? "#node-" + id : "");
  function routeId() {
    const day = daily && /^#date-(\d{4}-\d\d-\d\d)$/.exec(location.hash)?.[1];
    if (day && parseDay(day)) return -parseDay(day);
    return Number(/^#node-(\d+)$/.exec(location.hash)?.[1] || 0);
  }
  history.scrollRestoration = "manual";
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!$("dialog[open]"))
        priorFocus =
          document.activeElement === $("#note") && !!e.target.closest("button");
    },
    true,
  );
  function remember() {
    if (emptyDay) return null;
    const place = host.positionInView();
    place.focused ||= priorFocus;
    places.set(root(), place);
    priorFocus = false;
    return place;
  }
  function display(id, place) {
    if (id < 0) id = lookup(-id) || id;
    emptyDay = id < 0 ? -id : 0;
    host.displayBranch(emptyDay ? 0 : id, place);
    if (place) spotlight.cancel();
    else spotlight.start();
    if (place?.source) {
      // Touch doesn't focus the editor, so its caret anchor won't compensate
      // when newly mounted rows above the source wrap after the first layout.
      const line = row(place.id)?.line;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (line?.isConnected && host.active() === place.id)
            line.scrollIntoView({ block: "nearest" });
        }),
      );
    }
  }
  function zoom(id, search = null, returning = false, backlink = null) {
    if (host.busy() || (id > 0 && !row(id))) return;
    const place = remember();
    const target = backlink ? root() : null;
    history.replaceState(
      {
        place,
        searchReturn,
        find: search,
        backlink,
        backlinkTarget: history.state?.backlinkTarget,
      },
      "",
      hash(currentRoute()),
    );
    searchReturn = search?.query ? search : null;
    // A source is always a direct child of its context. Mount it even if
    // the parent is folded or the row would be outside the virtual window.
    const destination = backlink
      ? {
          source: true,
          id: backlink.id,
          first: backlink.id,
          delta: -main.clientHeight / 3,
          a: 0,
          b: 0,
          focused: backlink.keyboard,
        }
      : returning
        ? places.get(id)
        : null;
    history.pushState(
      { place: destination, searchReturn, backlinkTarget: target },
      "",
      hash(id),
    );
    status.textContent = "";
    display(id, destination);
    if (backlink) {
      const line = row(backlink.id).line;
      line.classList.add("backlinkHit");
      const reduced = matchMedia("(prefers-reduced-motion:reduce)").matches;
      setTimeout(
        () => line.classList.remove("backlinkHit"),
        reduced ? 500 : 900,
      );
    }
    if (id > 0)
      store(
        "recents",
        [id, ...ids("recents").filter((other) => other !== id)].slice(0, 10),
      );
  }
  function missing() {
    if (daily && history.state?.day && !lookup(history.state.day)) {
      emptyDay = history.state.day;
      history.replaceState({ searchReturn }, "", hash(-emptyDay));
      return;
    }
    searchReturn = null;
    history.replaceState(null, "", hash(0));
    status.textContent = "That node is no longer here. Showing Home.";
  }
  function navigate(state) {
    for (const dialog of document.querySelectorAll("dialog[open]"))
      dialog.close();
    searchReturn = state?.searchReturn;
    status.textContent = "";
    const id = routeId();
    if (!daily && location.hash.startsWith("#date-"))
      history.replaceState(null, "", hash(0));
    display(id, state?.place || places.get(id));
    if (state?.find) {
      history.replaceState({ ...state, find: null }, "", location.href);
      openFind(state.find);
    } else if (state?.backlink) {
      // Forward can revisit the source, so its Back button still needs this list.
      openBacklinks(state.backlink);
    }
  }
  addEventListener("popstate", (e) => {
    remember();
    if (host.busy() && document.activeElement === $("#note")) $("#note").blur();
    navigate(e.state);
  });

  header.replaceChildren();
  const trail = add(header, "div"),
    actions = add(header, "div");
  trail.id = "trail";
  actions.id = "actions";
  trail.role = "navigation";
  trail.ariaLabel = "Breadcrumb";
  const ancestorsMenu = sheet("ancestors", "Ancestors");
  const more = sheet("more", "More");
  icon(button(more, "Quick add", openQuick), "add").className = "phone";
  const bookmark = action(actions, "Bookmark", "bookmark", () => {
    const current = ids("bookmarks"),
      id = root();
    if (
      store(
        "bookmarks",
        current.includes(id)
          ? current.filter((i) => i !== id)
          : [id, ...current],
      )
    )
      updateBookmark();
  });
  function updateBookmark() {
    bookmark.hidden = !root();
    const saved = ids("bookmarks").includes(root());
    bookmark.ariaPressed = String(saved);
    bookmark.title = bookmark.ariaLabel = saved
      ? "Remove bookmark"
      : "Bookmark";
  }
  addEventListener("storage", updateBookmark);
  let dateIcon, chooseDate;
  if (hasCalendar) {
    dateIcon = action(actions, "Today's daily note", "calendar", () =>
      openDay(today(), true),
    );
    dateIcon.id = "today";
    dateIcon.title = "Today";
    const choose = sheet("datePicker", "Go to date");
    const head = add(choose, "header");
    add(head, "strong", "Go to date");
    action(head, "Close", "close", () => choose.close());
    const date = add(choose, "input");
    Object.assign(date, {
      type: "date",
      min: "1000-01-01",
      max: "9999-12-31",
      required: true,
      ariaLabel: "Date",
    });
    const foot = add(choose, "footer");
    button(foot, "Today", () => {
      choose.close();
      openDay(today(), true);
    });
    const go = button(foot, "Open date", () => {
      if (!date.reportValidity()) return;
      choose.close();
      openDay(parseDay(date.value));
    });
    date.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        go.click();
      }
    };
    chooseDate = button(more, "Go to date", () => {
      const day = emptyDay || dayOf(root());
      date.value = iso(day && !isGroup(day) ? day : today());
      choose.showModal();
      date.focus();
    });
    dateIcon.hidden = chooseDate.hidden = !daily;
  }
  action(actions, "Find", "find", () => openFind()).title =
    "Find (⌘K / Ctrl+K)";
  const quick = action(actions, "Quick add", "add", openQuick);
  quick.className = "desktop";
  quick.title = "Quick add (Q)";
  const copyPage = button(more, "Copy note link", () => copyLink(root()));
  function notify(message, success) {
    toastTimer = markdownNotice(toast, toastTimer, message, success);
  }
  const markdown = markdownAction(
    w,
    book,
    more,
    host,
    currentRoute,
    notify,
  )?.item;
  let resumeEditor;
  function resume() {
    if (resumeEditor && !host.busy() && !emptyDay) {
      // More already closed. Its queued close event must not put the old
      // selection back after the next keystroke.
      more.removeEventListener("close", host.restoreCaret);
      $("#note").focus({ preventScroll: true });
      host.restoreCaret();
    }
  }
  markdown?.addEventListener("click", resume);
  if (markdown)
    foldActions(
      w,
      book,
      more,
      host,
      currentRoute,
      notify,
      resume,
      (collapsed, changed, prior) => {
        if (!changed) {
          resume();
          return prior;
        }
        const place = prior || {
          ...host.positionInView(),
          focused: !!resumeEditor,
        };
        let target = row(place.id);
        // The pilot pins its live editor even outside the virtual window. Switch
        // to the visible parent before drawing or it will pin a folded child.
        if (collapsed && target.id !== root())
          while (target.parent && target.parent !== root())
            target = row(target.parent);
        const hidden = target.id !== place.id;
        host.readRows();
        host.displayBranch(
          root(),
          hidden
            ? {
                ...place,
                id: target.id,
                a: 0,
                b: 0,
                focused: false,
                reverse: false,
              }
            : place,
        );
        if (hidden) moreButton.focus({ preventScroll: true });
        else if (place.focused) $("#note").scrollIntoView({ block: "nearest" });
        return hidden ? place : null;
      },
    );
  const moreButton = action(actions, "More", "more", (event) => {
    more.addEventListener("close", host.restoreCaret, { once: true });
    resumeEditor = event.detail && priorFocus;
    if (markdown) markdown.hidden = host.busy();
    copyPage.hidden = !root();
    copyPage.disabled = storage.stale || host.busy();
    pluginButton.disabled = host.busy();
    recovery.disabled = host.busy();
    for (const item of more.querySelectorAll("[data-history]"))
      item.disabled = $(`nav [title="${item.dataset.history}"]`).disabled;
    more.style.setProperty(
      "--right",
      Math.max(8, innerWidth - actions.getBoundingClientRect().right) + "px",
    );
    more.showModal();
  });
  for (const label of ["Undo", "Redo"]) {
    const item = button(more, label, () =>
      host.structure(label === "Undo" ? 9 : 10),
    );
    item.dataset.history = label;
  }
  transfer(w, book, host, more);
  const settings = sheet("plugins", "Plugins");
  function notice(id) {
    if (id === "focus") return host.focusNotice();
    if (id === "daily" && emptyDay)
      return entry.value
        ? {
            blocked:
              "Save or clear the text on this date before turning this off.",
          }
        : { hint: "Turning this off returns you to Home." };
    return {};
  }
  function changed(id) {
    if (id === "weekStrip") return drawWeek(emptyDay || dayOf(root()));
    if (id === "daily" && hasCalendar) {
      daily = plugins.daily;
      dateIcon.hidden = chooseDate.hidden = !daily;
      if (!daily && emptyDay) {
        history.replaceState({ searchReturn }, "", hash(0));
        display(0, places.get(0));
        return;
      }
      drawWeek(dayOf(root()));
      for (const line of main.querySelectorAll("#tree .line"))
        decorateDay(line, +line.dataset.id);
      calendarLabels();
    }
    host.updatePlugins(id);
  }
  const settingsActions = pluginSettings(
    settings,
    host,
    notice,
    changed,
    (id) => id !== "daily" || hasCalendar,
  );
  const pluginButton = button(more, "Plugins", () => {
    const editing = priorFocus;
    settings.addEventListener(
      "close",
      () => {
        // A dialog's close event is queued. Don't steal a newer input's focus.
        if (
          $("dialog[open]") ||
          ![document.body, moreButton].includes(document.activeElement)
        )
          return;
        if (editing && !emptyDay) {
          $("#note").focus({ preventScroll: true });
          host.restoreCaret();
        } else moreButton.focus({ preventScroll: true });
      },
      { once: true },
    );
    settingsActions.open();
  });
  pluginButton.ariaHasPopup = "dialog";
  modes.firstElementChild.ariaLabel = "Scribble";
  const recovery = $("#localStrip>button");
  more.append(modes, recovery, $("details"));
  const spotlight = installSpotlight(modes, button, host.busy, resume);
  more.addEventListener(
    "click",
    (e) => {
      if (e.target.closest("button:not([data-fold-view])")) more.close();
    },
    true,
  );
  const tools = sheet("rowTools", "Node actions");
  tools.addEventListener(
    "click",
    (e) => {
      if (e.target.closest("button")) tools.close();
    },
    true,
  );
  function updateBadge(badge, key, id) {
    dateBadge(badge, key, root() === id && name(id) !== badge.title);
  }
  function calendarLabels() {
    if (!daily) return;
    const now = today();
    dateIcon.dataset.day = now % 100;
    if (emptyDay) labelEntry();
    for (const badge of main.querySelectorAll("#tree [data-daily-date]")) {
      updateBadge(
        badge,
        parseDay(badge.dateTime),
        +badge.parentElement.dataset.id,
      );
    }
    for (const line of main.querySelectorAll("[data-entry-date]"))
      line.toggleAttribute("data-today-entry", +line.dataset.entryDate === now);
  }
  if (hasCalendar) observeLocalDay(calendarLabels);
  function decorateDay(line, id) {
    line.querySelector("time")?.remove();
    delete line.dataset.entryDate;
    delete line.dataset.todayEntry;
    if (!daily) return;
    const key = dayOf(id);
    if (key && !isGroup(key)) {
      const badge = add(line, "time");
      badge.dataset.dailyDate = badge.dateTime = iso(key);
      line.querySelector(".rowMenu")?.before(badge);
      badge.title = longDate(key);
      badge.ariaLabel = badge.title;
      updateBadge(badge, key, id);
    } else if (row(id).parent) {
      const parent = dayOf(row(id).parent);
      if (parent && !isGroup(parent)) {
        line.dataset.entryDate = parent;
        line.toggleAttribute("data-today-entry", parent === today());
      }
    }
  }
  function rowActions(line, id) {
    if (isGroup(dayOf(id))) {
      const lock = icon(add(line, "span"), "lock");
      lock.className = "dailyLock";
      lock.role = "img";
      lock.ariaLabel = lock.title = "Protected Daily scaffold";
    } else decorateDay(line, id);
    const open = (e) => {
      if (host.busy()) return;
      host.drawTools(id);
      const rect = trigger.getBoundingClientRect();
      const atPointer = e?.type === "contextmenu";
      const right = atPointer
        ? innerWidth - e.clientX - 270
        : innerWidth - rect.right;
      tools.style.setProperty("--right", Math.max(8, right) + "px");
      tools.style.setProperty(
        "--y",
        Math.max(
          8,
          Math.min(atPointer ? e.clientY : rect.bottom, innerHeight - 300),
        ) + "px",
      );
      trigger.ariaExpanded = "true";
      tools.addEventListener("close", () => (trigger.ariaExpanded = "false"), {
        once: true,
      });
      tools.showModal();
    };
    const trigger = action(line, "Node actions: " + name(id), "more", open);
    trigger.className = "rowMenu";
    trigger.title = "Node actions";
    trigger.ariaHasPopup = "dialog";
    if (id === root() && sources.length) line.append(backlinkBar);
    line.oncontextmenu = (e) => {
      if (e.pointerType === "touch" || host.busy() || host.hasTextSelection())
        return;
      e.preventDefault();
      open(e);
    };
  }

  // Only the zoomed title owns a reverse lookup. Remounting a windowed
  // title reuses its results; the dialog reads fresh labels when opened.
  const backlinkBar = document.createElement("div");
  backlinkBar.id = "backlinkBar";
  const backlinkButton = icon(
    button(backlinkBar, "", () => openBacklinks()),
    "link",
  );
  backlinkButton.ariaHasPopup = "dialog";
  const backlinkLabel = add(backlinkButton, "span");
  let sources = [],
    pendingLinks;
  function refreshBacklinks() {
    clearTimeout(pendingLinks);
    pendingLinks = null;
    const id = root();
    sources = [];
    if (id && w.blood_ios_backlinks) {
      // Blood unifies explicit links and date mentions, once per source.
      const capacity = rows().length,
        ptr = w.blood_alloc(capacity * 4, 16);
      if (ptr) {
        try {
          const count = w.blood_ios_backlinks(book, id, ptr, capacity);
          sources = new Int32Array(w.memory.buffer, ptr, count).slice();
        } finally {
          w.blood_free(ptr, capacity * 4);
        }
      } else status.textContent = "Not enough memory to load backlinks.";
    }
    if (!sources.length) {
      backlinkBar.remove();
      return;
    }
    backlinkButton.ariaLabel =
      backlinkLabel.textContent = `${sources.length.toLocaleString()} backlink${sources.length === 1 ? "" : "s"}`;
    row(id).line?.append(backlinkBar);
  }
  function linksEdited(before, after) {
    if (
      !root() ||
      host.active() === root() ||
      !(before.includes("[[") || after.includes("[["))
    )
      return;
    clearTimeout(pendingLinks);
    pendingLinks = setTimeout(refreshBacklinks, 450);
  }
  function openBacklinks(state) {
    if (host.busy()) return;
    if (pendingLinks) refreshBacklinks();
    if (!sources.length) return;
    const dialog = sheet("backlinks", "Backlinks");
    const header = add(dialog, "header");
    add(header, "h2", backlinkLabel.textContent);
    action(header, "Close", "close", () => dialog.close());
    const day = dayOf(root());
    add(
      dialog,
      "p",
      day && !isGroup(day)
        ? "Notes that link here or mention this date."
        : "Notes that link here.",
    );
    const list = add(dialog, "ul"),
      footer = add(dialog, "footer");
    list.onscroll = () =>
      list.toggleAttribute("data-scrolled", list.scrollTop > 0);
    const pageSize = 30;
    const older = button(footer, "Previous", () => show(start - pageSize));
    const range = add(footer, "small");
    range.role = "status";
    const newer = button(footer, "Next", () => show(start + pageSize));
    footer.hidden = sources.length <= pageSize;
    let start;
    function show(index, selected = index) {
      start = index;
      const end = Math.min(start + pageSize, sources.length);
      older.disabled = !start;
      newer.disabled = end === sources.length;
      range.textContent = `${start + 1}–${end} of ${sources.length}`;
      list.replaceChildren();
      for (const id of sources.subarray(start, end)) {
        const source = row(id);
        const jump = button(add(list, "li"), "", (e) => {
          const scroll = list.scrollTop;
          dialog.close();
          zoom(source.parent, null, false, {
            id,
            scroll,
            keyboard: e.detail === 0,
          });
        });
        jump.removeAttribute("aria-label");
        const text = add(jump, "span");
        text.className = "words";
        text.dir = "auto";
        // Use the same flattened chips, hidden fences and masked spoilers as slides.
        const parts = host.preview(source.raw, true).children;
        text.textContent =
          Array.from(parts, (el) =>
            el.matches(".fold,.marker,.chip,.pen")
              ? ""
              : (el.dataset.label ?? el.textContent),
          )
            .join("")
            .trim() || "Untitled";
        const crumbs = add(jump, "small");
        const chain = ancestors(id).slice(1);
        if (!chain.length) crumbs.textContent = "Home";
        if (chain.length > 1) {
          add(crumbs, "span", name(chain[0])).className = "words";
          crumbs.append(chain.length > 2 ? " › … › " : " › ");
        }
        if (chain.length)
          add(crumbs, "span", name(source.parent)).className = "words";
        icon(jump, "back");
      }
      list.scrollTop = 0;
      list.children[selected - start].firstChild.focus({ preventScroll: true });
    }
    list.onkeydown = (e) => {
      const buttons = [...list.querySelectorAll("button")],
        at = buttons.indexOf(e.target);
      const to = {
        Home: 0,
        End: buttons.length - 1,
        ArrowDown: at + 1,
        ArrowUp: at - 1,
      }[e.key];
      if (to === undefined || e.isComposing) return;
      e.preventDefault();
      if (to < 0 && start) show(start - pageSize, start - 1);
      else if (to === buttons.length && !newer.disabled) show(start + pageSize);
      else buttons[to]?.focus();
      document.activeElement.scrollIntoView({ block: "nearest" });
    };
    const resize = new ResizeObserver(() => {
      if (list.contains(document.activeElement))
        document.activeElement.scrollIntoView({ block: "nearest" });
    });
    resize.observe(list);
    dialog.onclose = () => {
      resize.disconnect();
      dialog.remove();
    };
    backlinkButton.focus({ preventScroll: true });
    dialog.showModal();
    const selected = Math.max(0, sources.indexOf(state?.id));
    show(selected - (selected % pageSize), selected);
    list.scrollTop = state?.scroll || 0;
    document.activeElement.scrollIntoView({ block: "nearest" });
  }

  const plus = action(main, "Add node", "add", host.addAtEnd);
  plus.id = "append";
  const back = button(main, "", () => openFind(searchReturn), "Back to search");
  back.id = "backToSearch";
  home.before(back);
  const backToLinks = icon(
    button(header, "Back to", () => {
      if (!host.busy()) history.back();
    }),
    "back",
  );
  backToLinks.id = "backToLinks";
  backToLinks.removeAttribute("aria-label");
  const linkName = add(backToLinks, "span");
  linkName.className = "words";
  linkName.dir = "auto";
  const strip = add(main, "section"),
    placeholder = add(main, "section");
  home.before(strip, placeholder);
  const { entry, label } = emptyDate(host, placeholder);
  entry.maxLength = 16384;
  const labelEntry = () => label(emptyDay);
  function resolveDay(day, id) {
    if (emptyDay !== day || !row(id)) return;
    history.replaceState({ day, searchReturn }, "", hash(id));
    display(id);
  }
  function firstEntry(typing = false) {
    const day = emptyDay,
      value = entry.value;
    if (!daily || !day || !value.trim()) return;
    if (storage.stale) {
      status.textContent =
        "Another tab changed this outline. Copy your text before reloading.";
      return;
    }
    write(out, value);
    const id = w.blood_ios_capture_day(book, day, out, value.length);
    if (!id) {
      status.textContent =
        "Couldn’t save this entry. Copy your text before leaving.";
      return;
    }
    const caret = entry.selectionStart;
    entry.value = "";
    status.textContent = "";
    storage.save();
    host.captured();
    resolveDay(day, row(id).parent);
    host.focusEntry(id, caret);
    if (typing && caret === value.length)
      w.blood_ios_continue_day(book, id, Date.now() >>> 0);
  }
  entry.oninput = (e) => {
    if (!e.isComposing) firstEntry(e.inputType === "insertText");
  };
  entry.oncompositionend = () => queueMicrotask(firstEntry);
  entry.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      if (!entry.value.trim()) entry.value = "";
      entry.blur();
    }
    if (e.key === "Enter") {
      e.preventDefault();
      firstEntry();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openFind();
    }
  };

  const monthPicker = sheet("monthPicker", "Calendar");
  let selectedDay = 0;
  const browse = {
    get selected() {
      return selectedDay;
    },
    insert(key) {
      monthPicker.close();
      if (key !== selectedDay) openDay(key);
    },
    hasContent(key) {
      const note = row(lookup(key));
      return note && note.end > note.index + 1;
    },
  };
  function showMonth(date) {
    monthGrid(monthPicker, date, showMonth, browse);
    button(monthPicker, "Close", () => monthPicker.close());
    if (!monthPicker.open) monthPicker.showModal();
  }
  const renderWeek = weekStrip(host, strip, picker, browse, showMonth);
  function drawWeek(day) {
    selectedDay = day;
    renderWeek(daily && !isGroup(day) ? day : 0);
  }
  function refresh(id, parent) {
    home.hidden = !!id || !!emptyDay;
    trail.hidden = !home.hidden;
    $("#tree").hidden = plus.hidden = !!emptyDay;
    placeholder.hidden = !emptyDay;
    if (emptyDay) {
      const day = emptyDay,
        existing = lookup(day);
      if (existing) queueMicrotask(() => resolveDay(day, existing)); // Redo or Quick add.
      if (entry.dataset.streamEntry !== iso(day)) entry.value = "";
      labelEntry();
    }
    drawWeek(emptyDay || dayOf(id));
    toast.hidden = true;
    document.title = "Dotflowy · Local outline";
    updateBookmark();
    refreshBacklinks();
    trail.replaceChildren();
    function crumb(container, target, style = "") {
      const el = button(
        container,
        "",
        () => {
          ancestorsMenu.close();
          zoom(target, null, true);
        },
        name(target),
      );
      el.className = style;
      add(el, "span", name(target)).className = target ? "words" : "";
      return el;
    }
    if (emptyDay) icon(crumb(trail, 0, "parent"), "back");
    else if (id) {
      const chain = ancestors(id);
      if (parent) crumb(trail, 0, "desktop");
      if (chain.length === 3) crumb(trail, chain[1], "desktop");
      icon(crumb(trail, parent, "parent"), "back");
      if (parent)
        action(trail, "Ancestors", "down", () => {
          ancestorsMenu.replaceChildren();
          for (const ancestor of chain) crumb(ancestorsMenu, ancestor);
          ancestorsMenu.style.setProperty(
            "--left",
            trail.getBoundingClientRect().left + "px",
          );
          ancestorsMenu.showModal();
        });
    }
    const target = history.state?.backlinkTarget;
    backToLinks.hidden = !target || !row(target);
    if (!backToLinks.hidden) linkName.textContent = name(target);
    back.hidden = !searchReturn;
    if (searchReturn) {
      back.textContent = "Back to search · ";
      add(back, "span", searchReturn.query).className = "words";
      icon(back, "back");
    }
  }

  // Reuse the host's scratch area, never the active editor's UTF-16 buffer.
  // Copy the result before another WASM call can grow memory.
  function matches(query, scope) {
    const capacity = rows().length;
    const ptr = w.blood_alloc(capacity * 4, 16);
    if (!ptr) throw Error("Not enough memory to search.");
    try {
      write(out, query);
      const n = w.blood_ios_find(book, scope, out, query.length, ptr, capacity);
      return Array.from(
        new Uint32Array(w.memory.buffer, ptr, n),
        (index) => rows()[index].id,
      );
    } finally {
      w.blood_free(ptr, capacity * 4);
    }
  }
  const find = sheet("find", "Find");
  const findHead = add(find, "header");
  icon(findHead, "find");
  const input = add(findHead, "input");
  Object.assign(input, {
    placeholder: "Find in your outline",
    ariaLabel: "Find",
    autocomplete: "off",
    maxLength: 512,
    spellcheck: false,
  });
  input.setAttribute("autofocus", "");
  input.role = "combobox";
  input.setAttribute("aria-controls", "findOptions");
  input.ariaExpanded = "true";
  input.ariaAutoComplete = "list";
  action(findHead, "Close", "close", () => find.close());
  const scopes = add(find, "section");
  const branch = button(scopes, "This branch", () => {
    all = false;
    show();
    input.focus();
  });
  const everywhere = button(scopes, "Everywhere", () => {
    all = true;
    show();
    input.focus();
  });
  const results = add(find, "section");
  results.id = "matches";
  const count = add(results, "small");
  count.role = "status";
  count.ariaLive = "polite";
  count.ariaAtomic = "true";
  const listbox = add(results, "div");
  listbox.id = "findOptions";
  listbox.role = "listbox";
  listbox.ariaLabel = "Matching notes";
  const hints = add(find, "footer", "↑ ↓ Navigate　 ↵ Open　 esc Close");
  let source, all, choosing, selected, options, limit;
  function pick(id) {
    if (choosing) {
      destination = id;
      find.close();
      updateDraft();
      draft.focus();
      return;
    }
    const search = { query: input.value, source, all, selected: id, limit };
    find.close();
    if (id < 0) openDay(-id, -id === today(), search);
    else zoom(id, search);
  }
  function group(label) {
    const section = add(listbox, "div");
    section.role = "group";
    section.ariaLabel = label;
    add(section, "small", label).ariaHidden = "true";
    return section;
  }
  function option(id, label = name(id), parent = listbox) {
    const item = button(parent, "", () => pick(id), label);
    item.dataset.key = id;
    item.id = "match-" + id;
    item.role = "option";
    item.ariaSelected = "false";
    item.tabIndex = -1;
    const title = add(item, "span");
    if (id > 0) title.className = "words";
    const query = input.value.trim(),
      at = label.toLowerCase().indexOf(query.toLowerCase());
    if (at >= 0 && query) {
      title.append(label.slice(0, at));
      add(title, "mark", label.slice(at, at + query.length));
      title.append(label.slice(at + query.length));
    } else title.textContent = label;
    if (id > 0) add(item, "small", path(id)).className = "words";
    else if (id < TODAY) add(item, "small", "Open empty date");
    options.push(item);
  }
  function highlight(index) {
    if (!options.length) return;
    options[selected].ariaSelected = "false";
    selected = (index + options.length) % options.length;
    options[selected].ariaSelected = "true";
    input.setAttribute("aria-activedescendant", options[selected].id);
    options[selected].scrollIntoView({ block: "nearest" });
  }
  function show(state) {
    const query = input.value.trim();
    options = [];
    selected = 0;
    limit = state?.limit || 40;
    input.removeAttribute("aria-activedescendant");
    listbox.replaceChildren();
    results.scrollTop = 0;
    while (listbox.nextSibling) listbox.nextSibling.remove();
    if (!query) count.textContent = "";
    scopes.hidden = choosing || !source;
    branch.ariaPressed = String(!all);
    everywhere.ariaPressed = String(all);
    if (query) {
      let hits;
      try {
        hits = matches(query, all ? 0 : source);
      } catch (error) {
        add(results, "p", error.message);
        return;
      }
      const day = daily && all && parseDay(query);
      const found = day && w.blood_ios_day(book, day, 0);
      if (day && choosing && day === today()) option(TODAY, "Today");
      else if (found)
        option(found, name(found) + (day === today() ? " (Today)" : ""));
      else if (day && !choosing)
        option(-day, "Go to " + (day === today() ? "Today" : longDate(day)));
      if (found) hits = hits.filter((id) => id !== found);
      const total = options.length + hits.length;
      count.textContent = total
        ? `${total} ${total === 1 ? "match" : "matches"}`
        : "No matching notes";
      if (!total)
        button(results, all ? "Clear search" : "Search everywhere", () => {
          if (all) input.value = "";
          else all = true;
          show();
          input.focus();
        });
      for (const id of hits.slice(0, limit)) option(id);
      if (hits.length > limit)
        button(results, "Show more", () => {
          const next = options.length;
          show({ limit: limit + 40 });
          highlight(next);
          input.focus();
        });
    } else if (choosing) {
      if (daily) option(TODAY, "Today");
      if (root()) option(root(), "This branch · " + name(root()));
      option(0);
      const choices = group("Choose a note");
      for (const item of rows().slice(0, 24))
        if (item.id !== root()) option(item.id, name(item.id), choices);
    } else {
      const saved = ids("bookmarks"),
        recent = ids("recents").filter((id) => !saved.includes(id));
      for (const [label, items] of [
        ["Bookmarks", saved],
        ["Recent", recent],
      ])
        if (items.length) {
          const section = group(label);
          for (const id of items) option(id, name(id), section);
        }
      if (!options.length)
        add(
          results,
          "p",
          "Open a bullet to bookmark it. Your recent notes will appear here.",
        );
      icon(
        button(results, "Quick add", () => {
          find.close();
          openQuick();
        }),
        "add",
      );
    }
    const index = options.findIndex(
      (el) => +el.dataset.key === state?.selected,
    );
    highlight(Math.max(0, index));
  }
  function openFind(state, destinationPicker = false) {
    if (host.busy()) return;
    choosing = destinationPicker;
    source = state ? state.source : root();
    if (!row(source)) source = 0;
    all = choosing || !source || !!state?.all;
    find.ariaLabel = choosing ? "Choose destination" : "Find";
    input.placeholder = choosing
      ? "Capture into…"
      : daily && all
        ? "Find a note or date"
        : "Find in your outline";
    input.value = state?.query || "";
    hints.hidden = choosing;
    find.showModal();
    show(state);
    input.focus();
    input.select();
  }
  input.oninput = () => show();
  input.onkeydown = (e) => {
    if (e.isComposing || !options.length) return;
    if (e.key === "Enter") options[selected].click();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp")
      highlight(selected + (e.key === "ArrowUp" ? -1 : 1));
    else return;
    e.preventDefault();
  };

  const capture = sheet("capture", "Quick add"),
    capHead = add(capture, "header");
  const dest = button(
    capHead,
    "",
    () => openFind(null, true),
    "Choose destination",
  );
  const done = button(capHead, "Done", () => save(false));
  const draft = add(capture, "textarea");
  Object.assign(draft, { ariaLabel: "Quick add draft", rows: 4, dir: "auto" });
  draft.setAttribute("autofocus", "");
  const receipt = add(capture, "div");
  receipt.role = "status";
  const toast = add(document.body, "div");
  toast.id = "captureToast";
  toast.role = "status";
  toast.hidden = true;
  let toastTimer;
  function reference(id) {
    if (storage.stale || host.busy() || !row(id))
      throw Error("Note unavailable");
    let seed;
    do {
      seed = crypto.getRandomValues(new BigUint64Array(1))[0];
    } while (!seed);
    const count = w.blood_ios_reference(book, id, seed, out, 32);
    if (!count) throw Error("Cannot create a note link");
    const key = String.fromCharCode(
      ...new Uint16Array(w.memory.buffer, out, count),
    );
    // The row overlay alone can't carry a new namespace. Save it and the
    // accepted edit in the same snapshot, even behind an in-flight write.
    storage.requireSnapshot();
    return `[[${key}]]`;
  }
  async function savedReference(id) {
    const token = reference(id);
    // Unlike editing inside this tab, publishing to the clipboard must wait.
    if (!(await storage.saveAndWait()) || !row(id))
      throw Error("Link not saved");
    return token;
  }
  let copying = false;
  async function copyLink(id) {
    if (copying || storage.stale || host.busy() || !row(id)) return;
    copying = true;
    toast.hidden = true;
    status.textContent = "";
    try {
      const clipboard = navigator.clipboard;
      if (!clipboard) throw Error("Clipboard unavailable");
      // WebKit needs write() in the gesture, before the IDB commit.
      const saved = savedReference(id);
      if (clipboard.write && window.ClipboardItem) {
        const data = saved.then(
          (text) => new Blob([text], { type: "text/plain" }),
        );
        data.catch(() => {}); // Permission denial can happen before the browser consumes the promise.
        await Promise.all([
          data,
          clipboard.write([new ClipboardItem({ "text/plain": data })]),
        ]);
      } else await clipboard.writeText(await saved);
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
  const feedback = add(capture, "output");
  feedback.role = "status";
  const updateRecovery = draftRecovery(host, capture, draft, feedback);
  function report(kind, message) {
    feedback.dataset.kind = kind;
    feedback.textContent = message;
    receipt.hidden = !!message;
    updateRecovery(waiting);
  }
  const enableDaily = button(capture, "Turn on Daily notes", () => {
    if (!settingsActions.set("daily", true)) {
      report(
        "error",
        "Couldn’t turn on Daily notes. Your draft is still here. Try again or choose another destination.",
      );
      return;
    }
    initial = -today();
    updateDraft();
    draft.focus();
  });
  const footer = add(capture, "footer");
  const close = button(footer, "Close", () => capture.close());
  const another = icon(
    button(footer, "Save & add another", () => save(true)),
    "add",
  );
  another.onmousedown = (e) => e.preventDefault();
  const draftKey = key + "draft";
  let destination,
    initial,
    inserted,
    waiting,
    volatile = false;
  const targetName = () =>
    destination < 0 ? dateTarget(-destination) : name(destination);
  try {
    const stored = JSON.parse(sessionStorage.getItem(draftKey));
    if (
      stored &&
      isString(stored.value) &&
      Number.isInteger(stored.destination)
    ) {
      if (!stored.inserted || row(stored.inserted)?.raw !== stored.value) {
        draft.value = stored.value;
        destination = stored.destination;
      } else sessionStorage.removeItem(draftKey);
    }
  } catch {
    /* Keep a tab-only draft when session storage is blocked. */
  }
  function updateDraft() {
    // A kept draft belongs to the date shown when composing, even after midnight.
    if (destination === TODAY) destination = -today();
    const missing = destination > 0 && !row(destination);
    const unavailable = destination < 0 && !daily;
    dest.replaceChildren("Add to ");
    dest.dataset.quickAddDest = missing
      ? "Choose another destination"
      : targetName();
    add(dest, "span", dest.dataset.quickAddDest).className =
      destination > 0 && !missing ? "words" : "";
    icon(dest, "down");
    const value = draft.value;
    try {
      if (value.trim())
        sessionStorage.setItem(
          draftKey,
          JSON.stringify({
            value,
            destination,
            inserted: storage.stale ? 0 : inserted,
          }),
        );
      else sessionStorage.removeItem(draftKey);
      volatile = false;
    } catch {
      volatile = true;
    }
    const tooLong = value.length > 16384;
    const retry = !!inserted && !!row(inserted);
    draft.readOnly = dest.disabled = retry;
    close.disabled = !!waiting;
    done.textContent = retry && !waiting ? "Retry save" : "Done";
    done.ariaLabel = done.textContent;
    done.disabled =
      waiting ||
      (value.trim() &&
        (missing || (unavailable && !retry) || tooLong || storage.stale));
    another.disabled = done.disabled || retry || !value.trim();
    enableDaily.hidden =
      !unavailable ||
      locked("daily") ||
      !hasCalendar ||
      retry ||
      waiting ||
      storage.stale;
    if (storage.stale)
      report(
        "error",
        "Another tab changed this outline. Copy your draft before reloading.",
      );
    else if (waiting) report("status", "Saving locally…");
    else if (retry)
      report(
        "error",
        "Not saved to your outline. Copy your text before closing this tab.",
      );
    else if (unavailable)
      report(
        "status",
        "Your draft is still here. Daily notes is off" +
          (enableDaily.hidden
            ? " for this link. Choose another destination."
            : ". Turn it on or choose another destination."),
      );
    else if (missing)
      report("error", "The destination no longer exists. Choose another note.");
    else if (tooLong)
      report("error", "Shorten this note to 16,384 UTF-16 units.");
    else if (volatile && value)
      report("error", "Only in this tab. Copy your draft before reloading.");
    else report("status", "");
    close.textContent = close.ariaLabel =
      value.trim() && !retry ? "Keep draft" : "Close";
  }
  function openQuick() {
    if (host.busy()) return;
    toast.hidden = true;
    receipt.replaceChildren();
    initial = daily ? -today() : 0;
    if (!draft.value.trim()) {
      draft.value = "";
      destination = initial;
    }
    updateDraft();
    capture.showModal();
    draft.focus();
  }
  function clearDraft() {
    inserted = 0;
    draft.value = "";
    destination = initial;
    updateDraft();
  }
  $("#localState").addEventListener("localsaved", () => {
    if (waiting || !inserted) return;
    // Retry can finish outside the sheet. Undo leaves no live capture;
    // retain that draft, and let Redo acknowledge it only if it returns.
    if (row(inserted)) clearDraft();
    else updateDraft();
  });
  async function save(again) {
    if (done.disabled || waiting) return;
    if (!draft.value.trim()) {
      if (!again) capture.close();
      return;
    }
    if (!inserted || !row(inserted)) {
      write(out, draft.value);
      inserted =
        destination < 0
          ? w.blood_ios_capture_day(book, -destination, out, draft.value.length)
          : w.blood_ios_capture(book, destination, out, draft.value.length);
      if (!inserted) {
        report("error", "Could not add this note. Your draft is still here.");
        return;
      }
      host.captured();
    }
    waiting = true;
    updateDraft();
    const committed = await storage.saveAndWait();
    waiting = false;
    if (!committed) {
      updateDraft();
      return;
    }
    const parent = row(inserted)?.parent;
    if (again) {
      const entry = add(receipt, "p", "Added to ");
      add(entry, "span", targetName()).className =
        destination > 0 ? "words" : "";
      add(entry, "span", " · " + draft.value).className = "words";
    } else if (parent !== undefined && root() !== parent) {
      toast.replaceChildren("Added to ");
      add(toast, "span", targetName()).className =
        destination > 0 ? "words" : "";
      button(toast, "Go there", () => {
        toast.hidden = true;
        zoom(parent);
      });
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (toast.hidden = true), 6000);
    }
    clearDraft();
    receipt.scrollTop = receipt.scrollHeight;
    if (again) draft.focus();
    else capture.close();
  }
  capture.oncancel = (e) => {
    if (waiting || draft.value.trim()) {
      e.preventDefault();
      if (!inserted || !row(inserted)) save(false);
    }
  };
  draft.oninput = () => {
    inserted = 0;
    updateDraft();
  };
  let softBreak = false;
  draft.onbeforeinput = (e) => {
    if (e.inputType === "insertLineBreak" && !e.isComposing && !softBreak) {
      e.preventDefault();
      save(false);
    }
  };
  draft.onkeydown = (e) => {
    softBreak = e.shiftKey && e.key === "Enter";
    if (e.key === "Enter" && !e.isComposing && !e.shiftKey) {
      e.preventDefault();
      save(e.metaKey || e.ctrlKey);
    }
  };
  draft.onkeyup = () => (softBreak = false);
  addEventListener("beforeunload", (e) => {
    if (volatile && draft.value) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        host.busy() ||
        $("dialog[open]") ||
        e.altKey
      )
        return;
      const key = e.key.toLowerCase(),
        mod = e.ctrlKey || e.metaKey;
      const field = e.target.closest("input,textarea,select");
      if (
        mod &&
        !e.shiftKey &&
        key === "k" &&
        !field &&
        !host.hasTextSelection()
      )
        openFind();
      else if (!mod && key === "q" && !field && !e.target.isContentEditable)
        openQuick();
      else if (mod && e.shiftKey && e.code === "Period" && !field)
        row(host.active()).line.querySelector(".rowMenu").click();
      else if (
        mod &&
        e.shiftKey &&
        key === "backspace" &&
        e.target === $("#note")
      )
        host.remove();
      else if (mod && !e.shiftKey && key === "enter" && e.target === $("#note"))
        host.structure(3);
      else if (
        mod &&
        !field &&
        !e.target.isContentEditable &&
        ["z", "y"].includes(key)
      )
        host.structure(key === "y" || e.shiftKey ? 10 : 9);
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  return {
    tools,
    rowActions,
    copyLink,
    linksEdited,
    refresh,
    zoom,
    path,
    missing,
    calendarLabels,
    protected: (id) => isGroup(dayOf(id)),
    reference,
    suggest: (ptr, source, caret) =>
      suggest(host.active(), ptr, source, caret, daily),
    describeOption,
    pickDate,
    iso,
    get openDay() {
      return daily ? openDay : null;
    },
    start(onToday) {
      if (onToday && daily && !draft.value && !host.busy())
        history.replaceState(null, "", hash(-today()));
      navigate(history.state);
    },
  };
}

// Shared by the local pilot and imported snapshots. Only the navigation
// calendar supplies a content lookup or a callback that can open a day.
export function linkPicker(w, book, { add, button, storage }, out, name) {
  const weekStart = () => w.blood_ios_week_start?.(book) ?? 1;
  // Hugeicons Free, 24px viewBox, 1.5px stroke.
  const paths = {
    trash:
      "M3 6h18M9 6V4q0-2 3-2t3 2v2M5 6l1 13q0 3 3 3h6q3 0 3-3l1-13M10 10v8M14 10v8",
    highlight: "M4 15 16 3q1-1 2 0l3 3q1 1 0 2L9 20zM5 16l-3 4h6M13 21h9",
    tag: "M3 5q0-2 2-2h7l9 9q1 1 0 2l-7 7q-1 1-2 0l-9-9zM8 7a1 1 0 1 0 0 2 1 1 0 1 0 0-2",
    spoiler:
      "M3 3l18 18M9 5q8-2 13 7l-3 4M15 19Q7 21 2 12l3-4M10 10a3 3 0 0 0 4 4",
    quote: "M4 13h6V6H3v7q0 4 5 6M15 13h6V6h-7v7q0 4 5 6",
    check:
      "M7 3H17Q21 3 21 7V17Q21 21 17 21H7Q3 21 3 17V7Q3 3 7 3Z M8 12l3 3 5-6",
    link: "M9.14 10.69l.21-.21a5.07 5.07 0 0 1 7.17 7.17l-2.87 2.87a5.07 5.07 0 0 1-7.17-7.17l.47-.46M17.05 11.11l.47-.46a5.07 5.07 0 0 0-7.17-7.17L7.48 6.35a5.07 5.07 0 0 0 7.17 7.17l.21-.21",
    calendar:
      "M6 2v4M18 2v4M3 9h18M7 4h10q4 0 4 4v10q0 4-4 4H7q-4 0-4-4V8q0-4 4-4",
    lock: "M7 10V7a5 5 0 0 1 10 0v3M8 10h8q4 0 4 4v4q0 4-4 4H8q-4 0-4-4v-4q0-4 4-4M12 15v2",
    find: "M17 17L21 21M19 11A8 8 0 1 0 3 11A8 8 0 1 0 19 11Z",
    more: "M5 12.5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12.5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M17 12.5a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
    add: "M12 5V19M19 12H5",
    close: "M18 6L6 18M18 18L6 6",
    back: "M15 6S9 10.42 9 12S15 18 15 18",
    down: "M18 9S13.58 15 12 15S6 9 6 9",
    bookmark:
      "M4 17.98V9.71C4 6.07 4 4.26 5.17 3.13S8.23 2 12 2S17.66 2 18.83 3.13S20 6.07 20 9.71V17.98C20 20.29 20 21.44 19.23 21.85C17.73 22.65 14.92 19.99 13.59 19.18C12.82 18.72 12.43 18.48 12 18.48S11.18 18.72 10.41 19.18C9.08 19.99 6.27 22.65 4.77 21.85C4 21.44 4 20.29 4 17.98Z",
  };
  function icon(el, kind) {
    el.insertAdjacentHTML(
      "afterbegin",
      `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[kind]}"/></svg>`,
    );
    return el;
  }
  function action(parent, label, kind, run) {
    const el = icon(button(parent, "", run, label), kind);
    el.title = label;
    return el;
  }
  function dayButton(parent, date, weekday, picker) {
    const key = dayKey(date),
      current = key === picker.selected;
    const el = button(parent, "", () => picker.insert(key), longDate(key));
    el.dataset.dayKey = iso(key);
    el.ariaPressed = String(current);
    if (key === today()) {
      el.dataset.today = "";
      el.ariaCurrent = "date";
    }
    el.disabled = key < 10000000 || key > 99999999;
    if (weekday) add(el, "small", weekday);
    add(el, "span", date.getDate());
    if (!el.disabled && picker.hasContent?.(key)) el.dataset.hasContent = "";
  }
  function monthGrid(container, date, move, picker) {
    container.replaceChildren();
    const year = date.getFullYear(),
      month = date.getMonth();
    const head = add(container, "header");
    action(head, "Previous month", "back", () =>
      move(new Date(year, month - 1, 1, 12)),
    ).disabled = year === 1000 && month === 0;
    add(head, "strong", monthName(date));
    action(head, "Next month", "back", () =>
      move(new Date(year, month + 1, 1, 12)),
    ).disabled = year === 9999 && month === 11;
    const grid = add(container, "div");
    const start = weekStart(),
      first = new Date(year, month, 1, 12);
    for (const letter of initials[start]) add(grid, "small", letter);
    for (let n = 0; n < weekdayColumn(first, start); n++) add(grid, "span");
    for (let at = first; at.getMonth() === month; at = shift(at, 1))
      dayButton(grid, at, null, picker);
  }
  // The inline calendar never navigates, creates a day or takes editor focus.
  function pickDate(container, initial, insert, cancel, showActive) {
    let cursor;
    function show(date) {
      if (date.getFullYear() < 1000 || date.getFullYear() > 9999) return;
      cursor = date;
      monthGrid(container, date, show, { selected: dayKey(date), insert });
      button(container, "Cancel", cancel);
      for (const item of container.querySelectorAll("button"))
        item.tabIndex = -1;
      const active = container.querySelector("[aria-pressed=true]");
      active.id = "link-day-" + active.dataset.dayKey;
      showActive(active);
    }
    show(calendarDate(initial));
    return (key) => {
      const days = { ArrowUp: -7, ArrowDown: 7, ArrowLeft: -1, ArrowRight: 1 }[
        key
      ];
      if (days) show(shift(cursor, days));
      else if (key === "Enter" || key === "Tab") insert(dayKey(cursor));
      else return false;
      return true;
    };
  }
  function suggest(active, ptr, source, caret, daily) {
    if (storage.stale) return;
    const now = daily ? today() : 0;
    const count = w.blood_ios_suggest(
      book,
      active,
      ptr,
      source.length,
      caret,
      now,
      out,
      25,
    );
    if (!count) return;
    const [start, ...pairs] = new Uint32Array(
      w.memory.buffer,
      out,
      1 + 2 * count,
    );
    const items = [];
    const first = start + (source[start] === "@" ? 1 : 2);
    const periods = [
      "",
      "Next week",
      "Next month",
      "Next year",
      "Last week",
      "Last month",
      "Last year",
    ];
    for (let i = 0; pairs[i] === 2; i += 2) {
      const day = pairs[i + 1],
        period =
          periods[w.blood_ios_period(ptr + first * 2, caret - first, i / 2)];
      const label = period
        ? period
        : day === now
          ? "Today"
          : day === dayKey(shift(calendarDate(now), 1))
            ? "Tomorrow"
            : day === dayKey(shift(calendarDate(now), -1))
              ? "Yesterday"
              : longDate(day);
      items.push({ day, label });
    }
    if (items.length) items.push({ pick: items[0].day, label: "Pick a date…" });
    for (let i = 0; i < pairs.length; i += 2)
      if (pairs[i] === 1) {
        const id = pairs[i + 1],
          text = name(id);
        if (!text) continue;
        const chars = Array.from(text.trim());
        items.push({
          id,
          label:
            chars.length > 60
              ? chars.slice(0, 60).join("").trimEnd() + "…"
              : chars.join(""),
        });
      }
    return { start, items };
  }
  function describeOption(el, item) {
    icon(el, item.id ? "link" : "calendar");
    const label = add(el, "span", item.label);
    if (item.id) label.className = "words";
    if (item.day) {
      label.dataset.dateKey = iso(item.day);
      const full = longDate(item.day);
      if (item.label !== full) {
        el.ariaDescription = full;
        add(el, "small", iso(item.day));
      }
    }
    return label;
  }
  return {
    icon,
    action,
    dayButton,
    weekStart,
    monthGrid,
    pickDate,
    suggest,
    describeOption,
  };
}
