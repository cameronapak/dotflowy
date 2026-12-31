import { play, unlock } from "./cuelume.js";

// Keep the picker's four-number record readable by older builds. Neither
// timer alerts nor schedule edits should overwrite the ambient loop choice.
const scheduleKey = "dotflowy:pilot:focus-settings";
const alertsKey = "dotflowy:pilot:focus-timer-sounds";
export const focusLengths = [
  ["Focus time", 240, 25],
  ["Short break", 240, 5],
  ["Long break", 240, 15],
  ["Rounds before a long break", 12, 4],
];
export const defaultSchedule = focusLengths.map(([, , value]) => value);
export function readSchedule(fallback = defaultSchedule) {
  const raw = localStorage.getItem(scheduleKey);
  let values;
  try {
    values = JSON.parse(raw);
  } catch {
    return fallback.slice();
  }
  return Array.isArray(values) &&
    values.length === focusLengths.length &&
    values.every(
      (n, i) => Number.isInteger(n) && n >= 1 && n <= focusLengths[i][1],
    )
    ? values
    : fallback.slice();
}
export function saveSchedule(values) {
  localStorage.setItem(scheduleKey, JSON.stringify(values));
}

// Cuelume uses its own context. Pausing or turning down background audio
// must not silence the timer, or vice versa. Read the switch at cue time.
function enabled() {
  return localStorage.getItem(alertsKey) !== "false";
}
export function unlockTimerSounds() {
  try {
    if (enabled()) void unlock();
  } catch {
    /* The clock still works without storage or audio. */
  }
}
export function chime(name) {
  try {
    if (enabled()) play(name);
  } catch {
    /* Audio failure must never interrupt a transition or reflection. */
  }
}

export function focusOptions(group, { add, button }, error, editable) {
  const trigger = button(group, "Focus settings", () => {
    if (!panel.hidden) return collapse();
    if (!editable()) return;
    panel.hidden = false;
    trigger.ariaExpanded = "true";
    refresh();
    trigger.scrollIntoView({ block: "start" });
  });
  const panel = add(group, "fieldset");
  panel.id = "focusSettings";
  panel.ariaLabel = "Focus settings";
  trigger.setAttribute("aria-controls", panel.id);
  add(
    panel,
    "p",
    "Changes save automatically. Times and rounds apply to your next Pomodoro session.",
  );
  const minutes = add(panel, "span", "Minutes");
  minutes.id = "focusDefaultMinutes";
  minutes.hidden = true;
  const fields = focusLengths.map(([label, max], i) => {
    const row = add(panel, "label", label),
      input = add(row, "input");
    Object.assign(input, {
      type: "number",
      inputMode: "numeric",
      min: 1,
      max,
      step: 1,
      ariaLabel: label,
    });
    if (i !== 3) {
      add(row, "span", "min").ariaHidden = "true";
      input.setAttribute("aria-describedby", minutes.id);
    }
    const range = `1 to ${max}${i === 3 ? "" : " minutes"}`;
    input.oninput = () => {
      error.textContent = "";
    };
    input.onkeydown = (e) => {
      if (!e.isComposing && e.key === "Enter") {
        e.preventDefault();
        input.blur();
      }
    };
    input.onblur = () => {
      const value = input.valueAsNumber;
      if (!input.validity.valid || input.value === "") {
        if (!input.validity.valid)
          error.textContent = `${label}: Enter a whole number from ${range}.`;
        input.value = input.defaultValue;
        return;
      }
      if (value === Number(input.defaultValue)) {
        input.value = input.defaultValue;
        return;
      }
      commit(label, () => {
        // Merge only this field, even if another tab edited a sibling.
        const values = readSchedule();
        values[i] = value;
        saveSchedule(values);
      });
    };
    return input;
  });
  const sound = button(
    panel,
    "",
    () =>
      commit("Timer sounds", () => {
        const next = sound.ariaChecked !== "true";
        localStorage.setItem(alertsKey, String(next));
        if (next) unlockTimerSounds();
      }),
    "Timer sounds",
  );
  sound.role = "switch";
  const copy = add(sound, "span");
  add(copy, "strong", "Timer sounds");
  const description = add(
    copy,
    "span",
    "Chime when time’s up, a break ends or you finish a session. Background audio is separate.",
  );
  description.id = "timerSoundsDescription";
  sound.setAttribute("aria-describedby", description.id);
  add(sound, "span").ariaHidden = "true";
  function commit(label, write) {
    error.textContent = "";
    try {
      if (!editable()) throw new Error();
      write();
    } catch {
      error.textContent = `Couldn’t save ${label.toLowerCase()}. Your previous setting is unchanged.`;
    }
    refresh();
  }
  function refresh() {
    try {
      const values = readSchedule();
      sound.ariaChecked = String(enabled());
      fields.forEach(
        (input, i) => (input.value = input.defaultValue = values[i]),
      );
      panel.disabled = !editable();
    } catch {
      panel.disabled = true;
      fields.forEach((input) => (input.value = input.defaultValue));
      error.textContent = "Couldn’t read Focus settings on this device.";
    }
  }
  function collapse() {
    panel.hidden = panel.disabled = true;
    trigger.ariaExpanded = "false";
    trigger.disabled = !editable();
  }
  return collapse;
}
