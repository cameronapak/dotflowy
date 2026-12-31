import { decodeImage, imageReference, reference } from "./attachments.js";

// The instance belongs to one snapshot editor, never to the origin. An
// identical token imported into another copy does not confer access to bytes.
export function inlineAttachments({ storage, tree }) {
  const refs = new WeakMap(),
    cache = new Map(),
    near = new Set(),
    queue = new Set();
  const selector =
    '.atom[aria-haspopup="dialog"]:is([data-kind="0"],[data-kind="1"])';
  const hidden = () => document.documentElement.classList.contains("scribble");
  const paused = () => document.hidden || hidden();
  let pixels = 0,
    busy = false;

  // Immutable first frames only. Neither original bytes nor document contents
  // survive here. A file's expected length is checked on each occurrence.
  function remember(key, value) {
    if (hidden()) return;
    const cost = value?.width * value?.height || 0;
    pixels += cost - (cache.get(key)?.cost || 0);
    cache.delete(key);
    cache.set(key, { value, cost });
    while (pixels > 4_000_000 || cache.size > 128) {
      const oldest = cache.keys().next().value;
      pixels -= cache.get(oldest).cost;
      cache.delete(oldest);
    }
  }

  function prepare(el, position, editable) {
    const token = el.textContent,
      image = el.dataset.kind === "0";
    const ref = image ? imageReference(token) : reference(token);
    if (image && ref) {
      el.dataset.picture = position;
      el.dataset.label = `${position} · ${ref.alt || ref.ext.toUpperCase()} · ${ref.size === "thumbnail" ? "Thumbnail" : ref.size}`;
      el.style.setProperty(
        "--picture-width",
        ref.size === "thumbnail" ? "96px" : ref.size,
      );
      if (ref.size === "thumbnail")
        el.style.setProperty("--picture-radius", "8px");
      // Reserve layout, not pixels. Never allocate from imported dimensions.
      if (ref.width && ref.height)
        el.style.aspectRatio = `${ref.width}/${ref.height}`;
    }
    const label = image ? "View " + el.dataset.label : el.ariaLabel;
    refs.set(el, { token, ref, image, label, editable });
    el.title = el.ariaLabel = hidden() ? "Hidden attachment" : label;
  }

  // Preserve a mounted canvas and its focus through style changes and edits
  // before it. The Blood offset belongs to this render, not the cached frame.
  function reuse(el, run) {
    const prior = refs.get(el),
      next = refs.get(run);
    if (
      !prior ||
      prior.token !== next?.token ||
      el.textContent !== prior.token ||
      el.dataset.picture !== run.dataset.picture ||
      prior.editable !== next.editable
    )
      return false;
    el.dataset.start = run.dataset.start;
    return true;
  }

  function release(el) {
    queue.delete(el);
    const canvas = el.firstElementChild;
    if (canvas?.nodeName === "CANVAS") {
      canvas.width = 0;
      canvas.remove();
    }
  }

  function describe(el) {
    const { label, editable } = refs.get(el);
    const missing = el.dataset.unavailable;
    const repair =
      missing &&
      el.dataset.picture &&
      editable &&
      !storage.stale &&
      !storage.readonly &&
      !hidden();
    if (repair) el.dataset.repair = "Replace…";
    else delete el.dataset.repair;
    el.title = el.ariaLabel = hidden()
      ? "Hidden attachment"
      : !missing
        ? label
        : repair
          ? `${missing} · Replace…`
          : el.dataset.picture
            ? missing
            : `${missing} · ${label}`;
  }

  function paint(el, value) {
    const { image, ref, label } = refs.get(el);
    if (!value || (!image && value !== ref.size)) {
      const name = image ? ref?.alt : ref?.label;
      el.dataset.unavailable =
        (image ? el.dataset.picture || "Image" : "File") +
        " unavailable" +
        (name ? " · " + name : "");
      describe(el);
      return;
    }
    delete el.dataset.unavailable;
    delete el.dataset.repair;
    el.title = el.ariaLabel = label;
    if (!image || el.firstElementChild) return;
    // A canvas contributes no text or URL to copy, offsets or native drags.
    // Visible thumbnails need only a fraction of the shared frame's pixels.
    const canvas = document.createElement("canvas");
    canvas.ariaHidden = "true";
    el.style.aspectRatio = `${value.width}/${value.height}`;
    canvas.style.setProperty("--ratio", value.width / value.height);
    const scale = Math.min(
      1,
      (Math.max(1, el.clientWidth) * devicePixelRatio) / value.width,
    );
    canvas.width = Math.max(1, Math.round(value.width * scale));
    canvas.height = Math.max(1, Math.round(value.height * scale));
    canvas.getContext("2d").drawImage(value, 0, 0, canvas.width, canvas.height);
    el.append(canvas);
  }

  // One large native decode at a time. Scrolling can discard queued work;
  // check the physical occurrence again after every asynchronous boundary.
  async function pump() {
    if (busy || paused()) return;
    busy = true;
    try {
      while (queue.size && !paused()) {
        const el = queue.values().next().value;
        queue.delete(el);
        const { token, ref, image } = refs.get(el);
        const current = () =>
          near.has(el) &&
          tree.contains(el) &&
          !paused() &&
          el.textContent === token;
        if (!current()) continue;
        if (!ref) {
          paint(el, null);
          continue;
        }
        let value = cache.get(ref.key)?.value;
        if (value === undefined) {
          try {
            const bytes = await storage.readFile(ref.key);
            if (!current()) continue;
            value = bytes instanceof ArrayBuffer ? bytes.byteLength : null;
            if (value && image) {
              value = document.createElement("canvas");
              await decodeImage(bytes, ref.ext, value);
            }
          } catch {
            value = null;
          }
        }
        remember(ref.key, value);
        if (current()) {
          try {
            paint(el, value);
          } catch {
            paint(el, null);
          }
        }
      }
    } finally {
      busy = false;
    }
  }

  // Never start a new blob decode while a page is navigating away. A read
  // interrupted by a background tab is retried when the editor is visible.
  document.addEventListener("visibilitychange", () => {
    if (paused()) return;
    for (const el of near) if (!el.firstElementChild) queue.add(el);
    pump();
  });

  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target: el, isIntersecting } of entries) {
        if (isIntersecting && tree.contains(el)) {
          near.add(el);
          queue.add(el);
        } else {
          near.delete(el);
          release(el);
        }
      }
      pump();
    },
    { root: tree.closest("main"), rootMargin: "128px 0px" },
  );

  // Observe only runs that survived reconciliation. The virtual tree also
  // unmounts rows on folding, zoom, edit and history, not just on scroll.
  function visit(node, fn) {
    if (node.nodeType !== 1 || node.nodeName === "CANVAS") return;
    if (refs.has(node)) fn(node);
    else if (node.childElementCount)
      for (const el of node.querySelectorAll(selector))
        if (refs.has(el)) fn(el);
  }
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.removedNodes)
        visit(node, (el) => {
          if (tree.contains(el)) return;
          observer.unobserve(el);
          near.delete(el);
          release(el);
        });
      for (const node of record.addedNodes)
        visit(node, (el) => {
          if (tree.contains(el)) observer.observe(el);
        });
    }
  }).observe(tree, { childList: true, subtree: true });

  new MutationObserver(() => {
    if (hidden()) {
      document.querySelector("#transfer.picture[open]")?.close();
      document.querySelector("#plugin.file[open] header button")?.click();
      cache.clear();
      pixels = 0;
    }
    visit(tree, (el) => {
      describe(el);
      if (hidden()) release(el);
      else if (near.has(el)) queue.add(el);
    });
    pump();
  }).observe(document.documentElement, { attributeFilter: ["class"] });
  new MutationObserver(() => {
    if (storage.stale) visit(tree, describe);
  }).observe(document.querySelector("#localState"), {
    attributeFilter: ["data-state"],
  });
  return { prepare, reuse, remember, hidden };
}
