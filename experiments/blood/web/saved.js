import { isString } from "./predicates.js";
import { sheet } from "./transfer.js";

// One device library across editable local copies. Never part of a book,
// its history, or its exports. Do not replace unreadable data with an empty list.
export function savedFilters(
  { add, button, status },
  strip,
  limit,
  matches,
  label,
  notify,
) {
  const key = "dotflowy:pilot:saved-queries";
  const newest = (a, b) =>
    b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const masked = () => document.documentElement.classList.contains("scribble");
  const valid = (text) =>
    isString(text) &&
    text.length > 0 &&
    text.length <= limit &&
    text === text.trim() &&
    !/[\r\n]/.test(text);
  const failure =
    "Couldn’t change saved filters. Check storage on this device.";
  let rows,
    source,
    applied = "",
    refreshFind;
  function load() {
    rows = undefined;
    if (masked()) return;
    try {
      source = localStorage.getItem(key);
      const data = JSON.parse(source ?? "[]");
      if (!Array.isArray(data)) return;
      const ids = new Set(),
        queries = new Set();
      for (const row of data) {
        if (
          !valid(row?.id) ||
          !valid(row.name) ||
          !valid(row.query) ||
          !Number.isFinite(row.createdAt) ||
          ids.has(row.id) ||
          queries.has(row.query)
        )
          return;
        ids.add(row.id);
        queries.add(row.query);
      }
      rows = data.sort(newest);
    } catch {
      /* The outline and ordinary Find remain usable. */
    }
  }
  function change(next) {
    if (!rows || masked()) return false;
    try {
      // A stale Save must not remove another tab’s newly pinned query.
      if (localStorage.getItem(key) !== source) {
        refresh();
        return false;
      }
      const encoded = JSON.stringify(next.sort(newest));
      localStorage.setItem(key, encoded);
      source = encoded;
      rows = next;
      updatePin();
      return true;
    } catch {
      return false;
    }
  }
  let pending;
  function confirmRemoval(row, commit) {
    notify("");
    const { dialog, details, footer } = sheet(
      { add, button },
      "Remove saved filter?",
    );
    pending = dialog;
    details.textContent = row.name;
    button(footer, "Remove", () => {
      if (!dialog.open || masked() || !rows?.includes(row)) return;
      dialog.close();
      commit();
    }).className = "deleteBranch";
    dialog.addEventListener(
      "close",
      () => {
        if (pending === dialog) pending = null;
      },
      { once: true },
    );
    dialog.showModal();
  }
  const pin = button(strip, "", () => {
    if (masked() || !valid(applied)) return;
    if (!rows) {
      status.textContent = failure;
      return;
    }
    const saved = rows.find((row) => row.query === applied);
    const next = rows.filter((row) => row !== saved);
    if (!saved) {
      const id =
        crypto.randomUUID?.() ??
        `sq_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      next.push({ id, query: applied, name: applied, createdAt: Date.now() });
    }
    function commit() {
      if (!change(next)) {
        status.textContent = failure;
        return;
      }
      if (status.textContent === failure) status.textContent = "";
      notify(
        saved
          ? "Filter removed from this device"
          : "Filter saved on this device only",
      );
    }
    if (saved && saved.name !== saved.query) confirmRemoval(saved, commit);
    else commit();
  });
  pin.id = "saveFilter";
  pin.ariaDescription = "On this device only";
  // Hugeicons Free Pin and PencilEdit02. Only static icon paths are markup.
  pin.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 21L8 16 M13.26 18.87C9.52 18.02 5.98 14.48 5.13 10.74C4.99 10.15 4.93 9.85 5.12 9.37C5.32 8.89 5.55 8.74 6.03 8.45C7.11 7.77 8.27 7.56 9.48 7.67C11.18 7.82 12.03 7.89 12.45 7.67C12.87 7.45 13.16 6.93 13.74 5.9L14.47 4.6C14.95 3.74 15.19 3.3 15.75 3.1C16.32 2.9 16.66 3.02 17.34 3.27C18.92 3.84 20.16 5.08 20.73 6.66C20.98 7.34 21.1 7.68 20.9 8.25C20.7 8.81 20.26 9.05 19.4 9.53L18.07 10.28C17.04 10.85 16.52 11.14 16.3 11.57C16.08 12 16.16 12.83 16.32 14.49C16.44 15.71 16.24 16.88 15.56 17.97C15.26 18.45 15.11 18.68 14.63 18.88C14.15 19.07 13.85 19.01 13.26 18.87Z"/></svg>';
  function updatePin() {
    pin.hidden = masked() || !valid(applied);
    const saved = rows?.find((row) => row.query === applied);
    label(masked() ? "Hidden search" : (saved?.name ?? applied), applied);
    pin.ariaPressed = String(!!saved);
    pin.ariaLabel = saved ? "Unsave filter" : "Save filter";
    pin.title = pin.ariaLabel + " · On this device only";
  }
  function refresh() {
    pending?.close();
    load();
    updatePin();
    refreshFind?.();
  }
  let hidden = masked();
  new MutationObserver(() => {
    if (hidden !== masked()) {
      hidden = masked();
      refresh();
    }
  }).observe(document.documentElement, { attributeFilter: ["class"] });
  addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) refresh();
  });
  refresh();

  function find(results, input, refill, actionMode) {
    const dialog = input.closest("dialog");
    const group = add(results, "div");
    group.id = "savedFilters";
    group.role = "group";
    group.ariaLabel = "Saved filters";
    const problem = add(results, "div");
    problem.className = "savedProblem";
    problem.role = "alert";
    function fail() {
      problem.textContent = failure;
      problem.scrollIntoView({ block: "nearest" });
    }
    function rename(item, row) {
      const editor = add(group, "div");
      item.before(editor);
      item.hidden = true;
      const draft = add(editor, "input");
      Object.assign(draft, {
        ariaLabel: "Rename saved filter",
        value: row.name,
        maxLength: limit,
        autocomplete: "off",
        spellcheck: false,
        enterKeyHint: "done",
      });
      function cancel() {
        editor.remove();
        item.hidden = false;
      }
      function finish(save) {
        if (!dialog.open || masked()) return;
        const name = draft.value.trim();
        if (save && valid(name) && name !== row.name) {
          if (!change(rows.map((r) => (r === row ? { ...row, name } : r)))) {
            fail();
            return;
          }
        }
        input.focus({ preventScroll: true });
        render();
      }
      const done = button(
        editor,
        "Save",
        () => finish(true),
        "Save filter name",
      );
      done.onmousedown = (e) => e.preventDefault();
      editor.addEventListener("focusout", (e) => {
        if (!editor.contains(e.relatedTarget)) cancel();
      });
      editor.onkeydown = (e) => {
        e.stopPropagation();
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape" || e.key === "Enter") {
          e.preventDefault();
          if (!e.repeat) finish(e.key === "Enter");
        }
      };
      draft.focus();
      draft.select();
    }
    function render() {
      group.replaceChildren();
      group.hidden = true;
      problem.textContent = "";
      if (masked() || actionMode?.()) return;
      if (!rows) {
        problem.textContent = "Can’t read saved filters on this device.";
        return;
      }
      const text = input.value.trim();
      if (text.length > limit) return;
      for (const row of rows) {
        if (text && !matches(text, row)) continue;
        if (group.hidden) {
          group.hidden = false;
          const heading = add(group, "h3", "Saved filters");
          add(heading, "small", "On this device only");
        }
        const item = add(group, "div");
        const run = button(
          item,
          "",
          () => {
            if (!masked()) refill(row.query);
          },
          row.name,
        );
        run.className = "useFilter";
        run.title = row.query;
        add(run, "span", row.name).dir = "auto";
        if (row.name !== row.query) {
          add(run, "small", row.query).dir = "auto";
          run.ariaDescription = row.query;
        }
        const edit = button(
          item,
          "",
          () => {
            if (!masked()) rename(item, row);
          },
          `Rename ${row.name}`,
        );
        edit.title = "Rename";
        edit.innerHTML =
          '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M16.42 4.61L17.41 3.62C18.24 2.79 19.56 2.79 20.38 3.62C21.21 4.44 21.21 5.76 20.38 6.59L19.39 7.58M16.42 4.61L9.77 11.26C9.26 11.77 8.9 12.41 8.72 13.1L8 16L10.9 15.28C11.59 15.1 12.23 14.74 12.74 14.23L19.39 7.58M16.42 4.61L19.39 7.58M19 13.5C19 16.79 19 18.43 18.09 19.54C17.93 19.74 17.74 19.93 17.54 20.09C16.43 21 14.79 21 11.5 21H11C7.23 21 5.34 21 4.17 19.83C3 18.66 3 16.77 3 13V12.5C3 9.21 3 7.57 3.91 6.46C4.07 6.26 4.26 6.07 4.46 5.91C5.57 5 7.21 5 10.5 5"/></svg>';
        const remove = button(
          item,
          "",
          () => {
            if (masked()) return;
            confirmRemoval(row, () => {
              if (!change(rows.filter((r) => r !== row))) {
                fail();
                return;
              }
              input.focus({ preventScroll: true });
              render();
            });
          },
          `Delete ${row.name}`,
        );
        remove.title = "Delete";
        remove.innerHTML =
          '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6L6 18M18 18L6 6"/></svg>';
      }
    }
    const refreshRows = () => {
      if (group.contains(document.activeElement))
        input.focus({ preventScroll: true });
      render();
    };
    refreshFind = refreshRows;
    dialog.addEventListener(
      "close",
      () => {
        if (refreshFind === refreshRows) refreshFind = undefined;
      },
      { once: true },
    );
    group.onkeydown = (e) => {
      if (
        e.target.className !== "useFilter" ||
        !["ArrowUp", "ArrowDown"].includes(e.key)
      )
        return;
      e.preventDefault();
      const row = e.target.parentNode;
      const next =
        e.key === "ArrowUp"
          ? row.previousElementSibling
          : row.nextElementSibling;
      (next?.querySelector(".useFilter") ?? input).focus();
    };
    function navigate(e) {
      if (group.hidden || masked()) return false;
      if (e.key === "Enter") {
        if (!e.repeat) group.querySelector(".useFilter").click();
      } else if (e.key === "ArrowDown")
        group.querySelector(".useFilter").focus();
      else if (e.key === "ArrowUp")
        group.lastElementChild.querySelector(".useFilter").focus();
      else return false;
      e.preventDefault();
      return true;
    }
    return {
      render,
      navigate,
      get visible() {
        return !group.hidden;
      },
    };
  }
  return {
    find,
    apply(query) {
      if (applied !== query) {
        applied = query;
        updatePin();
      }
    },
  };
}
