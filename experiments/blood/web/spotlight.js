// View preference only. Neither the live editor nor Blood's history needs to
// change to light a row. The pilot moves #note; a snapshot can have several
// physical editors for the same source, including projections inside a line.
export function installSpotlight(modes, button, busy, resume) {
  const key = "dotflowy:spotlight";
  const main = document.querySelector("main"),
    tree = main.querySelector("#tree");
  const header = main.querySelector("header");
  const mobile = matchMedia("(max-width:767px)");
  const reduce = matchMedia("(prefers-reduced-motion:reduce)");
  const space = document.createElement("div");
  space.className = "spotlightSpace";
  (main.querySelector(":scope > #focusBand") || header).after(space);
  let enabled = false,
    frame = 0,
    pointer = false,
    pressing = false,
    following = false,
    pad = 0;

  function save(next) {
    set(next);
    try {
      localStorage.setItem(key, String(enabled));
    } catch {
      /* Still usable in this tab without storage. */
    }
  }
  function toggleMode() {
    if (busy()) return;
    save(!enabled);
    resume();
  }
  const toggle = button(modes, "Spotlight mode", toggleMode);
  toggle.ariaDescription =
    "Dim surrounding bullets while editing on this device.";
  // Hugeicons Free Focus, as in Dotflowy's Display menu.
  toggle.insertAdjacentHTML(
    "afterbegin",
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M21 7.73735C20.9133 5.98847 20.654 4.89808 19.8783 4.12242C19.1026 3.34675 18.0121 3.08746 16.2632 3.00079M3 7.73656C3.08668 5.98769 3.34598 4.8973 4.1217 4.12163C4.89741 3.34596 5.98786 3.08667 7.73684 3M21 16.2627C20.9133 18.0115 20.654 19.1019 19.8783 19.8776C19.1026 20.6533 18.0121 20.9125 16.2632 20.9992M3 16.2634C3.08668 18.0123 3.34598 19.1027 4.1217 19.8784C4.89741 20.654 5.98786 20.9133 7.73684 21M11.9922 9V15M15 11.9941L9 11.9941"/></svg>',
  );
  modes.prepend(toggle);
  modes
    .closest("dialog")
    .addEventListener("beforetoggle", () => (toggle.disabled = busy()));

  const actions = header.querySelector("#actions");
  const indicator = button(
    actions,
    "",
    () => {
      if (busy()) return;
      const keyboard = document.activeElement === indicator;
      save(false);
      if (keyboard)
        actions
          .querySelector('[aria-label="More"]')
          .focus({ preventScroll: true });
    },
    "Turn off spotlight mode",
  );
  indicator.dataset.spotlightIndicator = "";
  indicator.title = "Spotlight mode is on — click to turn off";
  indicator.ariaPressed = "true";
  indicator.append(toggle.firstChild.cloneNode(true));
  // Keep the live editor and selection. Cancelling pointerdown instead would
  // also suppress the subsequent click from a touch in WebKit.
  indicator.onmousedown = (e) => e.preventDefault();
  actions.prepend(indicator);

  function cancel() {
    cancelAnimationFrame(frame);
    frame = 0;
    following = false;
  }
  function caret() {
    const field = document.activeElement;
    if (!enabled || !document.hasFocus() || !tree.contains(field)) return;
    const sel = getSelection();
    if (
      sel.isCollapsed &&
      (field.ariaReadOnly === "true" ||
        (field.isContentEditable && field.contains(sel.focusNode)))
    )
      return field;
  }
  function light() {
    const field = caret();
    main.classList.toggle("spotlight-lit", !!field);
    if (!field) cancel();
    return field;
  }
  function distance(field) {
    const view = window.visualViewport,
      bounds = main.getBoundingClientRect();
    const top = Math.max(bounds.top, view?.offsetTop || 0);
    const bottom = Math.min(
      bounds.bottom,
      (view?.offsetTop || 0) + (view?.height || innerHeight),
    );
    const floor = Math.max(
      top,
      header.getBoundingClientRect().bottom,
      main.querySelector("#focusBand:not([hidden])")?.getBoundingClientRect()
        .bottom || 0,
      main
        .querySelector("#snapshotDestination:not([hidden])")
        ?.getBoundingClientRect().bottom || 0,
    );
    const row = field.closest(".inlineChildren>div,.line");
    let box = row.getBoundingClientRect();
    // Expanded mirror children belong to their own occurrence, not the parent.
    if (row.querySelector(":scope > .inlineChildren"))
      box = field.parentElement.getBoundingClientRect();
    if (bottom <= floor || !box.height) return 0;
    if (field.isContentEditable && box.height > bottom - floor - 12) {
      const endpoint = getSelection().getRangeAt(0).getBoundingClientRect();
      if (endpoint.height) box = endpoint;
    }
    const y = mobile.matches
      ? floor + 5
      : Math.max(floor + 5, (top + bottom - box.height) / 2);
    return box.top - y;
  }
  function align(animate) {
    cancel();
    if (!enabled || pressing || busy()) return;
    const field = document.activeElement;
    if (
      !tree.contains(field) ||
      !(field.isContentEditable || field.ariaReadOnly === "true")
    )
      return;
    following = true;
    let start, previous;
    function step(now) {
      frame = 0;
      if (light() !== field || busy() || visualViewport?.scale > 1) return;
      start ??= now;
      const t =
        animate && !reduce.matches ? Math.min(1, (now - start) / 200) : 1;
      // Retarget the remaining distance as the virtualizer measures siblings.
      const delta = distance(field);
      const fraction = 1 - ((1 - t) / (1 - (previous || 0))) ** 3;
      if (Math.abs(delta) >= 1) main.scrollTop += delta * fraction;
      previous = t;
      if (t < 1) frame = requestAnimationFrame(step);
    }
    frame = requestAnimationFrame(step);
  }

  // Leave scroll alone while reading, dragging a selection or composing. The
  // next explicit caret placement, not a scroll or selectionchange, resumes it.
  addEventListener(
    "pointerdown",
    (e) => {
      cancel();
      pointer = true;
      pressing = tree.contains(e.target);
      if (enabled) main.classList.add("spotlight-fade");
    },
    true,
  );
  addEventListener(
    "pointerup",
    () => {
      if (!pressing) return;
      pressing = false;
      align(true);
    },
    true,
  );
  function release() {
    pressing = false;
    cancel();
  }
  addEventListener("pointercancel", release, true);
  addEventListener("wheel", cancel, { capture: true, passive: true });
  addEventListener("touchmove", release, { capture: true, passive: true });
  addEventListener(
    "keydown",
    () => {
      pointer = pressing = false;
      main.classList.remove("spotlight-fade");
      if (frame) align(false);
    },
    true,
  );
  tree.addEventListener("focusin", () => align(pointer));
  tree.addEventListener("focusout", () => {
    cancel();
    main.classList.remove("spotlight-lit");
  });
  tree.addEventListener("compositionstart", cancel);
  document.addEventListener("selectionchange", () => {
    if (enabled) light();
  });
  addEventListener("blur", () => {
    release();
    main.classList.remove("spotlight-lit");
  });
  addEventListener("focus", light);
  function resize() {
    if (!enabled || tree.hidden) return;
    // Crossing the phone breakpoint removes the entire leading spacer. A
    // reader without a caret must not lose the top rows behind the header.
    const height = space.offsetHeight;
    if (height !== pad) {
      main.scrollTop += height - pad;
      pad = height;
    }
    if (following) align(false);
  }
  window.visualViewport?.addEventListener("resize", resize);
  addEventListener("resize", resize);
  // WebKit can reset scrollTop one frame later when the editing bar
  // takes space. Follow the scroller's actual size, unless the user panned.
  new ResizeObserver(resize).observe(main);

  function set(next) {
    toggle.ariaPressed = String(next);
    indicator.hidden = !next;
    if (next === enabled) return;
    cancel();
    enabled = next;
    // Compensate the extra room above the first row in the same layout pass.
    const offset = main.scrollTop - space.offsetHeight;
    main.classList.toggle("spotlight-on", enabled);
    main.classList.toggle("spotlight-fade", enabled && pointer);
    pad = space.offsetHeight;
    main.scrollTop = offset + pad;
    if (light()) align(pointer);
  }
  function restore() {
    try {
      set(localStorage.getItem(key) === "true");
    } catch {
      set(false);
    }
  }
  addEventListener("storage", (e) => {
    if (e.key === key || e.key === null) restore();
  });
  restore();
  // A route change owns the viewport, even when Back restores a caret.
  return {
    get enabled() {
      return enabled;
    },
    toggle,
    toggleMode,
    cancel,
    start() {
      cancel();
      pad = space.offsetHeight;
      main.scrollTop = pad;
    },
  };
}
