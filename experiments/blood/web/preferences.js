import { focusOptions } from "./focus-settings.js";

const features = [
  [
    "bible",
    "Bible references",
    "Link references like John 3:16 to the passage on route.bible.",
    "References stay as plain text.",
  ],
  [
    "daily",
    "Daily notes",
    "Open Today or pick another date on the calendar.",
    "Your daily notes stay in your outline.",
  ],
  [
    "embeds",
    "Embeds",
    "Show supported players in your outline. Nothing loads until you ask.",
    "Your embeds still work as links.",
  ],
  [
    "focus",
    "Focus sessions",
    "Set a timer for one bullet, with optional Pomodoro breaks.",
    "The timer and its commands are hidden.",
  ],
];
const key = (id) => "dotflowy:pilot:plugin:" + id;
const options = new URLSearchParams(location.search);
export const locked = (id) => options.getAll(id).includes("off");
export const plugins = {};
for (const [id] of features) {
  let enabled = true;
  try {
    enabled = localStorage.getItem(key(id)) !== "off";
  } catch {
    /* Storage may be unavailable. Never override a URL restriction. */
  }
  plugins[id] = enabled && !locked(id);
}

// Only inline plugins participate in Blood's style, format and intent masks.
export const disabledPlugins = () =>
  (plugins.bible ? 0 : 1) | (plugins.daily ? 0 : 2);

const startKey = "dotflowy:pilot:daily-start-on-today";
const stripKey = "dotflowy:pilot:daily-week-strip";
export function showWeekStrip() {
  try {
    return localStorage.getItem(stripKey) !== "off";
  } catch {
    return true;
  }
}

// The pilot's Home URLs select a book, not a destination. Everything
// else, including a restored copy, a lab or a link restriction, wins.
export function startOnToday(storage, guard) {
  const entry = performance.getEntriesByType("navigation")[0];
  // index.html normalizes a bare launch before the modules load. Navigation
  // timing still records the original URL, even after replaceState.
  const bareHome =
    entry?.name === location.origin + "/" &&
    location.href === location.origin + "/?pilot&local&home";
  if (
    guard.aborted ||
    document.wasDiscarded ||
    document.hidden ||
    history.state !== null ||
    entry?.type !== "navigate" ||
    (!bareHome && entry.name !== location.href) ||
    !["/?pilot&local", "/?pilot&local&expedition", "/?pilot&local&home"].some(
      (home) => location.href === location.origin + home,
    ) ||
    !plugins.daily ||
    storage.copy ||
    storage.readonly ||
    storage.stale ||
    storage.ordered ||
    document.querySelector("dialog[open]") ||
    !["saved", "pending"].includes(
      document.querySelector("#localState")?.dataset.state,
    )
  )
    return false;
  const prefix = `dotflowy:pilot:${storage.key}:`;
  try {
    return (
      localStorage.getItem(startKey) === "on" &&
      localStorage.getItem(key("daily")) !== "off" &&
      !JSON.parse(localStorage.getItem(prefix + "focus"))?.draft &&
      !Object.keys(sessionStorage).some(
        (k) =>
          k === prefix + "draft" ||
          k.startsWith(prefix + "day:") ||
          k.startsWith(prefix + "labDraft:"),
      )
    );
  } catch {
    return false;
  } // Never assume the absence of a draft.
}

function dailyOptions(group, { add, button }, error, editable, changed) {
  const trigger = button(group, "Daily settings", () => {
    if (!panel.hidden) return collapse();
    if (!editable()) return;
    panel.hidden = false;
    trigger.ariaExpanded = "true";
    refresh();
    panel.scrollIntoView({ block: "nearest" });
  });
  const panel = add(group, "fieldset");
  panel.id = "dailySettings";
  panel.ariaLabel = "Daily settings";
  trigger.setAttribute("aria-controls", panel.id);
  const switches = [
    [
      startKey,
      "Start on Today",
      "Open today’s note when you launch Dotflowy on this device. Create it only when you write.",
    ],
    [
      stripKey,
      "Show week strip",
      "Show the days of the week above each daily note.",
    ],
  ].map(([key, name, description]) => {
    const item = button(
      panel,
      "",
      () => {
        error.textContent = "";
        try {
          if (!editable()) throw new Error();
          localStorage.setItem(key, item.ariaChecked === "true" ? "off" : "on");
        } catch {
          error.textContent = `Couldn’t save ${name} on this device. Your previous setting is unchanged.`;
          return refresh();
        }
        if (key === stripKey) changed("weekStrip");
        refresh();
      },
      name,
    );
    item.role = "switch";
    const copy = add(item, "span");
    add(copy, "strong", name);
    const details = add(copy, "span", description);
    details.id = key + "-description";
    item.setAttribute("aria-describedby", details.id);
    add(item, "span").ariaHidden = "true";
    return item;
  });
  function refresh() {
    try {
      switches[0].ariaChecked = String(localStorage.getItem(startKey) === "on");
      switches[1].ariaChecked = String(
        localStorage.getItem(stripKey) !== "off",
      );
      panel.disabled = !editable();
    } catch {
      panel.disabled = true;
      error.textContent = "Couldn’t read Daily settings on this device.";
    }
  }
  function collapse() {
    panel.hidden = panel.disabled = true;
    trigger.ariaExpanded = "false";
    trigger.disabled = !editable();
  }
  return collapse;
}

export function pluginSettings(
  dialog,
  host,
  notice,
  changed,
  available = () => true,
  openWeek,
) {
  const { add, button } = host;
  const head = add(dialog, "header");
  add(head, "h2", "Plugins");
  // A click can blur the field before dismissal; Escape and swipes may not.
  // Hold the sheet only for an error raised by this attempt, not an old alert.
  const editing = () =>
    !error.textContent && !!dialog.querySelector("input:focus");
  let leavingField = false;
  dialog.onpointerdown = (event) => {
    leavingField =
      (event.target === dialog || head.contains(event.target)) && editing();
  };
  function dismiss() {
    const committing = leavingField || editing();
    leavingField = false;
    dialog.querySelector("input:focus")?.blur();
    if (!committing || !error.textContent) dialog.close();
  }
  button(head, "Done", dismiss);
  dialog.oncancel = (event) => {
    event.preventDefault();
    leavingField = false;
    dismiss();
  };
  const scroll = add(dialog, "section");
  add(
    scroll,
    "p",
    "Choose which tools appear on this device. Turning one off keeps your notes.",
  );
  const group = add(scroll, "div");
  const error = add(dialog, "output");
  error.role = "alert";
  function set(id, enabled) {
    if (!available(id) || locked(id) || notice(id).blocked) return false;
    // Disabling Focus ends a live session. Only apply it after persistence succeeds.
    try {
      localStorage.setItem(key(id), enabled ? "on" : "off");
    } catch {
      return false;
    }
    plugins[id] = enabled;
    changed(id);
    return true;
  }
  const controls = features
    .filter(([id]) => available(id))
    .map(([id, name, description, off]) => {
      const item = button(
        group,
        "",
        () => {
          error.textContent = set(id, !plugins[id])
            ? ""
            : `Couldn’t save ${name} on this device. Your previous setting is unchanged.`;
          update();
        },
        name,
      );
      item.role = "switch";
      const copy = add(item, "span");
      add(copy, "strong", name);
      const details = add(copy, "span");
      details.id = `plugin-${id}-description`;
      item.setAttribute("aria-describedby", details.id);
      add(item, "span").ariaHidden = "true";
      // Week start belongs to the outline, not the Daily presentation switches.
      const week =
        id === "daily" &&
        openWeek &&
        button(group, "Week starts on…", openWeek);
      if (week) week.ariaHasPopup = "dialog";
      // A draft blocks ending Focus, not editing defaults for the next session.
      const editable = () => plugins[id] && !locked(id) && available(id);
      const collapse =
        id === "focus"
          ? focusOptions(group, host, error, editable)
          : id === "daily"
            ? dailyOptions(group, host, error, editable, changed)
            : null;
      function update() {
        collapse?.();
        const { blocked, hint, description: override } = notice(id);
        item.ariaChecked = String(plugins[id]);
        item.disabled = locked(id) || !!blocked;
        if (week) week.disabled = !!blocked;
        details.textContent = override ?? description;
        const status = locked(id)
          ? "Off for this link."
          : plugins[id]
            ? blocked || hint
            : `Off. ${off}`;
        if (status) add(details, "small", status);
      }
      return update;
    });
  function open() {
    error.textContent = "";
    for (const update of controls) update();
    dialog.showModal();
    scroll.scrollTop = 0;
  }
  return { open, set, dismiss };
}
