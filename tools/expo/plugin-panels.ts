import type { SoundId } from "@/plugins/focus/ambience";
import type { FocusSession } from "@/plugins/focus/session";

import type { Item, Surface } from "./surface";

type Run = () => void;
type Sounds = readonly { id: SoundId; label: string }[];

function note(label: string): Item {
  return { label, disabled: true };
}

function soundRows(
  sounds: Sounds,
  current: SoundId | "off",
  choose: (sound: SoundId | "off") => void,
): Item[] {
  return [{ id: "off" as const, label: "Off" }, ...sounds].map(
    ({ id, label }) => ({
      header: id === "off" ? "Sound" : undefined,
      label,
      radio: true,
      checked: current === id,
      run: () => choose(id),
    }),
  );
}

export function picker(p: {
  title: string;
  replacing?: string;
  choice: string;
  setChoice: (value: string) => void;
  custom: string;
  setCustom: (value: string) => void;
  sound: SoundId | "off";
  setSound: (id: SoundId | "off") => void;
  sounds: Sounds;
  settings: FocusSession["settings"];
  disabled: boolean;
  submit: Run;
  close: Run;
}): Surface {
  const rows: Item[] = [
    {
      label: p.title,
      note: true,
      footer:
        p.replacing === undefined ? undefined : `Replaces: ${p.replacing}`,
    },
  ];
  for (const [value, label] of Object.entries({
    15: "15 min",
    25: "25 min",
    45: "45 min",
    60: "60 min",
    pomodoro: "Pomodoro",
    custom: "Custom",
  })) {
    rows.push({
      header: value === "15" ? "Session length" : undefined,
      label,
      radio: true,
      checked: p.choice === value,
      run: () => p.setChoice(value),
    });
  }
  if (p.choice === "custom")
    rows.push({
      label: "Minutes",
      input: {
        value: p.custom,
        placeholder: "Minutes",
        change: p.setCustom,
        submit: p.submit,
      },
    });
  if (p.choice === "pomodoro") {
    const { focusMinutes, breakMinutes, longBreakMinutes, rounds } = p.settings;
    rows.at(-1)!.footer =
      `${focusMinutes} min focus, ${breakMinutes} min break. ${longBreakMinutes} min break after ${rounds} ${rounds === 1 ? "round" : "rounds"}.`;
  }
  rows.push(...soundRows(p.sounds, p.sound, p.setSound));
  return {
    title: "Focus session",
    rows,
    close: p.close,
    tools: [
      { label: "Start", primary: true, disabled: p.disabled, run: p.submit },
    ],
  };
}

export function reflection(
  text: string,
  change: (value: string) => void,
  saving: boolean,
  save: Run,
  skip: Run,
): Surface {
  const disabled = saving || !text.trim();
  const submit = () => {
    if (!disabled) save();
  };
  const title = "How did it go?";
  return {
    title,
    tools: [
      { label: "Skip", group: "leading", disabled: saving, run: skip },
      { label: "Save", primary: true, disabled, run: submit },
    ],
    rows: [
      {
        label: title,
        prose: true,
        disabled: saving,
        input: {
          value: text,
          placeholder: "Add a reflection…",
          change,
          submit,
        },
      },
    ],
  };
}

export function soundPanel(
  sounds: Sounds,
  state: { sound: SoundId; on: boolean; volume: number },
  choose: (id: SoundId | "off") => void,
  volume: (value: number) => void,
  close: Run,
): Surface {
  return {
    title: "Focus sound",
    close,
    rows: [
      {
        label: `Volume · ${Math.round(state.volume * 100)}%`,
        slider: true,
        input: {
          value: String(state.volume),
          placeholder: "",
          change: (value) => volume(Number(value)),
        },
      },
      ...soundRows(sounds, state.on ? state.sound : "off", choose),
    ],
  };
}

export function focusBand(
  session: FocusSession,
  p: {
    timer: string;
    up: boolean;
    task: boolean;
    title: string;
    go: Run;
    done: Run;
    end: Run;
    pause: Run;
    extend: Run;
    next: Run;
    sound: string;
    playing: boolean;
    toggle: Run;
    choose: Run;
  },
) {
  const actions: { id: string; label: string; run: Run; pressed?: boolean }[] =
    [];
  function add(id: string, label: string, run: Run, pressed?: boolean) {
    actions.push({ id: `${session.id}:${id}`, label, run, pressed });
  }
  const ready = session.phase === "ready";
  const paused = session.pausedAt !== null;
  if (p.task) add("complete", "Complete focused task", p.done);
  add("return", `Go to ${p.title}`, p.go);
  if (session.phase === "focus") {
    add(
      "sound",
      `${p.playing ? "Pause" : "Play"} ${p.sound}`,
      p.toggle,
      p.playing,
    );
    add("choose", "Choose focus sound", p.choose);
  }
  if (ready) add("next", `Start round ${session.round + 1}`, p.next);
  if (p.up || session.phase !== "focus") add("done", "Done", p.done);
  if (p.up) add("extend", "+5 min", p.extend);
  else if (!ready)
    add(
      "pause",
      paused ? "Resume focus session" : "Pause focus session",
      p.pause,
      paused,
    );
  add("end", p.up ? "Let go" : "End focus session", p.end);
  return {
    kind: "focus" as const,
    title: ready ? "Ready" : p.timer + (paused ? " Paused" : ""),
    actions,
  };
}

export function imageEditor(
  mode: "alt" | "resize",
  description: string,
  setDescription: (value: string) => void,
  size: string,
  setSize: (value: string) => void,
  submit: Run,
  close: Run,
): Surface {
  const alt = mode === "alt";
  return {
    title: alt ? "Edit alt text" : "Resize image",
    close,
    rows: [
      alt
        ? {
            label: "Alt text",
            input: {
              value: description,
              placeholder: "Describe this image",
              submit,
              change: (value) =>
                setDescription(value.slice(0, 300).replace(/[[\]]/g, "")),
            },
          }
        : {
            label: `Outline width · ${size}%`,
            slider: true,
            input: {
              value: size,
              placeholder: "",
              change: (value) => setSize(String(Number(value))),
              submit,
            },
          },
    ],
    tools: [{ label: "Done", primary: true, run: submit }],
  };
}

type Display = "link" | "plain" | "embed";
const formats = [
  ["link", "Link Title"],
  ["plain", "Plain URL"],
  ["embed", "Embed"],
] as const;

export function paste(
  current: Display,
  supportsEmbed: boolean,
  mirrors: number,
  choose: (value: Display) => void,
  close: Run,
): Surface {
  const rows: Item[] = formats.map(([value, label]) => ({
    label,
    disabled: current === value || (value === "embed" && !supportsEmbed),
    run: () => choose(value),
  }));
  if (mirrors) rows.push(note(`Changes all ${mirrors + 1} instances`));
  return { title: "Paste as", rows, close };
}

export function link(p: {
  url: string;
  setUrl: (value: string) => void;
  label: string;
  setLabel: (value: string) => void;
  focus?: "url" | "label";
  display: Display;
  setDisplay: (value: Display) => void;
  showChoices: boolean;
  canEmbed: boolean;
  supportsEmbed: boolean;
  mirrorCount: number;
  disabled: boolean;
  submit: Run;
  close: Run;
}): Surface {
  const submit = () => {
    if (!p.disabled) p.submit();
  };
  const rows: Item[] = [
    {
      label: "URL",
      input: {
        value: p.url,
        placeholder: "https://…",
        change: p.setUrl,
        autofocus: p.focus === "url",
        submit,
      },
    },
  ];
  if (p.showChoices) {
    rows.push(note("Display as"));
    for (const [value, label] of formats) {
      const disabled = value === "embed" && !p.supportsEmbed;
      rows.push({
        label,
        disabled,
        checked: p.display === value,
        run: () => p.setDisplay(value),
        detail: !disabled
          ? undefined
          : p.canEmbed
            ? "This URL doesn’t support embeds."
            : "Embed needs a node with only one URL, without surrounding text.",
      });
    }
  }
  rows.push({
    label: "Title",
    disabled: p.display !== "link",
    input: {
      value: p.label,
      placeholder: "Use the page title",
      change: p.setLabel,
      autofocus: p.focus === "label",
      submit,
    },
  });
  if (p.mirrorCount)
    rows.push(note(`Changes all ${p.mirrorCount + 1} instances`));
  return {
    title: p.focus === "url" ? "Add link" : "Edit link",
    rows,
    close: p.close,
    tools: [{ label: "Done", disabled: p.disabled, run: submit }],
  };
}
