import { rasterMetadata } from "./raster.js";
import { sheet } from "./transfer.js";

// src/data/images.ts: this browser-only copy has no membership; use the free limits.
const extensions =
  "pdf doc docx odt rtf pages xls xlsx ods numbers csv tsv ppt pptx odp key txt md epub zip 7z rar tar gz tgz bz2 xz mp3 m4a aac ogg wav flac opus mp4 m4v mov webm avi mkv gpx heic heif json yaml yml xml opml ics vcf".split(
    " ",
  );
const raster = {
  jpg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};
const imageAccept = Object.values(raster).join(",");
const documentAccept = extensions.map((ext) => "." + ext).join(",");
const accept = [imageAccept, documentAccept].join(",");
const keyPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.([a-z0-9]+)$/;
const limit = 10_000_000;

// Only accept a whole file run already identified by Blood. Neither this
// string nor its label ever becomes a URL, filesystem path or database scope.
export function reference(value) {
  const match =
    /^\[([^[\]\\/:*?"<>|\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]{1,150})\]\(files\/([^ ]+) "([1-9]\d{0,7})"\)$/u.exec(
      value,
    );
  if (!match || +match[3] > limit) return;
  const [, label, key, size] = match,
    ext = keyPattern.exec(key)?.[1];
  if (!extensions.includes(ext) || !label.toLowerCase().endsWith("." + ext))
    return;
  return { label, key, size: +size };
}

export function imageReference(value) {
  const match =
    /^!\[([^[\]\r\n]{0,300})\]\(images\/([^ ]+?)(?: "((?:[1-9]\d?|100)%|thumbnail)(?: ([1-9]\d{0,7})x([1-9]\d{0,7}))?")?\)$/u.exec(
      value,
    );
  if (!match) return;
  const [, alt, key, size = "60%", width, height] = match,
    ext = keyPattern.exec(key)?.[1];
  if (Object.hasOwn(raster, ext))
    return { alt, key, ext, size, width: +width, height: +height };
}

// WebKit can share animation progress across detached Images. Give the
// decoder only frame zero, leaving the validated original for storage/download.
function gifPreview(data) {
  const paletteBytes = (flags) => (flags & 128 ? 3 * (2 << (flags & 7)) : 0);
  let p = 13 + paletteBytes(data[10]);
  const skipBlocks = () => {
    while (data[p]) p += 1 + data[p];
    p++; // zero-length terminator
  };
  while (data[p] === 0x21) {
    p += 2; // extension introducer and label
    skipBlocks();
  }
  // rasterMetadata already checked the image descriptor and every sub-block.
  p += 10 + paletteBytes(data[p + 9]) + 1; // descriptor, local palette, LZW code size
  skipBlocks();
  if (data[p] === 0x3b) return data;
  const still = data.slice(0, p + 1);
  still[p] = 0x3b; // GIF trailer
  return still;
}

// Validate the complete container, including canvas dimensions, before any
// native decode. Recheck on every read: an imported token is not proof that
// this copy owns valid bytes, and its claimed dimensions are not a bound.
export async function decodeImage(bytes, ext, canvas) {
  const invalid = Error(
    "Choose a valid PNG, JPEG, GIF or WebP up to 40 megapixels.",
  );
  const meta = rasterMetadata(bytes);
  if (meta?.extension !== ext) throw invalid;
  // Even FileReader.readAsDataURL uses a document-scoped blob loader in
  // WebKit. A read finishing during reload can start it after access ends.
  const original = new Uint8Array(bytes);
  const data = ext === "gif" ? gifPreview(original) : original;
  let encoded = data.toBase64?.();
  if (encoded === undefined) {
    // Bound spread arguments; whole triples keep padding in the last block.
    const block = 3 * 8192;
    encoded = "";
    for (let i = 0; i < data.length; i += block)
      encoded += btoa(String.fromCharCode(...data.subarray(i, i + block)));
  }
  const image = new Image();
  image.src = `data:${raster[ext]};base64,${encoded}`;
  await image.decode().catch(() => {
    throw invalid;
  });
  const bitmap = await createImageBitmap(image).catch(() => {
    throw invalid;
  });
  try {
    const { width, height } = bitmap;
    if (width !== meta.width || height !== meta.height) throw invalid;
    if (canvas) {
      // A still first frame, never a live animated image or a navigable URL.
      const scale = Math.min(1, 1200 / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas
        .getContext("2d")
        .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    }
    return meta;
  } finally {
    bitmap.close();
  }
}

export function attach(host, original, build, current, apply, buildImage) {
  const panel = sheet(host, "Attach file");
  host.add(
    panel.details,
    "p",
    "Choose a document or image up to 10 MB. It stays in this browser, in this copy only, unless you include files in a backup.",
  );
  const input = filePicker(host, panel, {
    original,
    build,
    current,
    apply,
    buildImage,
    revision: host.storage.edits,
  });
  panel.dialog.showModal();
  input.click();
}

// Reuse the checked, whole-tab backup preview. Wait for the old sheet's
// cleanup so the two dialogs never share #transfer or steal focus.
function offerBackup(
  host,
  { dialog, footer, cancel, dismiss = () => dialog.close() },
) {
  if (!host.storage.outlineFile) return;
  if (footer.contains(cancel)) footer.replaceChildren(cancel);
  else footer.replaceChildren();
  const backup = host.button(footer, "Back up this tab…", () => {
    dialog.addEventListener(
      "close",
      () =>
        document
          .querySelector("#localState")
          .dispatchEvent(new Event("localbackup")),
      { once: true },
    );
    dismiss();
  });
  backup.className = "primary";
  backup.ariaHasPopup = "dialog";
  cancel.focus({ preventScroll: true });
}

export function filePicker(
  host,
  panel,
  { original, build, current, apply, buildImage, revision, replace },
) {
  const { storage, add, button } = host,
    { dialog, footer, problem, cancel, dismiss = () => dialog.close() } = panel,
    kind = replace?.kind;
  const label = replace
    ? kind === "file"
      ? "Replace file…"
      : "Choose image…"
    : "Choose file";
  const input = add(dialog, "input");
  Object.assign(input, {
    type: "file",
    accept: replace ? (kind === "file" ? documentAccept : imageAccept) : accept,
    hidden: true,
  });
  const choose = button(footer, label, () => input.click());
  choose.className = "primary";
  const changed =
    kind === "file"
      ? "This copy is no longer current. Back up this tab, then reload the page."
      : "The note changed or is read-only. Back up this tab before reloading.";
  const ready = () =>
    dialog.open && input.isConnected && storage.edits === revision && current();
  const previousCancel = dialog.oncancel,
    previousClosedby = dialog.getAttribute("closedby");
  const restoreDialog = () => {
    dialog.oncancel = previousCancel ?? null;
    if (previousClosedby === null) dialog.removeAttribute("closedby");
    else dialog.setAttribute("closedby", previousClosedby);
  };
  input.oncancel = () => {
    if (input.isConnected) dismiss();
  };
  input.onchange = async () => {
    if (!input.isConnected) return;
    const file = input.files[0];
    input.value = "";
    if (!file) return dismiss();
    if (replace) {
      // Removal must not race the pending replacement.
      replace.actions.replaceChildren();
      if (kind === "image") cancel.textContent = cancel.ariaLabel = "Cancel";
    }
    choose.disabled = true;
    problem.textContent = "";
    try {
      if (!ready()) throw Error(changed);
      const suffix = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase();
      const ext = suffix === "jpeg" ? "jpg" : suffix,
        image = Object.hasOwn(raster, ext);
      if (kind === "file") {
        if (image) throw Error("Choose a document, not an image.");
        if (!extensions.includes(ext))
          throw Error("Unsupported file type. Choose a document.");
      } else if (replace) {
        if (!image) throw Error("Choose a PNG, JPEG, GIF or WebP image.");
      } else if (!image && !extensions.includes(ext))
        throw Error(
          "Unsupported file type. Choose a document, PNG, JPEG, GIF or WebP.",
        );
      if (
        file.type.startsWith("image/") &&
        file.type !== (image ? raster[ext] : `image/${ext}`)
      )
        throw Error(
          "The image type does not match its name. Choose another file.",
        );
      if (!file.size || file.size > limit)
        throw Error("Choose a nonempty file up to 10 MB.");
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength !== file.size)
        throw Error("Could not read the whole file.");
      if (!ready()) throw Error(changed);
      const key = crypto.randomUUID() + "." + ext;
      const frame = image && document.createElement("canvas");
      // Attach appends. Only a validated image or file action can replace a run.
      const { start, end } = replace || {
        start: original.length,
        end: original.length,
      };
      let token;
      if (image) {
        const { width, height } = await decodeImage(bytes, ext, frame);
        if (!ready()) throw Error(changed);
        token = buildImage(key, width, height);
        if (replace) {
          const change = host.intent(start, end, 14, token, original);
          if (
            change?.action !== 14 ||
            change.at !== start ||
            change.len !== end - start
          )
            throw Error("Could not replace this image.");
          token = change.value;
        }
        const ref = imageReference(token);
        if (
          ref?.key !== key ||
          ref.width !== width ||
          ref.height !== height ||
          ref.size !== (replace?.ref.size ?? "60%") ||
          ref.alt !== (replace?.ref.alt ?? "")
        )
          throw Error("Could not create an image reference.");
      } else {
        token = build(file.name, key, file.size);
        const ref = reference(token);
        if (ref?.key !== key || ref.size !== file.size)
          throw Error("Could not create a file reference. Try another name.");
        if (kind === "file") {
          const change = host.intent(start, end, 15, token, original);
          if (
            change?.action !== 15 ||
            change.at !== start ||
            change.len !== end - start ||
            change.value !== token
          )
            throw Error("Could not replace this file.");
        }
      }
      const next = original.slice(0, start) + token + original.slice(end);
      if (next.length > 16384)
        throw Error("This note is full. Choose a shorter note.");
      const run = host.intent(start, start + token.length, 0, "", next);
      if (
        run?.action !== 3 ||
        run.value !== token ||
        run.at !== start ||
        run.len !== token.length
      )
        throw Error("Choose a note where the file can be shown.");
      await storage.checkRevision(revision, changed);
      if (!ready()) throw Error(changed);
      // Don't let dismissal turn an in-flight durable write into a cancellation.
      dialog.setAttribute("closedby", "none");
      dialog.oncancel = (e) => e.preventDefault();
      cancel.disabled = true;
      choose.textContent = "Saving…";
      await storage.storeFile(key, bytes, ready);
      await storage.checkRevision(revision, changed);
      // Reuse the verified first frame on insertion, including its mirrors.
      if (ready()) host.previews?.remember(key, frame || bytes.byteLength);
      const target = ready() && apply(next, start + token.length);
      if (!target) throw Error(changed);
      restoreDialog();
      dismiss();
      target.focus();
    } catch (error) {
      if (!input.isConnected) return;
      restoreDialog();
      if (!dialog.open) return;
      cancel.disabled = false;
      choose.hidden = !ready() || error.message === changed;
      choose.disabled = false;
      choose.textContent = label;
      problem.textContent =
        (replace
          ? kind === "file"
            ? "File not replaced. "
            : "Image not replaced. "
          : "Nothing attached. ") +
        (error instanceof DOMException
          ? "Check the file and available browser storage."
          : error.message);
      if (choose.hidden) {
        panel.details.replaceChildren();
        if (kind === "file") panel.details.before(problem);
        add(
          panel.details,
          kind === "file" ? "small" : "p",
          "A backup includes the outline in this tab, not the file you just chose.",
        );
        offerBackup(host, panel);
      }
      panel.place?.();
      problem.scrollIntoView({ block: "nearest" });
    }
  };
  return input;
}

function downloadBytes(label, bytes, info, place) {
  try {
    const link = document.createElement("a");
    link.download = label;
    link.href = URL.createObjectURL(
      new Blob([bytes], { type: "application/octet-stream" }),
    );
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    link.click();
  } catch {
    info.textContent = "Could not start the download. Try again.";
    place?.();
  }
}

export async function downloadAction(host, content, token, size, place) {
  const { storage, add, button } = host,
    ref = reference(token);
  const info = add(content, "small", "Checking this copy…");
  info.role = "status";
  const download = button(content, "Download", () =>
    downloadBytes(ref.label, bytes, info, place),
  );
  download.hidden = true;
  let bytes;
  try {
    if (ref) bytes = await storage.readFile(ref.key);
    if (!info.isConnected) return;
    if (bytes instanceof ArrayBuffer && bytes.byteLength === ref?.size) {
      info.textContent = `${size} · Saved in this browser. Only a .dfpack backup includes files.`;
      download.hidden = false;
    } else
      info.textContent = `${size} · Download unavailable. This copy contains only the file name.`;
  } catch {
    info.textContent = "Download unavailable. Could not read browser storage.";
    if (info.isConnected) place();
    return;
  }
  if (info.isConnected) place();
  return download.hidden && ref;
}

export async function openImage(
  host,
  el,
  original,
  apply,
  current,
  buildImage,
) {
  if (!el.isConnected || document.querySelector("dialog[open]")) return;
  const { storage, add, button, intent } = host,
    revision = storage.edits;
  const start = Number(el.dataset.start),
    end = start + el.textContent.length;
  const plan = (request, arg = "") =>
    intent(start, end, request, arg, original);
  const view = plan(0),
    ref = imageReference(el.textContent);
  if (
    !ref ||
    view?.action !== 3 ||
    view.at !== start ||
    view.len !== end - start ||
    view.value !== el.textContent
  )
    return;
  el.focus({ preventScroll: true });
  const position = el.dataset.picture || "Image";
  const panel = sheet(
    host,
    position === "Image"
      ? ref.alt || position
      : position + (ref.alt ? " · " + ref.alt : ""),
  );
  const { dialog, copy, details, footer, problem, cancel } = panel;
  dialog.classList.add("picture");
  cancel.textContent = cancel.ariaLabel = "Close";
  const canvas = add(details, "canvas");
  canvas.hidden = true;
  canvas.role = "img";
  canvas.ariaLabel = ref.alt || "Image preview";
  const info = add(details, "small", "Checking this copy…");
  const edit = apply && !storage.readonly && !storage.stale;
  if (!edit) add(details, "small", "Read-only");
  const actions = add(copy, "div");
  actions.className = "pictureActions";
  const remove = edit && button(actions, "Remove from note", () => submit(5));
  if (remove) remove.className = "remove";
  dialog.showModal();
  let bytes;
  try {
    bytes = await storage.readFile(ref.key);
    if (!dialog.open) return;
    if (!(bytes instanceof ArrayBuffer))
      return unavailable("This copy has the reference but not the image.");
    const { width, height } = await decodeImage(bytes, ref.ext, canvas);
    if (!dialog.open) return;
    canvas.style.setProperty("--ratio", canvas.width / canvas.height);
    canvas.hidden = false;
    info.textContent = `${ref.ext.toUpperCase()} · ${width} × ${height} · ${ref.size === "thumbnail" ? "Thumbnail" : ref.size} · Only in this browser`;
  } catch {
    return unavailable("Could not read a valid image from this copy.");
  }
  button(footer, "Download image", () =>
    downloadBytes(ref.key, bytes, problem),
  );
  if (remove && !remove.disabled) {
    const thumb = ref.size === "thumbnail";
    button(actions, "Resize", resize);
    button(actions, "Edit alt text", editAlt);
    button(actions, thumb ? "Show inline" : "Show thumbnail", () =>
      submit(9, thumb ? "60%" : "thumbnail"),
    );
    actions.append(remove);
  }

  function unavailable(reason) {
    info.textContent = "Image unavailable. " + reason;
    const valid = () =>
      el.isConnected &&
      el.textContent === view.value &&
      Number(el.dataset.start) === start &&
      current();
    if (
      !dialog.open ||
      !remove ||
      remove.disabled ||
      storage.edits !== revision ||
      !valid()
    )
      return;
    add(
      details,
      "small",
      "Choose an image up to 10 MB. It stays in this browser copy only.",
    );
    filePicker(host, panel, {
      original,
      current: valid,
      apply,
      buildImage,
      revision,
      replace: { start, end, ref, actions, kind: "image" },
    });
  }

  function editAlt() {
    copy.querySelector("h2").textContent = dialog.ariaLabel = "Edit alt text";
    actions.replaceChildren();
    info.remove();
    const label = add(actions, "label", "Alt text"),
      input = add(label, "input");
    Object.assign(input, {
      type: "text",
      value: ref.alt,
      placeholder: "Describe this image",
      dir: "auto",
      enterKeyHint: "done",
    });
    input.style.cssText =
      "display:block;width:100%;min-height:44px;margin:8px 0;padding:8px;border-radius:8px;font:inherit;box-sizing:border-box";
    cancel.textContent = cancel.ariaLabel = "Cancel";
    footer.replaceChildren(cancel);
    const save = button(footer, "Save", () => submit(13, input.value));
    save.className = "primary";
    input.oninput = () => {
      problem.textContent =
        input.value.length > 300
          ? "Use up to 300 characters."
          : /[[\]]/.test(input.value)
            ? "Leave out square brackets."
            : original.length - ref.alt.length + input.value.length > 16384
              ? "This description makes the note too long."
              : "";
      save.disabled = !!problem.textContent || input.value === ref.alt;
      dialog.setAttribute(
        "closedby",
        input.value === ref.alt ? "any" : "closerequest",
      );
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        save.click();
      }
    };
    input.oninput();
    input.focus();
    input.select();
  }

  function resize() {
    copy.querySelector("h2").textContent = dialog.ariaLabel = "Resize image";
    actions.replaceChildren();
    info.remove();
    const label = add(actions, "label"),
      width = add(label, "span"),
      slider = add(label, "input");
    Object.assign(slider, {
      type: "range",
      min: "10",
      max: "100",
      step: "5",
      value: ref.size === "thumbnail" ? "60" : ref.size.slice(0, -1),
    });
    slider.oninput = () => {
      width.textContent = `Outline width · ${slider.value}%`;
      // Keep the slider stationary under the finger while the preview shrinks.
      canvas.style.transform = `scale(${Number(slider.value) / 100})`;
    };
    slider.oninput();
    cancel.textContent = cancel.ariaLabel = "Cancel";
    footer.replaceChildren(cancel);
    button(footer, "Done", () => submit(9, slider.value + "%")).className =
      "primary";
    slider.focus();
  }

  async function submit(request, arg) {
    const remove = request === 5,
      change = plan(request, arg);
    const failed = remove
      ? "Image not removed."
      : request === 13
        ? "Alt text not saved."
        : "Image not resized.";
    if (
      change?.action !== request ||
      change.at !== start ||
      change.len !== end - start ||
      (!remove && imageReference(change.value)?.key !== ref.key)
    ) {
      problem.textContent = failed;
      return;
    }
    const next = original.slice(0, start) + change.value + original.slice(end);
    if (next === original) return dialog.close();
    if (next.length > 16384) {
      problem.textContent = "This note is full. " + failed;
      return;
    }
    for (const control of dialog.querySelectorAll("button,input"))
      if (control !== cancel) control.disabled = true;
    const field = el.parentElement;
    try {
      await storage.checkRevision(
        revision,
        "The saved outline changed. Back up this tab before reloading.",
      );
      if (!dialog.open) return;
      if (
        !el.isConnected ||
        el.textContent !== view.value ||
        storage.edits !== revision ||
        storage.stale ||
        !apply(next, start + change.value.length, remove)
      )
        throw Error("This note changed or is now read-only.");
    } catch (error) {
      if (!dialog.open) return;
      problem.textContent = failed + " " + error.message;
      offerBackup(host, panel);
      problem.scrollIntoView({ block: "nearest" });
      return;
    }
    dialog.close();
    const target = remove
      ? document.querySelector("#snapshotMoved button")
      : field.querySelector(`.atom[data-kind="0"][data-start="${start}"]`);
    target?.focus({ preventScroll: true });
  }
}
