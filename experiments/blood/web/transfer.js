// Blood owns snapshot and OPML validation. Keep the exact file bytes between
// preview and confirmation, never a view into WASM memory (which can grow).
const count = (n, word, plural = word + "s") =>
  `${n.toLocaleString()} ${n === 1 ? word : plural}`;
const stale =
  "Another tab changed this outline. Back up this tab before reloading.";

export function transfer(w, book, host, more) {
  const { add, button, storage, root, row, out } = host;
  const limit = 20 * 1024 * 1024;
  const classic = !storage.textOnly && !storage.ordered;
  const savedHome = !!host.savedHome;
  const savedImport =
    savedHome && !!w.blood_ios_import_named && !!w.blood_ios_import_saved;
  const classicOpml =
    classic && !!w.blood_ios_import_named && !!w.blood_ios_opml;
  const savedExport = savedHome && !!w.blood_ios_opml;

  function blocked(id, importing) {
    // Empty Daily pages have no book row yet. Their host root is 0, just like
    // Home, but exporting Home here would disclose a different scope.
    if (document.querySelector("#tree").hidden)
      return "Add a note to this day first.";
    if (!classic && !savedHome) return "Open saved Home to transfer OPML.";
    if (root() !== id || (id && !row(id)))
      return "The page changed. Open the menu again.";
    if (host.busy()) return "Finish editing or selecting nodes first.";
    const { a, b } = host.positionInView(); // More may already have taken focus.
    if (a !== b || host.hasTextSelection())
      return "Clear the text selection first.";
    if (document.documentElement.classList.contains("scribble"))
      return importing
        ? "Turn off Scribble to import OPML."
        : "Turn off Scribble to export this page.";
    if (storage.stale) return stale;
    return host.opmlBlocked?.();
  }

  function branchName(name) {
    const stem = name
      .replace(/\.[^.]*$/, "")
      .replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029\ufffe\uffff]/gu, " ")
      .trim();
    const title = "Imported · " + (stem || "OPML");
    // Blood limits the label to 200 UTF-16 units. Don't split a surrogate pair.
    return title.length <= 200
      ? title
      : title.slice(0, 199).replace(/[\ud800-\udbff]$/, "") + "…";
  }

  function location(bytes, offset) {
    const prefix = new TextDecoder()
      .decode(bytes.subarray(0, offset))
      .replace(/\r\n?/g, "\n");
    let line = 1,
      column = 1;
    for (const char of prefix) {
      if (char === "\n") {
        line++;
        column = 1;
      } else column++;
    }
    return `line ${line}, column ${column} (byte ${offset})`;
  }

  function read(id, bytes, title, commit, uuids) {
    const ids = uuids ? new TextEncoder().encode(uuids.join("")) : null,
      size = bytes.length + title.length + (ids?.length || 0),
      ptr = w.blood_alloc(size, 16);
    if (!ptr) throw Error("Not enough memory. Try a smaller file.");
    try {
      const buffer = new Uint8Array(w.memory.buffer, ptr, size);
      buffer.set(bytes);
      buffer.set(title, bytes.length);
      let idsPtr = 0;
      if (ids) {
        idsPtr = ptr + bytes.length + title.length;
        buffer.set(ids, bytes.length + title.length);
      }
      const result =
        (ids
          ? w.blood_ios_import_saved(
              book,
              id,
              ptr,
              bytes.length,
              ptr + bytes.length,
              title.length,
              idsPtr,
              ids.length,
              BigInt(Date.now()),
              out,
              11,
            )
          : w.blood_ios_import_named(
              book,
              id,
              ptr,
              bytes.length,
              ptr + bytes.length,
              title.length,
              commit,
              out,
              11,
            )) >>> 0;
      const [rows, , error, offset, ...conversions] = new Uint32Array(
        w.memory.buffer,
        out,
        11,
      );
      if (!result) {
        const where = location(bytes, offset);
        throw Error(
          [
            "Try exporting a fresh OPML file.",
            "Open the destination page again.",
            `Invalid XML at ${where}. Fix the file or export it again.`,
            `Unsupported OPML at ${where}. Try a plain OPML export.`,
            "No bullets found. Export a page with at least one bullet.",
            `Import limit reached at ${where}. Try a smaller or less deeply nested outline.`,
            "Not enough room in this outline. Import a smaller branch.",
            "Rename the file and try again.",
            "A mirror creates a loop or has no independent source.",
          ][error],
        );
      }
      return { result, rows, conversions };
    } finally {
      w.blood_free(ptr, size);
    }
  }

  function showConversions(
    parent,
    [splits, blanks, literal, metadata, mirrors],
  ) {
    const items = [
      splits && `${count(splits, "field")} split into child bullets`,
      blanks && `${count(blanks, "blank line")} skipped`,
      literal && `Formatting may change in ${count(literal, "field")}`,
      metadata &&
        `${count(metadata, "metadata field or type", "metadata fields or types")} omitted`,
      mirrors &&
        `${count(mirrors, "mirror")} imported as ${mirrors === 1 ? "a separate copy" : "separate copies"}`,
    ].filter(Boolean);
    if (!items.length) return;
    const list = add(parent, "ul");
    for (const text of items) add(list, "li", text);
  }

  function download(id) {
    const size = w.blood_ios_opml(book, id, out, 0) >>> 0;
    if (!size)
      throw Error(
        "This page is too large or contains text that OPML can’t represent. Try a smaller branch.",
      );
    const ptr = w.blood_alloc(size, 16);
    if (!ptr) throw Error("Not enough memory. Try a smaller branch.");
    try {
      if (w.blood_ios_opml(book, id, ptr, size) >>> 0 !== size)
        throw Error("Could not export this page.");
      const file = new Blob([new Uint8Array(w.memory.buffer, ptr, size)], {
        type: "text/x-opml;charset=utf-8",
      });
      const slug = (row(id)?.value || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
        .replace(/-+$/, "");
      saveFile(file, slug || "export", "opml");
    } finally {
      w.blood_free(ptr, size);
    }
  }

  if (storage.outlineFile) {
    document
      .querySelector("#localState")
      .addEventListener("localbackup", () => outline(host));
    if (storage.textOnly)
      button(more, "Export JSON…", () =>
        outline(host, false, true),
      ).ariaHasPopup = "dialog";
    if (
      storage.textOnly &&
      (storage.copy || host.localOutline?.()) &&
      w.blood_ios_trash_json
    )
      button(more, "Export removed items…", () =>
        outline(host, false, "removed"),
      ).ariaHasPopup = "dialog";
    // Recovery also opens this sheet. Only the normal More action in a
    // local, non-lab outline may offer to include private file contents.
    button(more, "Back up outline…", () =>
      outline({ ...host, offerFiles: host.localOutline?.() }),
    ).ariaHasPopup = "dialog";
    if (storage.readonly) return;
    button(more, "Open backup as a copy…", () =>
      outline(host, true),
    ).ariaHasPopup = "dialog";
    if (w.blood_ios_from_json)
      button(more, "Open synthetic JSON…", () =>
        outline(host, true, true),
      ).ariaHasPopup = "dialog";
  }
  const transferItems = [];
  if (classicOpml || savedImport) {
    const item = button(more, "Import OPML…", () => open(true));
    item.ariaHasPopup = "dialog";
    if (savedImport) transferItems.push([item, true]);
  }
  if (classicOpml || savedExport) {
    const item = button(more, "Export OPML…", () => open(false));
    item.ariaHasPopup = "dialog";
    if (savedExport) transferItems.push([item, false]);
  }
  // Saved Home hides both actions while they cannot safely name the scope:
  // empty Daily pages, Scribble, text selections, stale tabs and other pages.
  if (transferItems.length)
    more.addEventListener("beforetoggle", (e) => {
      if (e.newState === "open")
        for (const [item, importing] of transferItems)
          item.hidden = !!blocked(root(), importing);
    });

  function open(importing) {
    const id = root(),
      reason = blocked(id, importing);
    const status = document.querySelector("#status");
    status.textContent = reason || "";
    if (reason) return;
    const { dialog, copy, details, problem, footer } = sheet(
      host,
      importing ? "Import OPML" : "Export OPML",
    );

    function pageName(parent) {
      add(
        add(parent, "strong"),
        "bdi",
        id ? row(id).value || "Untitled" : "Home",
      ).className = id ? "words" : "";
    }
    if (!importing) {
      const current = row(id);
      const scope = add(details, "p", "Download ");
      if (id) {
        pageName(scope);
        scope.append(" and its contents");
      } else add(scope, "strong", "your entire outline");
      scope.append(
        ` · ${count(id ? current.end - current.index : host.rows().length, "bullet")}`,
      );
      add(
        details,
        "p",
        "Anyone with the file can read folded content, mirrors, spoilers, locked notes and hidden completed bullets. Attachment bytes aren’t included. Note links become text and links outside this page lose their titles.",
      );
      button(footer, "Download OPML", () => {
        const reason = blocked(id, false);
        if (reason) {
          problem.textContent = reason;
          return;
        }
        try {
          download(id);
          dialog.close();
        } catch (error) {
          problem.textContent = error.message;
        }
      }).className = "primary";
      dialog.showModal();
      return;
    }

    const input = add(dialog, "input");
    Object.assign(input, {
      type: "file",
      accept: ".opml,.xml,text/x-opml,application/xml,text/xml",
      hidden: true,
    });
    const choose = button(footer, "Choose file", () => input.click());
    choose.className = "primary";
    input.oncancel = () => dialog.close();
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) {
        dialog.close();
        return;
      }
      input.value = "";
      choose.disabled = true;
      problem.textContent = "";
      details.replaceChildren("Checking file…");
      function failed(message) {
        details.replaceChildren();
        const fileName = add(details, "p");
        fileName.className = "filename";
        add(fileName, "bdi", file.name).className = "words";
        problem.textContent = `Nothing imported. ${message}`;
        copy.scrollTop = 0;
        if (storage.stale) {
          choose.hidden = true;
          footer.firstElementChild.focus();
          return;
        }
        choose.textContent = choose.ariaLabel = "Choose another file";
        choose.hidden = choose.disabled = false;
        choose.focus();
      }
      try {
        if (file.size > limit)
          throw Error("Choose an OPML file of 20 MB or less.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!dialog.open) return;
        const reason = blocked(id, true);
        if (reason) throw Error(reason);
        const name = branchName(file.name),
          title = new TextEncoder().encode(name);
        const { rows, conversions } = read(id, bytes, title, false);
        const bullets = count(rows, "bullet");
        // Saved Home appends through Blood's host-ID path: one fresh UUID for
        // the container plus every post-split row, reused by every confirm
        // attempt of this preview and never an identity from the file.
        let uuids;
        if (savedImport) {
          try {
            uuids = Array.from({ length: rows + 1 }, () => crypto.randomUUID());
          } catch {
            failed("Couldn’t create note IDs. Nothing changed.");
            return;
          }
        }
        details.replaceChildren();
        const summary = add(details, "p", `Add ${bullets} to `);
        pageName(summary);
        summary.append(".");
        const from = add(details, "p", "From: ");
        from.className = "filename";
        add(from, "bdi", file.name).className = "words";
        const branch = add(details, "p", "New branch: ");
        branch.className = "filename";
        add(branch, "bdi", name).className = "words";
        showConversions(details, conversions);
        if (conversions[6])
          add(
            details,
            "p",
            `${count(conversions[6], "mirror")} will stay linked. Edits appear wherever the bullet is mirrored.`,
          );
        if (conversions[5])
          add(
            details,
            "p",
            "Links in this import can connect to notes or files already in your outline.",
          );
        add(details, "p", "One Undo removes the whole import.");
        copy.scrollTop = 0;
        choose.hidden = true;
        const confirm = button(footer, `Import ${bullets}`, async () => {
          const reason = blocked(id, true);
          if (reason) {
            confirm.remove();
            failed(reason);
            return;
          }
          confirm.disabled = true;
          // A peer may have saved while the picker was open. Check the local
          // revision under the store's write lock before touching the live book.
          const saved = await storage.saveAndWait();
          if (!dialog.open) return;
          const issue = blocked(id, true);
          if (!saved || issue) {
            problem.textContent = `Nothing imported. ${issue || "Could not save your outline. Check your device storage and try again."}`;
            copy.scrollTop = copy.scrollHeight;
            confirm.disabled = !!issue;
            return;
          }
          let result;
          try {
            result = read(id, bytes, title, true, uuids).result;
          } catch (error) {
            confirm.remove();
            failed(error.message);
            return;
          }
          dialog.close();
          storage.save();
          host.captured();
          host.visit(result); // Zoom without unfolding: one Undo removes the entire import.
        });
        confirm.className = "primary";
        confirm.focus();
      } catch (error) {
        if (dialog.open)
          failed(
            error instanceof DOMException
              ? "Could not read this file. Try a local copy."
              : error.message,
          );
      }
    };
    dialog.showModal();
    input.click();
  }
}

function saveFile(file, slug, extension) {
  const link = document.createElement("a");
  // Match src/data/outline-actions.ts, including the local (not UTC) date.
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
  link.download = `dotflowy-${slug}-${date}.${extension}`;
  link.href = URL.createObjectURL(file);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export function sheet(host, label) {
  const { add, button } = host;
  const dialog = add(document.body, "dialog");
  dialog.id = "transfer";
  dialog.className = "sheet mode";
  dialog.ariaLabel = label;
  const copy = add(dialog, "section");
  copy.className = "copy";
  copy.tabIndex = 0;
  add(copy, "h2", dialog.ariaLabel);
  const details = add(copy, "section");
  details.id = "transferDetails";
  dialog.setAttribute("aria-describedby", details.id);
  details.role = "status";
  details.ariaAtomic = "true";
  const problem = add(copy, "output");
  problem.role = "alert";
  const footer = add(dialog, "footer");
  const cancel = button(footer, "Cancel", () => dialog.close());
  cancel.autofocus = true;
  dialog.onclose = () => {
    dialog.remove();
    host.restoreCaret?.();
  };
  dialog.setAttribute("closedby", "any");
  return { dialog, copy, details, problem, footer, cancel };
}

export function outline(host, importing = false, json = false) {
  const { add, button, storage, version } = host;
  // Unlike OPML, a .dfo always represents the entire book, even on a
  // zoomed page or an empty calendar date. Never pass a view root to it.
  const status = document.querySelector("#status");
  status.textContent =
    importing && storage.stale
      ? stale
      : host.busy?.()
        ? "Finish editing or selecting nodes first."
        : "";
  if (status.textContent) return;
  const recovery = json === "removed";
  const label = recovery
    ? "Export removed items"
    : json
      ? importing
        ? "Open synthetic JSON as a copy"
        : "Export JSON"
      : importing
        ? "Open backup as a copy"
        : "Back up outline";
  const extension = json ? "json" : "dfo";
  const { dialog, copy, details, problem, footer, cancel } = sheet(
    host,
    version ? "Back up version" : label,
  );
  dialog.showModal();
  let choose;
  if (importing) {
    const input = add(dialog, "input");
    Object.assign(input, {
      type: "file",
      accept: json ? ".json" : ".dfo,.dfpack",
      hidden: true,
    });
    choose = button(footer, "Choose file", () => input.click());
    choose.className = "primary";
    input.oncancel = () => dialog.close();
    input.onchange = () => {
      const file = input.files[0];
      input.value = "";
      if (file) preview(file);
      else dialog.close();
    };
    input.click();
  } else preview();

  async function preview(file) {
    if (choose) choose.disabled = true;
    problem.textContent = "";
    details.replaceChildren("Checking outline…");
    let checked;
    try {
      checked = await (version
        ? version.backup()
        : storage.outlineFile(file, json, null, host.offerFiles));
    } catch (error) {
      if (!dialog.open) return;
      details.replaceChildren();
      if (file)
        add(add(details, "p"), "bdi", file.name).className = "filename words";
      const reason =
        error instanceof DOMException
          ? "Could not read the outline. Check the file and local storage."
          : error.message;
      problem.textContent = file
        ? `Nothing opened. ${reason} Your current outline stays unchanged.`
        : reason;
      if (choose) {
        choose.textContent = choose.ariaLabel = "Choose another file";
        choose.disabled = false;
        choose.focus();
      }
      return;
    }
    if (!dialog.open) return;
    choose?.remove();
    details.replaceChildren();
    const { files } = checked;
    const summary = add(details, "p");
    add(
      summary,
      "strong",
      file
        ? "New saved copy"
        : recovery
          ? "Removed items only"
          : json
            ? "Live outline only"
            : "Entire local outline",
    );
    summary.append(` · ${count(checked.rows, "bullet")}`);
    if (checked.removed)
      add(details, "p", `Trash · ${count(checked.removed, "removed bullet")}`);
    if (recovery)
      add(
        details,
        "p",
        "To recover these bullets, choose More → Open synthetic JSON and open the file as a new copy. Your live outline stays unchanged.",
      );
    else if (json && !file)
      add(
        details,
        "p",
        "JSON keeps the text of daily notes, but leaves out calendar links, the week start, Trash and attached files. Choose Back up outline to keep those too.",
      );
    if (file) {
      const from = add(details, "p", "From: ");
      from.className = "filename";
      add(from, "bdi", file.name).className = "words";
      add(
        details,
        "p",
        "Your current outline stays unchanged. Opening the copy clears Undo history. Find it again in Recovery Center → Saved copies.",
      );
    } else {
      if (checked.warning)
        add(details, "p", checked.warning).className = "warning";
      if (checked.warning && !storage.readonly) {
        add(
          details,
          "p",
          "Check Downloads before reloading. If the file is missing, keep this tab open and try again.",
        );
      }
      if (!files)
        add(
          details,
          "p",
          "Anyone with this file can read its contents, including folded branches, spoilers and text hidden by Scribble.",
        );
    }
    if (recovery) {
      add(
        details,
        "p",
        "Downloading does not erase the removed items from this copy. Removed mirrors export as plain placeholders. Restore from Trash or use a .dfo backup to keep their connection.",
      );
    } else if (files && !file) {
      const privacy = add(details, "p");
      add(privacy, "strong", "Keep this backup private. ");
      privacy.append(
        "It isn’t encrypted. Anyone with it can read hidden text, Trash and any included files.",
      );
    } else if (files) {
      add(details, "p", "Only open attachments from people you trust.");
    } else if (checked.textOnly) {
      add(
        details,
        "p",
        file
          ? "Use sample data only. Mirrors share text and completion. Locked branches can fold, but their content stays read-only."
          : "Includes your edits, task completion and folded branches. Keeps original IDs, extra fields and mirror fallback text.",
      );
    } else
      add(
        details,
        "p",
        "Daily notes and local note links are preserved. Attached files and preferences aren’t included.",
      );
    let include, omit;
    if (files?.error) {
      add(
        details,
        "p",
        `Files can’t be included. ${files.error} A .dfo saves only references.`,
      ).className = "warning";
    } else if (files) {
      const block = add(details, "section");
      block.className = "packFiles";
      if (!file && files.count) {
        const label = add(block, "label");
        include = add(label, "input");
        include.type = "radio";
        include.name = "contents";
        label.append("Outline and available files");
        const other = add(block, "label");
        omit = add(other, "input");
        omit.type = "radio";
        omit.name = "contents";
        other.append("Outline only");
      } else add(block, "strong", "Images and documents");
      const totals = add(block, "p");
      totals.id = "packTotals";
      const note = add(block, "p");
      function describe() {
        const packed = file || include?.checked;
        totals.textContent = `${count(files.count, "file")} ${packed ? "included" : "available"} · ${count(files.size, "byte")} · ${files.missing.toLocaleString()} missing`;
        note.textContent = !files.count
          ? "No files are available in this copy. A .dfo keeps the references."
          : packed
            ? "Includes available files in Trash. Missing files stay as references."
            : omit?.checked
              ? `${count(files.count, "file")} won’t be backed up. Keep the originals before clearing browser data.`
              : "Choose whether to include files, including those in Trash.";
      }
      describe();
      if (files.missing) {
        const list = add(block, "details");
        list.open = files.missing === 1;
        add(
          list,
          "summary",
          `Missing ${files.missing === 1 ? "file" : "files"} · References only`,
        );
        for (const label of files.labels)
          add(list, "p", label).className = "words";
      }
      if (include) {
        include.setAttribute("aria-describedby", totals.id);
        omit.setAttribute("aria-describedby", totals.id);
        include.onchange = omit.onchange = () => {
          describe();
          confirm.disabled = false;
          confirm.textContent = confirm.ariaLabel = include.checked
            ? "Download .dfpack"
            : "Download .dfo";
        };
      }
    } else if (checked.textOnly)
      add(
        details,
        "p",
        file
          ? "The new copy keeps file references, not the files."
          : "Only file references are included. Download attached files separately before clearing browser data.",
      );
    copy.scrollTop = 0;
    const action = version
      ? "Back up this version"
      : checked.warning && !checked.partial
        ? "Back up this tab"
        : "Download ." + extension;
    const confirm = button(
      footer,
      file ? "Open as copy" : include ? "Download" : action,
      async () => {
        if (host.busy?.()) {
          problem.textContent = "Finish editing or selecting nodes first.";
          return;
        }
        const packed = include?.checked;
        if (include) include.disabled = omit.disabled = true;
        confirm.disabled = cancel.disabled = true;
        dialog.oncancel = (e) => e.preventDefault();
        problem.textContent = "";
        try {
          if (file) {
            const id = await checked.restore();
            if (!dialog.open) return;
            const url = new URL(window.location.href);
            url.searchParams.set("copy", id);
            url.hash = "";
            window.location.assign(url.href);
          } else {
            if (packed && !host.localOutline())
              throw Error(
                "The outline changed. Close this preview and start again.",
              );
            const bytes = await checked.download(packed);
            if (!dialog.open) return;
            const slug = version
              ? version.name.toLowerCase().replaceAll(" ", "-")
              : recovery
                ? "removed"
                : "outline";
            saveFile(
              new Blob([bytes], {
                type: json ? "application/json" : "application/octet-stream",
              }),
              slug,
              packed ? "dfpack" : extension,
            );
            if (checked.warning && !storage.readonly && !checked.partial) {
              const detail = json
                ? "Open synthetic JSON"
                : "Open backup as a copy";
              document
                .querySelector("#localState")
                .dispatchEvent(new CustomEvent("backuprequested", { detail }));
            }
            dialog.close();
          }
        } catch (error) {
          confirm.disabled = cancel.disabled = false;
          dialog.oncancel = null;
          const reason =
            error instanceof DOMException
              ? "Cannot access local storage. Check available space and try again."
              : error.message;
          problem.textContent = file
            ? `${reason} Your current outline stays unchanged.`
            : reason;
          if (!file) confirm.disabled = true;
          copy.scrollTop = copy.scrollHeight;
        }
      },
    );
    confirm.className = "primary";
    if (include) {
      confirm.disabled = true;
      include.focus({ preventScroll: true });
    } else if (!checked.warning) confirm.focus();
  }
}
