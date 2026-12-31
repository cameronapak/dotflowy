import {
  focusLengths,
  defaultSchedule,
  readSchedule,
  saveSchedule,
  unlockTimerSounds,
  chime,
} from "./focus-settings.js";
import { isBoolean, isFunction, isString } from "./predicates.js";
import { plugins } from "./preferences.js";

// Reflow the mounted window, not the book. An unmounted line's cached height
// is for a different wrap width now. Keep the same occurrence at the top, or
// the moving end of a visible selection when a second tab changes the size.
export function resizeReading({
  main,
  list,
  byId,
  visibleRows,
  rowAt,
  offsets,
  drawWindow,
}) {
  if (!list || !list.getClientRects().length) return;
  const floor = main.querySelector("header").getBoundingClientRect().bottom;
  const y = floor - list.getBoundingClientRect().top;
  const first = visibleRows[rowAt(y)];
  const inset = first && y - first.top;
  const sel = getSelection();
  let caret, before;
  if (
    list.contains(document.activeElement) &&
    document.activeElement.contains(sel.focusNode)
  ) {
    caret = document.createRange();
    caret.setStart(sel.focusNode, sel.focusOffset);
    caret.collapse(true);
    before = caret.getBoundingClientRect();
    if (
      !before.height ||
      before.top < floor ||
      before.bottom > main.getBoundingClientRect().bottom
    )
      caret = null;
  }
  // Let the root attribute take effect first. Read every mounted height in
  // one pass, then write offsets before the next ResizeObserver delivery.
  queueMicrotask(() => {
    const estimate = document.body.classList.contains("snapshot") ? 45 : 41;
    for (const row of byId.values())
      row.height = row.line?.isConnected
        ? row.line.getBoundingClientRect().height + 1
        : estimate;
    offsets(0);
    for (const line of list.children)
      line.style.top = byId.get(+line.dataset.id).top + "px";
    if (caret) main.scrollBy(0, caret.getBoundingClientRect().top - before.top);
    else if (first && inset >= 0)
      main.scrollBy(0, first.top + Math.min(inset, first.height - 1) - y);
    drawWindow();
  });
}

const preference = "dotflowy:pilot:scribble";

export function installScribble() {
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.textContent = "Scribble";
  toggle.title =
    "Draw strokes instead of words. Some characters may still be readable.";
  function show(enabled) {
    document.documentElement.classList.toggle("scribble", enabled);
    toggle.setAttribute("aria-pressed", String(enabled));
  }
  function restore() {
    try {
      show(localStorage.getItem(preference) === "true");
    } catch {
      show(false);
    }
  }
  restore();
  addEventListener("storage", (event) => {
    if (event.key === preference || event.key === null) restore();
  });
  toggle.onclick = () => {
    const enabled = toggle.getAttribute("aria-pressed") !== "true";
    show(enabled);
    try {
      localStorage.setItem(preference, String(enabled));
    } catch {
      /* Keep the current page usable without storage. */
    }
  };
  // Navigation addresses Scribble as the first control, even if the
  // appearance picker mounted while the local book was opening.
  document.querySelector("#modes").prepend(toggle);
}

// WASM recognizes the complete note. Only canonical destinations may leave the page.
const providers = [
  [
    "YouTube",
    /^https:\/\/www\.youtube\.com\/embed\/([\w-]{11})$/,
    (id) => `https://www.youtube.com/watch?v=${id}`,
  ],
  [
    "Vimeo",
    /^https:\/\/player\.vimeo\.com\/video\/(\d+)(?:\?h=([a-zA-Z0-9]+))?$/,
    (id, hash) => `https://vimeo.com/${id}${hash ? "/" + hash : ""}`,
  ],
  [
    "Spotify",
    /^https:\/\/open\.spotify\.com\/embed\/(album|artist|episode|playlist|show|track)\/([a-zA-Z0-9]+)$/,
    (type, id) => `https://open.spotify.com/${type}/${id}`,
  ],
  ["X", /^https:\/\/x\.com\/[\w]{1,15}\/status\/\d+$/],
];

export function offerPlayer(media, src, allowed = () => true) {
  for (const [provider, pattern, destination] of providers) {
    const match = pattern.exec(src);
    if (!match) continue;
    // No external href for the browser to speculate on before a click.
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = `Open on ${provider} ↗`;
    const url = destination ? destination(...match.slice(1)) : src;
    open.onclick = (event) => {
      if (allowed(event)) window.open(url, "_blank", "noopener,noreferrer");
    };
    media.append(open);
    if (!destination) return;

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.textContent = `Load ${provider} player`;
    toggle.setAttribute("aria-expanded", "false");
    const hint = document.createElement("small");
    hint.id = media.id === "media" ? "playerHint" : media.id + "Hint";
    hint.textContent = `Loading shares your IP address with ${provider} and may use cookies.`;
    toggle.setAttribute("aria-describedby", hint.id);
    media.prepend(hint, toggle);
    let frame;
    toggle.onclick = (event) => {
      if (frame) {
        frame.remove();
        frame = null;
        toggle.textContent = `Load ${provider} player`;
        toggle.setAttribute("aria-expanded", "false");
        return;
      }
      if (!allowed(event)) return;
      frame = document.createElement("iframe");
      frame.title = `${provider} player`;
      frame.sandbox = "allow-scripts allow-same-origin allow-presentation";
      frame.allow = "encrypted-media; fullscreen; picture-in-picture";
      // YouTube requires an origin. Never send the note path or query.
      frame.referrerPolicy =
        provider === "YouTube" ? "strict-origin" : "no-referrer";
      if (provider === "Spotify")
        frame.style.height = ["track", "episode"].includes(match[1])
          ? "152px"
          : "352px";
      frame.src = src;
      media.append(frame);
      toggle.textContent = `Remove ${provider} player`;
      toggle.setAttribute("aria-expanded", "true");
    };
    return;
  }
}

export function installModes(w) {
  installScribble();
  if (!w.blood_ios_embed) return () => {};
  const media = document.querySelector("#media");
  const limit = 16384,
    capacity = 2048;
  const input = w.blood_alloc(limit * 2 + capacity, 16),
    output = input + limit * 2;
  const decoder = new TextDecoder();
  let lastText, lastId;
  return (text, activeId) => {
    if (!plugins.embeds) text = "";
    if (text === lastText && activeId === lastId) return;
    lastText = text;
    lastId = activeId;
    media.replaceChildren();
    if (!input || !text || text.length > limit) return;
    const units = new Uint16Array(w.memory.buffer, input, text.length);
    for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
    const size = w.blood_ios_embed(input, text.length, output, capacity);
    if (size > 0 && size <= capacity)
      offerPlayer(
        media,
        decoder.decode(new Uint8Array(w.memory.buffer, output, size)),
      );
  };
}

const inRange = (value, max) =>
  Number.isInteger(value) && value >= 1 && value <= max;
function validSession(saved) {
  const t = saved?.clock;
  if (
    !Array.isArray(t) ||
    t.length !== 11 ||
    !t.every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff)
  )
    return false;
  const [
    phase,
    deadline,
    paused,
    round,
    mode,
    ,
    since,
    id,
    short,
    long,
    rounds,
  ] = t;
  return (
    inRange(phase, 4) &&
    deadline &&
    round &&
    id &&
    mode <= 1 &&
    (mode || (round === 1 && phase !== 2 && phase !== 3)) &&
    (!paused || phase <= 2) &&
    !!since === (phase === 1 && !paused) &&
    inRange(saved.minutes, mode ? 240 : 1440) &&
    inRange(short, 240) &&
    inRange(long, 240) &&
    inRange(rounds, 12) &&
    isString(saved.draft) &&
    saved.draft.length <= 2048 &&
    (!saved.draft || phase === 4) &&
    (!saved.inserted || (saved.draft && inRange(saved.inserted, 0xffffffff)))
  );
}

// Standalone port of src/plugins/focus/ambience.ts. Generate only the chosen
// sound, at the device's sample rate, without a fetch or a bundled audio file.
export const sounds = {
  tick: { label: "Clock tick", level: 0.9, generate: clockTick },
  rain: { label: "Rain", level: 0.55, generate: rain },
  brown: { label: "Brown noise", level: 0.6, generate: brown },
};
const white = () => Math.random() * 2 - 1;
function biquad(type, frequency, q, rate) {
  const w = (2 * Math.PI * frequency) / rate;
  const alpha = Math.sin(w) / (2 * q),
    cos = Math.cos(w),
    a0 = 1 + alpha;
  const a1 = (-2 * cos) / a0,
    a2 = (1 - alpha) / a0;
  const b0 =
    type === "lowpass"
      ? (1 - cos) / 2 / a0
      : type === "highpass"
        ? (1 + cos) / 2 / a0
        : alpha / a0;
  const b1 = type === "lowpass" ? 2 * b0 : type === "highpass" ? -2 * b0 : 0;
  const b2 = type === "bandpass" ? -b0 : b0;
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  return (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}
function seamless(ctx, seconds, targetRms, render) {
  const rate = ctx.sampleRate,
    length = Math.round(seconds * rate);
  // Fold one extra second over the beginning with an equal-power fade.
  const raw = [
    new Float32Array(length + rate),
    new Float32Array(length + rate),
  ];
  render(raw, length + rate, rate);
  const buffer = ctx.createBuffer(2, length, rate);
  let sum = 0;
  for (const [ch, src] of raw.entries()) {
    const out = buffer.getChannelData(ch);
    out.set(src.subarray(0, length));
    for (let i = 0; i < rate; i++) {
      const t = i / rate;
      out[i] = src[i] * Math.sqrt(t) + src[length + i] * Math.sqrt(1 - t);
    }
    for (let i = 0; i < length; i++) sum += out[i] ** 2;
  }
  const scale = targetRms / Math.sqrt(sum / (2 * length) || 1);
  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++)
      out[i] = Math.max(-1, Math.min(1, out[i] * scale));
  }
  return buffer;
}
function brown(ctx) {
  return seamless(ctx, 12, 0.14, (out, n, rate) => {
    for (const data of out) {
      let last = 0;
      const lp = biquad("lowpass", 900, 0.7, rate);
      for (let i = 0; i < n; i++) {
        last = (last + 0.02 * white()) / 1.02;
        data[i] = lp(last);
      }
    }
  });
}
function rain(ctx) {
  return seamless(ctx, 20, 0.12, (out, n, rate) => {
    const wobble = Math.random() * Math.PI * 2;
    for (const [ch, data] of out.entries()) {
      const hp = biquad("highpass", 500, 0.7, rate),
        lp = biquad("lowpass", 6000, 0.7, rate);
      let rumble = 0;
      for (let i = 0; i < n; i++) {
        const swell = 0.85 + 0.15 * Math.sin((i / rate) * 0.9 + wobble + ch);
        rumble = (rumble + 0.02 * white()) / 1.02;
        data[i] = lp(hp(white())) * 0.35 * swell + rumble * 0.9;
      }
    }
    // Diffuse taps behind the occasional rising bubble tone.
    const add = (at, sample, pan) => {
      if (at >= n) return;
      out[0][at] += sample * Math.sqrt(1 - pan);
      out[1][at] += sample * Math.sqrt(pan);
    };
    const gap = (perSecond) =>
      Math.max(1, Math.round((-Math.log(Math.random()) * rate) / perSecond));
    for (let t = 0; t < n; t += gap(90)) {
      const pan = Math.random(),
        amp = Math.exp(white() * 0.9) * 0.18;
      const bp = biquad("bandpass", 2500 + Math.random() * 4500, 2, rate);
      for (let i = 0; i < Math.round(rate * 0.01); i++)
        add(t + i, bp(i === 0 ? 1 : 0) * amp * 8, pan);
    }
    for (let t = 0; t < n; t += gap(3)) {
      const pan = 0.2 + Math.random() * 0.6,
        amp = 0.15 + Math.random() * 0.25;
      const from = 900 + Math.random() * 1400;
      let phase = 0;
      for (let i = 0; i < Math.round(rate * 0.05); i++) {
        const time = i / rate;
        phase += (from * (1 + 1.2 * Math.min(1, time / 0.02))) / rate;
        add(
          t + i,
          Math.sin(2 * Math.PI * phase) * Math.exp(-time / 0.012) * amp,
          pan,
        );
      }
    }
  });
}
function clockTick(ctx) {
  const rate = ctx.sampleRate,
    buffer = ctx.createBuffer(2, rate, rate);
  const data = buffer.getChannelData(0),
    bp = biquad("bandpass", 3800, 6, rate);
  let peak = 0;
  for (let i = 0; i < Math.round(rate * 0.06); i++) {
    const t = i / rate;
    const noise = bp(white()) * Math.exp(-t / 0.0025) * 2.2;
    const ring = Math.sin(2 * Math.PI * 1900 * t) * Math.exp(-t / 0.012) * 0.35;
    const knock = Math.sin(2 * Math.PI * 420 * t) * Math.exp(-t / 0.008) * 0.25;
    data[i] = noise + ring + knock;
    peak = Math.max(peak, Math.abs(data[i]));
  }
  for (let i = 0; i < rate; i++) data[i] = (data[i] / peak) * 0.5;
  buffer.getChannelData(1).set(data);
  return buffer;
}

function focusAudio({ add, button }, dialog, options) {
  const key = "dotflowy:pilot:focus-sound";
  const available = isFunction(globalThis.AudioContext) && !!navigator.locks;
  let sound = "rain",
    volume = 0.5,
    autoStart = false,
    choice;
  function load() {
    try {
      const prefs = JSON.parse(localStorage.getItem(key));
      if (
        prefs &&
        Object.hasOwn(sounds, prefs.sound) &&
        isBoolean(prefs.autoStart) &&
        Number.isFinite(prefs.volume) &&
        prefs.volume >= 0 &&
        prefs.volume <= 1
      ) {
        ({ sound, volume, autoStart } = prefs);
      }
    } catch {
      /* Storage is optional. */
    }
  }
  function save() {
    try {
      localStorage.setItem(key, JSON.stringify({ sound, volume, autoStart }));
    } catch {
      /* Tab only. */
    }
  }
  load();
  const field = add(options, "fieldset");
  field.hidden = !available;
  add(field, "legend", "Background audio");
  const choices = add(field, "div");
  choices.role = "group";
  choices.ariaLabel = "Background audio";
  function choose(id) {
    choice = id;
    for (const option of choices.children)
      option.ariaPressed = String(option.value === id);
  }
  for (const [id, { label }] of Object.entries({
    off: { label: "Off" },
    ...sounds,
  })) {
    const option = button(choices, label, () => choose(id));
    option.type = "button";
    option.value = id;
  }

  const menu = dialog("Background audio");
  menu.id = "focusSound";
  const header = add(menu, "header");
  add(header, "strong", "Background audio");
  button(header, "Done", () => menu.close());
  const list = add(menu, "section");
  for (const [id, { label }] of Object.entries(sounds))
    button(list, label, () => play(id)).value = id;
  const slider = add(add(menu, "label", "Volume"), "input");
  Object.assign(slider, {
    type: "range",
    min: 0,
    max: 1,
    step: 0.01,
    ariaLabel: "Background audio volume",
  });
  slider.oninput = () => {
    volume = slider.valueAsNumber;
    save();
    master?.gain.setTargetAtTime(volume ** 2, ctx.currentTime, 0.05);
  };
  // Hugeicons: VolumeHigh, VolumeOff and ArrowDown01.
  const icon = (path) =>
    `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  const high = icon(
    "M14 14.81V9.19C14 6.04 14 4.47 13.07 4.08C12.15 3.69 11.06 4.8 8.88 7.02C7.75 8.17 7.11 8.43 5.51 8.43C4.1 8.43 3.4 8.43 2.9 8.77C1.85 9.49 2 10.88 2 12S1.85 14.51 2.9 15.23C3.4 15.57 4.1 15.57 5.51 15.57C7.11 15.57 7.75 15.83 8.88 16.98C11.06 19.2 12.15 20.31 13.07 19.92C14 19.53 14 17.96 14 14.81ZM17 9C18.33 10.75 18.33 13.25 17 15M20 7C22.67 9.92 22.67 14.08 20 17",
  );
  const off = icon(
    "M22 22L2 2M17 10C17.63 10.77 18 11.71 18 12.72C18 13.16 17.93 13.59 17.8 14M20 8C21.25 9.23 22 10.8 22 12.5C22 13.92 21.48 15.24 20.59 16.35M14 14C14 17.15 14 19.53 13.07 19.92C12.15 20.31 11.06 19.2 8.88 16.98C7.75 15.83 7.11 15.57 5.5 15.57C4.39 15.57 3.03 15.72 2.34 14.66C2 14.15 2 13.43 2 12C2 10.57 2 9.85 2.34 9.34C3.03 8.28 4.39 8.43 5.5 8.43C6.61 8.43 7.36 8.44 7.96 7.96M14 9.5C14 6.35 14.03 4.47 13.1 4.08C12.33 3.75 11.53 4.47 10 6",
  );
  const controls = document.createElement("div");
  controls.className = "focusAudio";
  const toggle = button(controls, "", () => (claim ? stop() : play(sound)));
  const more = button(controls, "", null, "Choose background audio");
  more.ariaHasPopup = "dialog";
  more.title = more.ariaLabel;
  more.ariaExpanded = "false";
  more.setAttribute("aria-controls", menu.id);
  more.innerHTML = icon("M18 9S13.58 15 12 15S6 9 6 9");
  const desktop = matchMedia("(min-width:768px)");
  function closeMenu() {
    if (menu.open) menu.close();
    if (menu.popover && menu.matches(":popover-open")) menu.hidePopover();
  }
  function positionMenu() {
    const { right, bottom } = more.getBoundingClientRect();
    menu.style.setProperty("--edge", `${innerWidth - right}px`);
    menu.style.setProperty("--below", `${bottom + 8}px`);
  }
  function layoutMenu() {
    closeMenu();
    // Native auto popovers dismiss on Escape, trigger activation or outside
    // press without consuming the action behind them. Only the sheet is modal.
    const popup = desktop.matches && "showPopover" in menu;
    menu.popover = popup ? "auto" : null;
    more.popoverTargetElement = popup ? menu : null;
    more.onclick = popup
      ? null
      : () => {
          menu.showModal();
          more.ariaExpanded = "true";
        };
  }
  menu.onbeforetoggle = (e) => {
    more.ariaExpanded = String(e.newState === "open");
    if (menu.popover && e.newState === "open") {
      positionMenu();
      for (const option of list.children)
        option.autofocus = option.value === sound;
    }
  };
  menu.onclose = () => {
    more.ariaExpanded = "false";
  };
  menu.onclick = (e) => {
    if (!menu.open || e.target !== menu) return;
    const r = menu.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      menu.close();
  };
  desktop.onchange = layoutMenu;
  addEventListener("resize", () => {
    if (menu.popover && menu.matches(":popover-open")) positionMenu();
  });
  layoutMenu();
  function update() {
    const label = sounds[sound].label;
    toggle.title = toggle.ariaLabel = `${claim ? "Pause" : "Play"} ${label}`;
    toggle.ariaPressed = String(!!claim);
    toggle.innerHTML = (claim ? high : off) + `<span>${label}</span>`;
    for (const option of list.children)
      option.ariaPressed = String(!!claim && option.value === sound);
    slider.value = volume;
  }

  const buffers = new Map();
  let ctx, master, current, suspend, claim, deadline, running, overtime;
  function apply() {
    const next = claim?.owned && running ? sound : null;
    if (!ctx || (current?.id === next && current.deadline === deadline)) return;
    if (current) {
      const { gain, source } = current,
        now = ctx.currentTime;
      const fade = next ? 0.8 : 0.5;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(gain.value, now);
      gain.linearRampToValueAtTime(0, now + fade);
      source.stop(now + fade + 0.05);
      current = null;
    }
    clearTimeout(suspend);
    if (!next) {
      suspend = setTimeout(() => {
        if (!current) void ctx.suspend();
      }, 900);
      return;
    }
    const owner = claim;
    void ctx.resume().catch(() => {
      if (claim === owner) stop();
    });
    if (!buffers.has(next)) buffers.set(next, sounds[next].generate(ctx));
    const source = ctx.createBufferSource(),
      node = ctx.createGain();
    source.buffer = buffers.get(next);
    source.loop = true;
    source.connect(node).connect(master);
    const now = ctx.currentTime,
      wall = Date.now() / 1000;
    node.gain.setValueAtTime(0, now);
    node.gain.linearRampToValueAtTime(
      sounds[next].level,
      now + (next === "tick" ? 0.05 : 1.2),
    );
    source.start(
      0,
      next === "tick" ? wall % 1 : Math.random() * source.buffer.duration,
    );
    // The audio thread must stop even when a hidden tab's interval is throttled.
    if (!overtime) source.stop(now + Math.max(0, deadline - wall));
    current = { id: next, source, gain: node.gain, deadline };
  }
  function stop() {
    if (!claim) return;
    const previous = claim;
    claim = null;
    apply();
    // Cut off even a crossfade before another tab can acquire the lock.
    master?.disconnect();
    master = null;
    previous.release();
    update();
  }
  const channel =
    available && isFunction(globalThis.BroadcastChannel)
      ? new BroadcastChannel(key)
      : null;
  if (channel) channel.onmessage = stop;
  addEventListener("pagehide", stop);
  function play(id) {
    if (!running || !available) return;
    sound = id;
    save();
    if (claim) {
      apply();
      update();
      return;
    }
    // Unlock synchronously on Start/Play, never on restore or a storage event.
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const owner = (claim = { release, owned: false });
    const failed = () => {
      if (claim === owner) stop();
    };
    try {
      ctx ??= new AudioContext({ latencyHint: "playback" });
      clearTimeout(suspend);
      void ctx.resume().catch(failed);
      if (navigator.audioSession) navigator.audioSession.type = "playback";
      channel?.postMessage("claim");
      // The message requests handoff. Only the exclusive lock permits playback.
      const request = channel
        ? { signal: AbortSignal.timeout(3000) }
        : { ifAvailable: true };
      void navigator.locks
        .request(key, request, (lock) => {
          if (!lock || claim !== owner) return failed();
          master = ctx.createGain();
          master.gain.value = volume ** 2;
          master.connect(ctx.destination);
          owner.owned = true;
          apply();
          return held;
        })
        .catch(failed);
      update();
    } catch {
      failed();
    }
  }
  return {
    prepare() {
      load();
      choose(autoStart ? sound : "off");
    },
    start() {
      if (!available) return;
      autoStart = choice !== "off";
      if (autoStart) play(choice);
      else save();
    },
    attach(summary) {
      if (!available) return;
      if (!claim) load();
      update();
      summary.append(controls);
    },
    stop,
    follow(phase, end, paused, expired) {
      const changed = end !== deadline || running !== (phase === 1 && !paused);
      running = phase === 1 && !paused;
      deadline = end;
      if (!phase || phase === 4 || (expired && !overtime)) stop();
      if (!running || expired !== overtime) closeMenu();
      overtime = expired;
      if (claim && changed) apply();
    },
  };
}

function modeDialog(add, label) {
  const el = add(document.body, "dialog");
  el.className = "mode";
  el.setAttribute("aria-label", label);
  return el;
}

export function outlineModes(w, book, host) {
  const { add, button, rows, active, visit, preview } = host;
  const row = host.row ?? ((id) => rows().find((r) => r.id === id));
  const modes = document.querySelector("#modes");
  const title = (id) =>
    id
      ? row(id)?.value || "Untitled"
      : document.querySelector("h1").textContent;
  const dialog = (label) => modeDialog(add, label);
  const sources = dialog("Find by source");
  const names = ["", "Amp", "YouTube", "Spotify"];
  function origin(parent, id, interactive = true) {
    const kind = w.blood_ios_origin(id);
    if (!kind) return;
    const name = names[kind];
    const label = `Find all notes from ${name}`;
    const mark = interactive
      ? button(
          parent,
          "",
          () => {
            sources.replaceChildren();
            const header = add(sources, "header");
            add(header, "strong", `from:${name.toLowerCase()}`);
            button(header, "Close", () => sources.close());
            for (const r of rows())
              if (w.blood_ios_origin(r.id) === kind) {
                button(sources, r.value, () => {
                  sources.close();
                  visit(r.id);
                }).className = "result";
              }
            sources.showModal();
          },
          label,
        )
      : add(parent, "span");
    mark.dataset.origin = name;
    mark.title = kind === 1 ? "Created by Amp · Agent" : `From ${name}`;
    // Fixed-width muted marks, outside the editable source and its offsets.
    mark.innerHTML = [
      null,
      "<b>Amp</b>",
      '<svg viewBox="0 0 20 20"><path fill-rule="evenodd" d="M1 10Q1 4 4 4Q10 3 16 4Q19 4 19 10T16 16Q10 17 4 16Q1 16 1 10M8 7V13L13 10Z"/></svg>',
      '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="9"/><path d="M4 7Q10 5 16 8M5 10Q10 8 15 11M6 13Q10 11.5 14 14" fill="none" stroke="var(--background)" stroke-width="1.5" stroke-linecap="round"/></svg>',
    ][kind];
  }

  const present = (id) =>
    presentation(w, book, id, rows().length, {
      add,
      button,
      origin,
      title,
      paint(item, key) {
        const current = row(key);
        if (current?.done) item.className = "finished";
        if (!key || !current.raw) add(item, "span", title(key));
        else item.append(preview(current.raw, true));
      },
    });
  button(
    modes,
    "Present",
    () => present(host.root?.() ?? 0),
    "Present this page",
  );

  const focus = button(modes, "Focus", () => session.open(active()));
  focus.ariaHasPopup = "dialog";
  focus.hidden = !plugins.focus;
  const session = focusSessions(w, { ...host, row, focus });
  return {
    origin,
    present,
    focusNotice: session.focusNotice,
    applyFocus: session.applyFocus,
    commands() {
      const actions = [["Present", () => present(active())]];
      if (!focus.hidden) actions.push(["Focus session…", () => focus.click()]);
      return actions;
    },
    refresh: session.refresh,
  };
}

function presentationSettings(top, add, button, display, refresh) {
  // A separate modal keeps slide gestures and shortcuts out of the sheet.
  const dialog = modeDialog(add, "Presentation settings");
  dialog.className = "sheet";
  dialog.id = "deckSettings";
  dialog.setAttribute("closedby", "any");
  const trigger = button(
    top,
    "Settings",
    () => {
      dialog.showModal();
      scroll.scrollTop = 0;
    },
    dialog.ariaLabel,
  );
  trigger.ariaHasPopup = "dialog";
  dialog.onclose = () => trigger.focus({ preventScroll: true });
  const header = add(dialog, "header");
  add(header, "h2", "Show in presentations");
  button(header, "Done", () => dialog.close());
  const scroll = add(dialog, "section");
  add(scroll, "p", "These settings apply on this device.");
  const group = add(scroll, "div");
  const error = add(dialog, "output");
  error.role = "alert";
  for (const [id, name, description] of [
    ["origins", "Source icons", "Which AI or app created a node"],
    ["mirrors", "Mirror counts", "How many places a node appears in"],
    ["parent", "Parent", "A link above the title to zoom out"],
    ["progress", "Progress", "Current step and total steps"],
  ]) {
    const key = "dotflowy:pilot:presentation:" + id;
    try {
      const saved = localStorage.getItem(key);
      if (saved === "on" || saved === "off") display[id] = saved === "on";
    } catch {
      /* Keep the default. */
    }
    const toggle = button(
      group,
      "",
      () => {
        const enabled = !display[id];
        try {
          localStorage.setItem(key, enabled ? "on" : "off");
          error.textContent = "";
        } catch {
          error.textContent =
            "Couldn’t save this setting. It only applies to this presentation.";
        }
        display[id] = enabled;
        toggle.ariaChecked = String(enabled);
        refresh();
      },
      name,
    );
    toggle.role = "switch";
    toggle.ariaChecked = String(display[id]);
    const copy = add(toggle, "span");
    add(copy, "strong", name);
    add(copy, "span", description).id = "present-" + id;
    toggle.setAttribute("aria-describedby", "present-" + id);
    add(toggle, "span").ariaHidden = "true";
  }
  return { dialog, trigger };
}

// Blood owns the sequence. The two editors supply different row readers:
// imported keys are neither fixture provenance IDs nor positions in the list.
export function presentation(
  w,
  book,
  root,
  size,
  { add, button, origin, title, paint, valid, release, display },
) {
  const inspect = 0,
    previous = 1,
    advance = 2,
    parentAction = 3,
    enter = 4;
  const deck = modeDialog(add, "Presentation");
  deck.id = "deck";
  const top = add(deck, "header");
  const icons =
    origin &&
    button(top, "App icons", () => {
      icons.ariaPressed = String(icons.ariaPressed !== "true");
      show();
    });
  if (icons) icons.ariaPressed = "false";
  const settings =
    display && presentationSettings(top, add, button, display, () => show());
  button(top, "Exit", () => deck.close(), "Exit presentation");
  const stage = add(deck, "section"),
    footer = add(deck, "footer");
  const prev = button(footer, "←", () => show(previous), "Previous");
  const count = add(footer, "span");
  count.ariaHidden = "true";
  const announcement = add(deck, "span");
  announcement.role = "status";
  announcement.ariaLive = "polite";
  announcement.ariaAtomic = "true";
  const next = button(
    footer,
    "→",
    () => (forward ? show(advance) : deck.close()),
    "Next",
  );
  const labels = ["Finish", "Next", "Zoom in", "Zoom out", "Return"];
  const capacity = Math.max(5, size + 3),
    buffer = w.blood_alloc(capacity * 4, 16);
  const pilotHeadings = display ? null : [];
  let step = 0,
    total,
    forward,
    currentHeading,
    pilotParent,
    touch;
  const observer = new MutationObserver(() => {
    if (!valid()) stop();
  });
  if (valid)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  deck.onclose = () => {
    observer.disconnect();
    settings?.dialog.remove();
    deck.remove();
    if (buffer) w.blood_free(buffer, capacity * 4);
    release?.();
  };
  function stop() {
    if (settings) {
      settings.trigger.disabled = true;
      settings.dialog.close();
    }
    stage.role = "alert";
    stage.textContent = document.documentElement.classList.contains("scribble")
      ? "Presentation stopped. Turn off Scribble before presenting."
      : "Presentation stopped. Check the outline and try again.";
    prev.disabled = next.disabled = true;
    count.textContent = announcement.textContent = "";
    touch = null;
    top.lastChild.focus();
  }
  function show(action = inspect, occurrence = 0) {
    if (!deck.open || next.disabled || (action && settings?.dialog.open))
      return;
    if (!buffer || (valid && !valid())) return stop();
    try {
      render(action, occurrence);
    } catch {
      stop();
    }
  }
  function render(action, occurrence) {
    let index = step,
      parentStep,
      upcoming,
      expected;
    if (display) {
      // Only the snapshot owns a plan. Inspect, previous, advance, parent and
      // enter all use its current cursor, never a guessed destination step.
      new Uint32Array(w.memory.buffer, buffer, 5).fill(0xffffffff);
      if (
        w.blood_ios_slide_nav(book, step, action, occurrence, buffer, 5) !== 1
      )
        return stop();
      [index, parentStep, forward, upcoming, expected] = new Uint32Array(
        w.memory.buffer,
        buffer,
        5,
      );
      if (
        (action === inspect && index !== step) ||
        (total && index >= total) ||
        !labels[forward] ||
        (forward === 2) !== !!upcoming
      )
        return stop();
    } else {
      // The original pilot passes a live book, not a plan.
      if (action === previous) index--;
      if (action === advance) index++;
      if (action === parentAction) index = pilotParent;
    }
    // An invalid root or short write must never replay a previous slide.
    new Uint32Array(w.memory.buffer, buffer, 3)[2] = 0xffffffff;
    const length = w.blood_ios_slide(book, root, index, buffer, capacity);
    const data = new Uint32Array(w.memory.buffer, buffer, capacity);
    const [heading, parent, n] = data;
    if (
      !length ||
      (total && length !== total) ||
      n > size ||
      (!index && (heading !== root || n))
    )
      return stop();
    total = length;
    // Copy before any row lookup can grow WASM memory.
    const points = data.slice(3, 3 + n);
    if (display) {
      if (
        expected !== heading ||
        parentStep > total ||
        !!parentStep !== (heading !== root)
      )
        return stop();
    } else {
      pilotParent = pilotHeadings.lastIndexOf(parent, index - 1);
      if (heading !== root && pilotParent < 0) return stop();
      pilotHeadings[index] = heading;
      forward = Number(index + 1 < total);
    }
    const sameHeading = heading === currentHeading;
    currentHeading = heading;
    step = index;
    touch = null;
    const scroll = settings?.dialog.open ? stage.scrollTop : 0;
    stage.replaceChildren();
    if (heading !== root && display?.parent !== false) {
      const crumb = button(stage, "‹ " + title(parent), () => {
        if (stage.contains(crumb)) show(parentAction);
      });
      crumb.className = "crumb";
    }
    let digits = 1;
    function point(id, type) {
      const item = add(stage, type);
      if (icons?.ariaPressed === "true" && id) origin(item, id, false);
      paint(item, id);
      if (type === "div" && item.dataset.ordinal)
        digits = Math.max(digits, item.dataset.ordinal.length - 1);
      return item;
    }
    const headingEl = point(heading, "h2");
    let target;
    for (const id of points) {
      const row = point(id, "div");
      if (!display || !w.blood_ios_slide_branch(book, id)) continue;
      // Use only the redacted, rendered text, including for accessible names.
      const zoom = button(row, "", null, `Zoom into ${row.textContent}`);
      zoom.className = "slideBranch";
      // Activate from the whole row without covering selectable text or
      // taking the swipe area away from touch users.
      row.onclick = (e) => {
        if (
          stage.contains(row) &&
          (zoom.contains(e.target) || getSelection().isCollapsed)
        )
          show(enter, id);
      };
      // Hugeicons Free ArrowRight01, matching the app's chevron.
      zoom.innerHTML =
        '<svg aria-hidden="true" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M9.00005 6C9.00005 6 15 10.4189 15 12C15 13.5812 9 18 9 18"/></svg>';
      if (id === upcoming) {
        zoom.setAttribute("aria-description", "Up next");
        target = row;
      }
    }
    if (upcoming && !target) return stop();
    stage.style.setProperty("--digits", digits);
    prev.disabled = !step;
    const progress = display?.progress !== false;
    count.textContent = progress ? `${step + 1} / ${total}` : "";
    // Announce only the new point and its context, never hidden editor runs
    // from the original pilot or a whole stack of previously revealed rows.
    const summary = progress ? [`Step ${step + 1} of ${total}`] : [];
    if (!origin) {
      summary.push(headingEl.textContent);
      if (n) summary.push(stage.lastChild.textContent);
    }
    announcement.textContent = summary
      .map((s) => (s.length > 240 ? "Long note" : s))
      .join(". ");
    next.ariaLabel = labels[forward];
    next.textContent = display || !forward ? labels[forward] : "→";
    stage.scrollTop = scroll;
    if (settings?.dialog.open) return;
    // Don't scroll away from a new reveal just because an earlier sibling is
    // up next. On returning to an overview, bring that sibling into view.
    if (n)
      (sameHeading || !target ? stage.lastChild : target).scrollIntoView({
        block: "nearest",
      });
    // A replaced breadcrumb or newly disabled Previous can send keyboard
    // focus to the document. Touch WebKit can do the same after a tap.
    if (
      !deck.contains(document.activeElement) ||
      (prev.disabled && document.activeElement === prev)
    )
      next.focus({ preventScroll: true });
  }
  // The space above and below a short slide belongs to the gesture area.
  // Leave controls, pinch zoom, text selection and vertical scrolling alone.
  deck.addEventListener(
    "touchstart",
    (e) => {
      touch =
        e.touches.length === 1 && !e.target.closest("header,footer,button")
          ? { start: e.touches[0], scroll: stage.scrollTop }
          : null;
    },
    { passive: true },
  );
  deck.addEventListener("touchcancel", () => (touch = null), { passive: true });
  deck.addEventListener(
    "touchend",
    (e) => {
      const gesture = touch;
      touch = null;
      if (
        !gesture ||
        e.touches.length ||
        e.changedTouches.length !== 1 ||
        stage.scrollTop !== gesture.scroll
      )
        return;
      const { start } = gesture,
        end = e.changedTouches[0];
      const selection = getSelection();
      if (
        start.identifier !== end.identifier ||
        (!selection.isCollapsed && stage.contains(selection.anchorNode))
      )
        return;
      const dx = end.clientX - start.clientX;
      if (
        Math.abs(dx) > Math.max(50, Math.abs(end.clientY - start.clientY) * 1.5)
      ) {
        if (dx > 0) prev.click();
        else if (forward) next.click(); // A swipe past the last step never activates Finish.
      }
    },
    { passive: true },
  );
  deck.onkeydown = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    if (["ArrowRight", "PageDown"].includes(e.key)) {
      if (origin || forward) next.click();
    } else if (["ArrowLeft", "PageUp"].includes(e.key)) prev.click();
    else return;
    e.preventDefault();
  };
  next.autofocus = true;
  deck.showModal();
  show();
}

// A snapshot supplies its own target identity and capture, not fixture
// provenance, presentation or the ordinary pilot's first-child mutation.
export function focusSessions(w, host) {
  const { add, button, rows, visit, reflect, snapshot, focus } = host;
  const dialog = (label) => modeDialog(add, label);
  let selected, target;
  const row = (id) => host.row(id, target);
  const title = (id) => row(id)?.value || "Untitled";
  const picker = dialog("Focus session");
  picker.id = "focusPicker";
  const band = document.createElement("section");
  band.id = "focusBand";
  band.ariaLabel = "Focus session";
  band.hidden = true;
  // Blurring the editor expands the compact band. Don't move a control
  // between the press and the click, or a touch on Pause can miss entirely.
  band.onmousedown = (e) => {
    if (
      (document.activeElement.id === "note" ||
        (snapshot && document.activeElement.isContentEditable)) &&
      e.target.closest("button")
    )
      e.preventDefault();
  };
  const header = document.querySelector("main>header");
  if (snapshot) header.append(band);
  else header.after(band);
  // Keep the live region mounted across band rebuilds. Never put the ticking
  // clock or the (possibly private) subject inside the announcement.
  const timeUp = add(document.body, "span");
  timeUp.id = "focusAlert";
  timeUp.role = "alert";
  const state = w.blood_alloc(11 * 4, 16);
  const clock = () => new Uint32Array(w.memory.buffer, state, 11);
  clock().fill(0);
  const local = document.querySelector("#localState");
  const sessionKey =
    host.storage && !host.storage.readonly
      ? `dotflowy:pilot:${host.storage.key}:focus`
      : null;
  const choiceKey = "dotflowy:pilot:focus-choice";
  const timerKey = "dotflowy:pilot:focus-minutes";
  const presets = ["15", "25", "45", "60"];
  let last = "25",
    timerMinutes = 25,
    settings = defaultSchedule,
    minutes;
  const available = () => plugins.focus && !clock()[0];
  function open(id) {
    if (!available()) return;
    selected = id;
    target = snapshot?.bind(id);
    if (!row(id)) return;
    try {
      last = localStorage.getItem(choiceKey) || last;
      const previous = Number(
        last === "pomodoro"
          ? localStorage.getItem(timerKey)
          : last.replace(/^custom:/, ""),
      );
      if (inRange(previous, 1440)) timerMinutes = previous;
      settings = readSchedule(settings);
    } catch {
      /* Keep this tab's choices. */
    }
    subject.textContent = title(id);
    if (snapshot) subject.title = subject.textContent;
    fields.forEach(
      (input, i) => (input.value = input.defaultValue = settings[i]),
    );
    custom.value = timerMinutes;
    audio.prepare();
    choose(last === "pomodoro");
    plain.autofocus = last !== "pomodoro";
    rounds.autofocus = !plain.autofocus;
    picker.showModal();
    options.scrollTop = 0;
    fitPicker();
  }
  const head = add(picker, "header");
  add(head, "h2", "Focus session");
  button(head, "Cancel", () => picker.close());
  const form = add(picker, "form");
  const options = add(form, "section");
  const subject = add(options, "p");
  subject.id = "focusSubject";
  subject.dir = "auto";
  picker.setAttribute("aria-describedby", subject.id);
  const kind = add(options, "div");
  kind.role = "group";
  kind.ariaLabel = "Session type";
  const plain = button(kind, "Timer", () => choose(false));
  const rounds = button(kind, "Pomodoro", () => choose(true));
  plain.type = rounds.type = "button";
  const duration = add(options, "fieldset");
  add(duration, "legend", "Duration");
  const lengths = add(duration, "div");
  lengths.role = "group";
  lengths.ariaLabel = "Session length";
  for (const value of presets) {
    const item = button(lengths, `${value} min`, () => {
      custom.value = value;
      validate();
    });
    item.type = "button";
    item.value = value;
  }
  function numeric(parent, label, max) {
    const line = add(parent, "label", label);
    const input = add(line, "input");
    Object.assign(input, {
      type: "number",
      inputMode: "numeric",
      min: 1,
      max,
      step: 1,
      required: true,
      ariaLabel: label,
    });
    input.setAttribute("aria-describedby", "focusError");
    return input;
  }
  const custom = numeric(duration, "Minutes", 1440);
  const schedule = add(options, "fieldset");
  add(schedule, "legend", "Schedule");
  const minuteUnit = add(schedule, "span", "Minutes");
  minuteUnit.hidden = true;
  minuteUnit.id = "focusPickerMinutes";
  const fields = focusLengths.map(([label, max], i) => {
    const input = numeric(schedule, i === 3 ? "Long break after" : label, max);
    const unit = add(input.parentNode, "span", "min");
    if (i === 3) unit.id = "focusRoundsUnit";
    else unit.ariaHidden = "true";
    input.setAttribute(
      "aria-describedby",
      `${unit.id || minuteUnit.id} focusError`,
    );
    input.onkeydown = (e) => {
      if (!e.isComposing && e.key === "Enter") {
        e.preventDefault();
        input.blur();
      }
    };
    input.onblur = () => {
      // Keep the last valid draft on blur, not a preference until Start.
      if (input.validity.valid) input.defaultValue = input.value;
      else {
        input.value = input.defaultValue;
        validate();
      }
    };
    return input;
  });
  const audio = focusAudio(host, dialog, options);
  const help = add(form, "span");
  help.id = "focusHelp";
  const error = add(form, "output");
  error.id = "focusError";
  error.role = "alert";
  const start = add(form, "button", "Start focus session");
  start.className = "primary";
  // Otherwise blur can restore a valid number and enable Start mid-tap.
  start.onpointerdown = (e) => {
    if (start.disabled) e.preventDefault();
  };
  function choose(pomodoro) {
    plain.ariaPressed = String(!pomodoro);
    rounds.ariaPressed = String(pomodoro);
    duration.hidden = duration.disabled = pomodoro;
    schedule.hidden = schedule.disabled = !pomodoro;
    validate();
  }
  function fitPicker() {
    if (!picker.open) return;
    picker.style.setProperty(
      "--visible-height",
      `${visualViewport?.height ?? innerHeight}px`,
    );
    if (options.contains(document.activeElement))
      document.activeElement.scrollIntoView({ block: "nearest" });
  }
  visualViewport?.addEventListener("resize", fitPicker);
  function validate() {
    for (const b of lengths.children)
      b.ariaPressed = String(custom.valueAsNumber === Number(b.value));
    const invalid = (schedule.disabled ? [custom] : fields).find(
      (input) => !input.validity.valid,
    );
    start.disabled = help.hidden = !!invalid;
    error.textContent = invalid
      ? `${invalid.ariaLabel}: Enter a whole number from 1 to ${invalid.max}.`
      : "";
    fields[3].nextElementSibling.textContent =
      fields[3].valueAsNumber === 1 ? "round" : "rounds";
    help.textContent = schedule.disabled
      ? "The timer keeps counting after time runs out."
      : "Breaks start automatically. Start each new round when you’re ready.";
    fitPicker();
  }
  form.oninput = validate;
  form.onsubmit = (event) => {
    event.preventDefault();
    if (
      !picker.open ||
      !available() ||
      !row(selected) ||
      !form.reportValidity()
    )
      return;
    if (snapshot) target.day = snapshot.today();
    const pomodoro = !schedule.disabled;
    if (pomodoro) settings = fields.map((input) => input.valueAsNumber);
    else timerMinutes = custom.valueAsNumber;
    minutes = pomodoro ? settings[0] : timerMinutes;
    clock().set(settings.slice(1), 8);
    last = pomodoro
      ? "pomodoro"
      : presets.includes(String(minutes))
        ? String(minutes)
        : `custom:${minutes}`;
    try {
      if (pomodoro) saveSchedule(settings);
      else localStorage.setItem(timerKey, String(minutes));
      localStorage.setItem(choiceKey, last);
    } catch {
      /* Tab-only. */
    }
    picker.close();
    sessionId = snapshot
      ? crypto.randomUUID()
      : crypto.getRandomValues(new Uint32Array(2)).join("-");
    tick(pomodoro ? 2 : 1);
    audio.start();
  };

  let interval, current, timer, jump, input, save, skip, notice, sessionId;
  let copy, markerSource, sizing;
  let draft = "",
    inserted = 0,
    edited = false,
    volatile = false,
    loaded = false,
    stored = null;
  let checking = false,
    problem = "";
  const discard = dialog("Discard reflection?");
  discard.id = "discardReflection";
  add(discard, "h2", discard.ariaLabel);
  const actions = add(discard, "footer");
  const keep = button(actions, "Keep draft", () => {
    discard.close();
    input.focus();
  });
  keep.autofocus = true;
  keep.className = "primary";
  button(actions, "Discard", () => tick(6));
  // On first opening a seed, openLocal has just queued its first save. Old
  // timers must not attach to recycled IDs after local data was cleared.
  if (sessionKey && local.dataset.state === "pending") {
    try {
      localStorage.removeItem(sessionKey);
    } catch {
      /* No persistence. */
    }
  }
  function persist() {
    volatile = true;
    if (!sessionKey) return;
    try {
      if (localStorage.getItem(sessionKey) !== stored) return;
      const value = clock()[0]
        ? JSON.stringify({
            clock: [...clock()],
            minutes,
            draft,
            inserted,
            sessionId,
            target,
          })
        : null;
      if (value) localStorage.setItem(sessionKey, value);
      else localStorage.removeItem(sessionKey);
      stored = value;
      volatile = false;
    } catch {
      /* Leave the draft readable and warn before navigation. */
    }
  }
  function restore() {
    if (!sessionKey || !plugins.focus) return;
    let saved;
    try {
      const raw = localStorage.getItem(sessionKey);
      if (raw === stored) return;
      // An idle viewer can follow changes from another tab, but never replace
      // words someone typed here or interrupt a local save already in flight.
      if (checking || inserted || (edited && draft)) {
        volatile = true;
        updateReflection();
        return;
      }
      stored = raw;
      saved = JSON.parse(raw);
    } catch {
      return;
    }
    if (saved && (!validSession(saved) || (snapshot && !snapshot.valid(saved))))
      return;
    // Even two sessions on the same bullet at the same second are distinct.
    if (saved?.sessionId !== sessionId) audio.stop();
    sessionId = saved?.sessionId;
    target = saved?.target;
    problem = "";
    edited = volatile = false;
    draft = "";
    clock().fill(0);
    if (saved) {
      clock().set(saved.clock);
      minutes = saved.minutes;
      draft = saved.draft;
      inserted = saved.inserted || 0;
      const committed = snapshot
        ? snapshot.resolve(sessionId)
        : inserted &&
          row(inserted)?.parent === clock()[7] &&
          row(inserted).raw === draft.trim();
      if (committed) return tick(6);
      inserted = 0;
      if (picker.open) picker.close();
    }
    current = null;
    tick();
  }
  addEventListener("storage", (event) => {
    if (loaded && (event.key === sessionKey || event.key === null)) restore();
  });
  addEventListener("beforeunload", (event) => {
    if (volatile && draft) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  // reflect() inserts a child synchronously, but the local outline commits
  // later. Keep its draft through failure and Retry, without a second insert.
  local?.addEventListener("localsaved", () => {
    if (!inserted) return;
    const receipt = snapshot ? snapshot.resolve(sessionId) : row(inserted);
    if (receipt) {
      tick(6);
      snapshot?.saved(receipt);
      return;
    }
    inserted = 0;
    persist();
    updateReflection();
  });
  if (snapshot) {
    keepFocusPlace();
    sizing = new ResizeObserver(fitReflection);
    document.fonts.addEventListener("loadingdone", fitReflection);
    new MutationObserver(() => {
      if (clock()[0] === 4) updateReflection();
    }).observe(local, { attributeFilter: ["data-state"] });
    new MutationObserver(() => {
      subject.title = subject.textContent = picker.open ? title(selected) : "";
      if (clock()[0]) tick();
    }).observe(document.documentElement, { attributeFilter: ["class"] });
  }
  function keepFocusPlace() {
    const main = header.parentElement;
    let width, height, top, first, inset, away;
    function remember() {
      if (
        band.hidden ||
        band.dataset.focusPhase === "reflect" ||
        main.clientWidth !== width ||
        main.clientHeight !== height ||
        header.getBoundingClientRect().bottom !== top
      )
        return;
      const field = document.activeElement;
      const bounds = field.isContentEditable && field.getBoundingClientRect();
      away =
        bounds &&
        (bounds.bottom <= top ||
          bounds.top >= main.getBoundingClientRect().bottom)
          ? field
          : null;
      first = document
        .elementFromPoint(innerWidth / 2, top + 1)
        ?.closest("#tree .line");
      if (first) inset = top - first.getBoundingClientRect().top;
    }
    function restorePlace() {
      const resized = width !== main.clientWidth;
      width = main.clientWidth;
      height = main.clientHeight;
      if (
        band.hidden ||
        band.dataset.focusPhase === "reflect" ||
        visualViewport?.scale > 1
      ) {
        first = away = null;
        return;
      }
      top = header.getBoundingClientRect().bottom;
      const bottom = main.getBoundingClientRect().bottom;
      if (bottom <= top) return;
      const field = document.activeElement;
      if (field !== away && field.isContentEditable && field.closest("#tree")) {
        // Use the moving end of a selection, not a tall wrapped bullet. A
        // caret beside an atomic date can have an empty range rectangle.
        const sel = getSelection();
        let rect = field.getBoundingClientRect();
        if (rect.height > bottom - top && field.contains(sel.focusNode)) {
          const caret = document.createRange();
          caret.setStart(sel.focusNode, sel.focusOffset);
          caret.collapse(true);
          const end = caret.getBoundingClientRect();
          if (end.height) rect = end;
        }
        const delta =
          rect.bottom > bottom
            ? Math.ceil(rect.bottom - bottom)
            : Math.min(0, Math.floor(rect.top - top));
        if (delta) main.scrollBy(0, delta);
      } else if (resized && first?.isConnected) {
        const rect = first.getBoundingClientRect();
        main.scrollTop = Math.round(
          main.scrollTop + rect.top - top + Math.min(inset, rect.height - 1),
        );
      }
      remember();
    }
    // In WebKit this observer can run before the outline has updated the
    // virtual row offsets. Wait for those measurements when width changes.
    let frame;
    const layout = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      if (width !== main.clientWidth)
        frame = requestAnimationFrame(restorePlace);
      else restorePlace();
    });
    layout.observe(main);
    layout.observe(header);
    main.addEventListener("scroll", remember);
    main.addEventListener("focusin", ({ target }) => {
      away = null;
      // A new editor can open and blur before the pending resize frame.
      // Don't restore the previous reading row over the new destination.
      if (target.isContentEditable) first = null;
    });
    main.addEventListener("focusout", remember);
    band.addEventListener("click", () => {
      away = null;
    });
  }
  function fitReflection() {
    if (!input?.isConnected) return;
    const top = input.scrollTop;
    input.style.height = "auto";
    input.style.height =
      input.scrollHeight + input.offsetHeight - input.clientHeight + "px";
    input.scrollTop = top;
  }
  async function verified() {
    const revision = host.storage.edits;
    try {
      await host.storage.checkRevision(revision);
      return (
        revision === host.storage.edits &&
        localStorage.getItem(sessionKey) === stored
      );
    } catch {
      return false;
    }
  }
  async function completeTask(id, control) {
    if (control.ariaDisabled === "true" || !snapshot.ready()) return;
    control.ariaDisabled = "true";
    const ok = await verified();
    control.ariaDisabled = null;
    // A phase change, peer session or End session can replace this control
    // during verification. Never toggle completion for the replacement.
    if (!control.isConnected || !snapshot.ready()) return;
    if (ok && snapshot.complete(id, target)) tick(4);
    else
      notice.textContent =
        "Couldn’t complete this task. Check your local copy and try again.";
  }
  async function saveCapture(id) {
    if (checking || !draft.trim() || clock()[0] !== 4 || !snapshot.ready())
      return;
    // Retry only the checkpoint. The reflection is already in the live book.
    if (local.dataset.state === "error") {
      host.storage.save();
      return;
    }
    if (inserted) return;
    checking = true;
    problem = "";
    updateReflection();
    if (!(await verified()))
      problem =
        "Couldn’t verify this copy. Copy your reflection before reloading.";
    checking = false;
    if (!problem && snapshot.ready()) {
      // The session UUID is also the new child's wire ID. It survives a
      // reload between a committed checkpoint and clearing the draft.
      const result = snapshot.capture(id, target, clock()[5], draft, sessionId);
      if (result.row) {
        inserted = result.row.id;
        persist();
        host.storage.save();
      } else problem = result.error;
    }
    updateReflection();
  }
  function updateReflection() {
    const subject = row(clock()[7]),
      state = local?.dataset.state;
    input.readOnly = skip.disabled = checking || !!inserted;
    save.disabled =
      !subject ||
      !!subject.locked ||
      input.readOnly ||
      !draft.trim() ||
      state === "stale";
    if (snapshot) {
      const retry = state === "error";
      save.textContent = save.ariaLabel = retry ? "Retry save" : "Save";
      if (retry) save.disabled = checking || !draft.trim();
      const issue =
        state === "stale"
          ? "Another tab changed this outline. Copy your reflection before reloading."
          : retry
            ? inserted
              ? "Reflection not saved locally. Retry or copy your text."
              : "Outline not saved. Retry before adding your reflection."
            : !subject
              ? "Original bullet unavailable. This reflection can’t be added here."
              : subject.locked
                ? "This bullet is locked. It can’t receive a reflection."
                : problem;
      const warning =
        volatile && draft
          ? "Draft only in this tab. Copy it before leaving."
          : "";
      copy.hidden = !draft || !(issue || warning);
      notice.textContent =
        [issue, warning].filter(Boolean).join(" ") ||
        (checking || inserted ? "Saving locally…" : "");
      fitReflection();
      return;
    }
    notice.textContent = !subject
      ? "This bullet is gone. Undo the deletion or copy your reflection."
      : subject.locked
        ? "This bullet is locked. Copy your reflection or keep the draft."
        : volatile && draft
          ? "Your text is only in this tab. Copy it before reloading."
          : "";
  }
  // Reconcile immediately after a suspended tab returns, without putting the
  // bullet text in the tab strip (it may be hidden by Scribble).
  let pageTitle, alertTitle;
  document.addEventListener("visibilitychange", () => {
    if (clock()[0]) tick();
  });
  function tick(action = 0) {
    const now = Math.floor(Date.now() / 1000);
    const [before, previousDeadline] = clock();
    w.blood_ios_clock(state, 11, action, now, minutes);
    if (action === 1 || action === 2) clock()[7] = selected;
    if (action === 6) {
      draft = "";
      inserted = 0;
      edited = false;
      problem = "";
    }
    const [
      phase,
      deadline,
      paused,
      round,
      pomodoro,
      elapsed,
      ,
      id,
      short,
      long,
      cycle,
    ] = clock();
    if (action === 7 && deadline !== previousDeadline) minutes = 5;
    const remaining = deadline - (paused || now);
    const focused = phase && row(id);
    if (phase && !snapshot && !focused && !draft) return tick(6);
    if (phase && phase !== 4 && focused?.done) return tick(4);
    if (action || phase !== before) persist();
    const expired = phase === 1 && !pomodoro && remaining <= 0;
    audio.follow(phase, deadline, paused, expired);
    if (action && action !== 6 && !paused) unlockTimerSounds();
    // Announce transitions, not every tick, redraw, or restored peer state.
    if (current && phase !== before && phase >= 2)
      chime(phase === 4 ? "success" : phase === 3 ? "ready" : "attention");
    else if (current && expired && !band.hasAttribute("data-expired"))
      chime("attention");
    const alert = expired
      ? "Time is up"
      : phase === 2
        ? "Break started"
        : phase === 3
          ? "Break over"
          : "";
    if (document.hidden && alert) {
      if (document.title !== alertTitle) pageTitle = document.title;
      alertTitle = `${alert} · Dotflowy`;
      if (document.title !== alertTitle) document.title = alertTitle;
    } else if (alertTitle) {
      if (document.title === alertTitle) document.title = pageTitle;
      alertTitle = undefined;
    }
    const task = snapshot && phase && phase !== 4 && focused?.canComplete;
    const key = [phase, paused, round, id, expired, task].join(":");
    if (key !== current) {
      // A peer may replace this reflection. Never confirm a different draft.
      if (discard.open) discard.close();
      const hadFocus = band.contains(document.activeElement);
      current = key;
      sizing?.disconnect();
      band.replaceChildren();
      band.hidden = !phase;
      if (focus) focus.hidden = !available();
      clearInterval(interval);
      band.dataset.focusPhase = ["off", "focus", "break", "ready", "reflect"][
        phase
      ];
      band.toggleAttribute("data-expired", expired);
      if (expired !== !!timeUp.textContent)
        timeUp.textContent = expired ? alert : "";
      if (phase) {
        const summary = add(band, "div");
        jump = button(
          summary,
          "",
          () => {
            if (row(id)) visit(id);
          },
          "Back to focus",
        );
        if (snapshot) {
          jump.removeAttribute("aria-label"); // Voice Control uses the visible subject.
          jump.ariaDescription = "Back to focus";
        }
        jump.className = "subject";
        jump.dir = "auto";
        add(jump, "span");
        if (phase === 4) {
          add(
            summary,
            "span",
            `${snapshot ? Math.round(elapsed / 6) / 10 : Math.floor(elapsed / 60)} min focused`,
          );
          input = add(
            add(band, "label", "How did it go?"),
            snapshot ? "textarea" : "input",
          );
          Object.assign(input, {
            maxLength: 2048,
            placeholder: "Add a reflection…",
            dir: "auto",
            value: draft,
          });
          if (snapshot) {
            input.rows = 1;
            sizing.observe(input);
          }
          save = button(band, "Save", () => {
            if (snapshot) return saveCapture(id);
            if (!reflect(id, draft.trim())) {
              notice.textContent =
                "Couldn’t add your reflection. Try again or copy your text.";
              return;
            }
            if (!local) return tick(6);
            inserted = rows()[row(id).index + 1].id;
            persist();
            updateReflection();
          });
          save.className = "save";
          skip = button(band, "Skip", () =>
            draft ? discard.showModal() : tick(6),
          );
          if (snapshot)
            copy = snapshot.copyDraft(button, band, input, (message) => {
              if (message) notice.textContent = message;
            });
          notice = add(band, "output");
          notice.role = "status";
          input.oninput = () => {
            if (copy) copy.textContent = copy.ariaLabel = "Copy text";
            edited = true;
            problem = "";
            draft = input.value;
            persist();
            updateReflection();
          };
          input.onkeydown = (e) => {
            if (
              !e.isComposing &&
              e.keyCode !== 229 &&
              e.key === "Enter" &&
              !(snapshot && e.shiftKey)
            ) {
              e.preventDefault();
              if (!e.repeat) save.click();
            }
          };
          if (action === 4 && hadFocus) input.focus();
        } else {
          if (phase === 1 && !paused) audio.attach(summary);
          const timing = add(band, "section");
          timing.className = "focusTime";
          const status = add(timing, "small");
          if (!expired) status.role = "status";
          const stage =
            phase === 2
              ? round % cycle
                ? "Short break"
                : "Long break"
              : alert;
          status.textContent = [stage, paused ? "Paused" : ""]
            .filter(Boolean)
            .join(" · ");
          if (pomodoro) {
            const dots = add(timing, "span");
            dots.className = "focusCycle";
            dots.role = "img";
            dots.title =
              dots.ariaLabel = `Round ${round}; ${cycle} ${cycle === 1 ? "round" : "rounds"} before a long break`;
            for (let i = 0; i < cycle; i++)
              add(dots, "i").toggleAttribute(
                "data-filled",
                i <= (round - 1) % cycle,
              );
          }
          let control;
          if (phase === 3) {
            control = button(band, `Start round ${round + 1}`, () => tick(5));
            control.className = "primary";
          } else {
            timer = add(timing, "time");
            timer.role = "timer";
            timer.ariaLive = "off";
            if (expired) {
              control = button(band, "+5 min", () => tick(7));
              control.className = "extend";
            } else
              control = button(band, paused ? "Resume" : "Pause", () =>
                tick(3),
              );
            if (!paused) interval = setInterval(() => tick(), 1000);
          }
          const finish = task && expired ? add(band, "section") : band;
          const done = button(finish, snapshot ? "End session" : "Done", () =>
            tick(4),
          );
          if (task) {
            const label = "Complete task and end";
            const complete = button(
              expired ? finish : summary,
              expired ? "Complete task" : "",
              () => completeTask(id, complete),
              label,
            );
            if (expired) {
              finish.className = "taskFinish";
              complete.className = "primary";
            } else {
              // Keep the task action a separate hit target from the return link.
              complete.className = "focusCheck";
              complete.title = label;
              jump.before(complete);
            }
            notice = add(band, "output");
            notice.role = "status";
          } else if (expired) done.className = "primary";
          if (hadFocus || action === 1 || action === 2)
            control.focus({ preventScroll: true });
        }
      }
    }
    if (phase) {
      jump.disabled = !focused;
      const label = jump.disabled
        ? "Missing bullet"
        : focused.value || "Untitled";
      if (jump.textContent !== label) {
        jump.firstElementChild.textContent = label;
        if (snapshot) jump.title = label;
      }
    }
    if (phase === 4) updateReflection();
    // The wash drains against this phase's duration, not total elapsed work.
    // Like web Focus, overtime refills it and an extension starts a fresh drain.
    const duration = phase === 2 ? (round % cycle ? short : long) : minutes;
    const progress = expired
      ? 1
      : phase === 1 || phase === 2
        ? Math.min(1, Math.max(0, remaining / (duration * 60)))
        : 0;
    band.style.setProperty("--focus-left", progress * 100 + "%");
    if (phase === 1 || phase === 2) {
      const seconds = Math.abs(remaining);
      const pad = (n) => String(n).padStart(2, "0");
      const hours = Math.floor(seconds / 3600),
        mins = Math.floor(seconds / 60) % 60;
      timer.textContent =
        (remaining < 0 ? "+" : "") +
        (hours ? `${hours}:${pad(mins)}` : mins) +
        ":" +
        pad(seconds % 60);
      timer.ariaLabel = `${phase === 2 ? "Break" : "Focus"} ${remaining < 0 ? "overtime" : "time remaining"}: ${timer.textContent}`;
    }
    markerSource = phase === 1 && focused?.source;
    const lines =
      phase !== 1 || !focused
        ? []
        : snapshot
          ? [...focused.lines]
          : focused.line
            ? [focused.line]
            : [];
    for (const marker of document.querySelectorAll(".focusPie")) {
      if (!lines.includes(marker.parentNode)) marker.remove();
    }
    for (const line of lines) {
      const pie = line.querySelector(".focusPie") || add(line, "span");
      pie.className = "focusPie";
      pie.role = "img";
      pie.ariaLabel = pie.title = "Active focus session";
      pie.style.setProperty(
        "--left",
        Math.min(1, Math.max(0, remaining / (minutes * 60))) + "turn",
      );
    }
  }
  return {
    open,
    available,
    mounted(source) {
      // A paused timer has no interval to repaint its marker after scrolling.
      if (markerSource === source) queueMicrotask(() => tick());
    },
    focusNotice() {
      if (draft)
        return {
          blocked: "Save or skip your reflection before turning this off.",
        };
      return clock()[0]
        ? { hint: "Turning this off ends your current session." }
        : {};
    },
    applyFocus() {
      if (!plugins.focus && clock()[0]) tick(6);
      if (plugins.focus) restore();
      if (focus) focus.hidden = !available();
    },
    refresh() {
      if (!loaded) {
        loaded = true;
        restore();
      } else if (clock()[0]) tick();
    },
  };
}
