import { isString } from "./predicates.js";
// Private to the browser pilot. The two slots never share stored bytes: losing
// either the current snapshot or its last text edit leaves a separate backup.
import { outline } from "./transfer.js";
const maxSnapshot = 64 * 1024 * 1024;
const changed =
  "The saved outline changed. Close this preview and start again.";
const unsaved = "Unsaved edits in this tab. Back up this tab before leaving.";
const copyId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function copyURL(id) {
  const url = new URL(location.href);
  url.hash = "";
  if (id === null) url.searchParams.delete("copy");
  else url.searchParams.set("copy", id);
  return url.href;
}
function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("blood-outline-preview", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("books");
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(Error("Close other local preview tabs and reload."));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

// Bind the small row overlay to the exact snapshot it was written against.
// Blood also checks its binary format and checksum before constructing a book.
function checksum(value) {
  let sum = 2166136261;
  if (isString(value)) {
    for (let i = 0; i < value.length; i++)
      sum = Math.imul(sum ^ value.charCodeAt(i), 16777619);
  } else
    for (let i = 0; i < value.length; i++)
      sum = Math.imul(sum ^ value[i], 16777619);
  return sum >>> 0;
}
function seal({ revision, slot, base, edit, savedAt, journal }) {
  const fields = [revision, slot, base, edit];
  if (savedAt !== undefined) fields.push(savedAt); // Existing local previews predate timestamps.
  if (journal !== undefined) fields.push(journal);
  return checksum(JSON.stringify(fields));
}
function revision(slot, base, edit, journal) {
  const record = {
    revision: crypto.randomUUID(),
    slot,
    base,
    edit,
    savedAt: Date.now(),
  };
  if (journal !== undefined) record.journal = journal;
  record.check = seal(record);
  return record;
}

// Only Blood knows which tokens are attachments, including in folded rows
// and Trash. Never enumerate stored files: Undo can still own removed bytes.
function fileKeys(w, h, out) {
  const length = w.blood_ios_file_keys(h, out, 0) >>> 0;
  if (!length) return [];
  if (length === 0xffffffff)
    throw Error("Could not list attachments. Check the 4,096-file limit.");
  const ptr = w.blood_alloc(length, 16);
  if (!ptr) throw Error("Not enough memory to list attachments.");
  try {
    if (w.blood_ios_file_keys(h, ptr, length) >>> 0 !== length)
      throw Error("Could not list every attachment.");
    const list = new TextDecoder("utf-8", { fatal: true }).decode(
      new Uint8Array(w.memory.buffer, ptr, length),
    );
    if (!list.endsWith("\n")) throw Error("Incomplete attachment list.");
    return list
      .slice(0, -1)
      .split("\n")
      .map((line) => {
        const tab = line.indexOf("\t");
        if (tab < 1) throw Error("Incomplete attachment list.");
        return { name: line.slice(0, tab), label: line.slice(tab + 1) };
      });
  } finally {
    w.blood_free(ptr, length);
  }
}

function fileSummary(inventory, { entries, size }) {
  const present = new Set(entries.map((entry) => entry.name));
  const missing = inventory.filter((item) => !present.has(item.name));
  if (inventory.length !== missing.length + entries.length)
    throw Error("Could not verify the attached files.");
  return {
    count: entries.length,
    size,
    missing: missing.length,
    labels: missing.map(
      ({ label, name }) =>
        label.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").trim() ||
        `Unnamed image (${name.split(".").at(-1)})`,
    ),
  };
}

function sealPack(w, base, { entries, length }) {
  const ptr = w.blood_alloc(length, 16);
  if (!ptr) throw Error("Not enough memory to back up files.");
  try {
    const bytes = new Uint8Array(w.memory.buffer, ptr, length),
      view = new DataView(w.memory.buffer, ptr, length);
    const encoder = new TextEncoder();
    bytes.set(encoder.encode("DFP1"));
    view.setUint32(4, 0, true);
    view.setUint32(8, base.length, true);
    view.setUint32(12, entries.length, true);
    bytes.set(base, 16);
    let offset = 16 + base.length;
    for (const { name, data } of entries) {
      view.setUint32(offset, name.length, true);
      offset += 4;
      bytes.set(encoder.encode(name), offset);
      offset += name.length;
      view.setUint32(offset, data.length, true);
      offset += 4;
      bytes.set(data, offset);
      offset += data.length;
    }
    if (offset !== length || w.blood_ios_seal_pack(ptr, length) !== 1)
      throw Error(
        "Could not verify the backup with files. Nothing downloaded.",
      );
    return new Uint8Array(w.memory.buffer, ptr, length).slice();
  } finally {
    w.blood_free(ptr, length);
  }
}

function openPack(w, bytes) {
  // Don't inspect even the embedded outline length until Blood has checked
  // the entire envelope, checksum, limits, unique keys and references.
  const ptr = w.blood_alloc(bytes.length, 16);
  if (!ptr) throw Error("Not enough memory to check this backup.");
  try {
    new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes);
    if (w.blood_ios_check_pack(ptr, bytes.length) !== 1)
      throw Error(
        "This .dfpack is damaged or unsupported. Choose a valid backup.",
      );
  } finally {
    w.blood_free(ptr, bytes.length);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length),
    decoder = new TextDecoder("utf-8", { fatal: true });
  let offset = 16 + view.getUint32(8, true);
  const base = bytes.slice(16, offset),
    entries = [];
  let size = 0;
  function next() {
    const n = view.getUint32(offset, true);
    offset += 4;
    const value = bytes.subarray(offset, offset + n);
    offset += n;
    return value;
  }
  const count = view.getUint32(12, true);
  for (let i = 0; i < count; i++) {
    const name = decoder.decode(next()),
      data = next();
    entries.push({ name, data });
    size += data.length;
  }
  return { base, entries, size };
}

export async function openLocal(
  w,
  rootKey,
  seed,
  state,
  out,
  write,
  copy = null,
) {
  const prefix = `${rootKey}:copy:`;
  const key = copy === null ? rootKey : prefix + copy;
  const db = await connect();
  function snapshot(h, json = false) {
    const encode =
      json === "removed"
        ? w.blood_ios_trash_json
        : json
          ? w.blood_ios_to_json
          : w.blood_ios_book_snapshot;
    const length = Number(encode(h, out, 0));
    if (!length && json === "removed")
      throw Error("No removed items in this copy.");
    if (!length) throw Error("Cannot snapshot this outline.");
    const ptr = w.blood_alloc(length, 16);
    if (!ptr) throw Error("Not enough memory to save.");
    try {
      if (Number(encode(h, ptr, length)) !== length)
        throw Error("Incomplete snapshot.");
      return new Uint8Array(w.memory.buffer, ptr, length).slice();
    } finally {
      w.blood_free(ptr, length);
    }
  }
  function restore(bytes, json = false) {
    const ptr = w.blood_alloc(bytes.length, 16);
    if (!ptr) throw Error("Not enough memory to open.");
    try {
      new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes);
      return json
        ? w.blood_ios_from_json(ptr, bytes.length)
        : w.blood_ios_restore(ptr, bytes.length);
    } finally {
      w.blood_free(ptr, bytes.length);
    }
  }
  function load(record, bytes) {
    if (
      !record ||
      !(bytes instanceof Uint8Array) ||
      !bytes.length ||
      bytes.length > maxSnapshot
    )
      return;
    if (
      !isString(record.revision) ||
      ![0, 1].includes(record.slot) ||
      !Number.isInteger(record.base)
    )
      return;
    if (record.savedAt !== undefined && !Number.isSafeInteger(record.savedAt))
      return;
    const edit = record.edit;
    if (
      edit !== null &&
      (!Array.isArray(edit) ||
        edit.length !== 2 ||
        !Number.isInteger(edit[0]) ||
        !isString(edit[1]) ||
        edit[1].length > 16384)
    )
      return;
    if (record.check !== seal(record) || record.base !== checksum(bytes))
      return;
    const h = restore(bytes);
    if (!h || !edit) return h;
    // Replay only a whole-row replacement. Reopen once to discard the synthetic
    // undo entry: history, composition and the pending cut belong to this tab.
    try {
      const [id, value] = edit;
      write(out, value);
      if (w.blood_ios_mutate(h, id, 0, out, value.length) !== id) return;
      return restore(snapshot(h));
    } finally {
      w.blood_ios_drop_book(h);
    }
  }
  function show(kind, message) {
    state.dataset.state = kind;
    state.textContent = message;
  }
  function readVersions(source = key) {
    return new Promise((resolve, reject) => {
      const store = db.transaction("books").objectStore("books");
      const details =
        copy !== null && source === key ? store.get([source, "details"]) : null;
      const reads = ["current", "previous", "checkpoint", 0, 1].map((part) =>
        store.get([source, part]),
      );
      store.transaction.oncomplete = () => {
        const [current, previous, checkpoint, ...slots] = reads.map(
          (r) => r.result,
        );
        resolve({
          fresh: reads.every((r) => r.result === undefined),
          current,
          details: details?.result,
          versions: [
            { name: "Current", record: current, bytes: slots[current?.slot] },
            {
              name: "Previous",
              record: previous,
              bytes: slots[previous?.slot],
            },
            {
              name: "Before typing",
              record: checkpoint?.record,
              bytes: checkpoint?.bytes,
            },
          ],
        });
      };
      store.transaction.onabort = () =>
        reject(Error("Cannot read local storage."));
    });
  }
  const initial = await readVersions();
  if (initial.fresh && copy !== null)
    throw Error("This restored copy is not available in this browser.");
  let head = initial.current,
    committed = initial.versions[0].bytes;
  let book;
  if (!initial.fresh) book = load(head, committed);
  else if (rootKey === "expedition") {
    const sample = await fetch("./Expedition.dfo");
    if (!sample.ok)
      throw Error("Could not download the sample. Reload to try again.");
    book = restore(new Uint8Array(await sample.arrayBuffer()));
    if (!book) throw Error("The sample did not pass the backup check.");
  } else book = seed();
  const readonly = !book;
  if (readonly) {
    for (const { record, bytes } of initial.versions.slice(1)) {
      book = load(record, bytes);
      if (book) break;
    }
    if (!book) throw Error("Local data is damaged. No valid backup found.");
    show(
      "recovered",
      "Read-only backup · Latest save damaged. Local data left untouched.",
    );
  }

  // Every structural operation starts a new base. Typing on one row only
  // changes the small overlay until the next structural edit or row switch.
  const ordered =
    !readonly && head?.journal
      ? (await import("./ordered.js")).ordered(head.journal, () =>
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              snapshot(book, true),
            ),
          ),
        )
      : null;
  let base = committed,
    hash = head?.base,
    mirrored = false,
    edit = head?.edit;
  let writing = false,
    dirty = false,
    stale = false,
    edits = 0;
  let typingId,
    lastInput,
    checkpoint = false;
  // A capture must retain the draft until the transaction carrying the new
  // row commits. A queued save can span more than one transaction.
  const pending = [];
  function settled(ok) {
    for (const resolve of pending.splice(0)) resolve(ok);
  }
  function saveAndWait() {
    if (readonly || stale) return Promise.resolve(false);
    return new Promise((resolve) => {
      pending.push(resolve);
      save();
    });
  }
  // Requesting a download isn't a local save or proof it reached disk.
  const guidance = document.createElement("div");
  guidance.id = "backupNext";
  guidance.role = "status";
  state.addEventListener("backuprequested", (event) => {
    guidance.textContent =
      "Check the downloaded file in Downloads. If it’s missing, keep this tab open and try Back up again. " +
      (stale
        ? "Once verified, reload"
        : "Once verified, try Retry. If saving still fails, reload") +
      " and choose More → " +
      event.detail +
      ".";
    state.after(guidance);
  });
  function save(change = null, action) {
    edits++; // Even a stale tab can keep editing its in-memory book.
    guidance.remove();
    if (stale || readonly) return;
    ordered?.record(action);
    const now = Date.now();
    if (change && (change[0] !== typingId || now - lastInput > 60000))
      checkpoint = true;
    typingId = change?.[0];
    lastInput = now;
    if (!change || (edit && edit[0] !== change[0])) base = null;
    edit = change;
    dirty = true;
    if (!writing) flush();
  }
  function flush() {
    writing = true;
    dirty = false;
    // A retry isn't a recovery. Keep the same warning and focused controls
    // until the entire queue commits, even when typing starts the retry.
    if (state.dataset.failure) state.dataset.state = "pending";
    else show("pending", "");
    try {
      const sameBase = !!base;
      if (!sameBase) {
        base = snapshot(book);
        hash = checksum(base);
        edit = null;
        mirrored = false;
      }
      const slot = head ? 1 - head.slot : 0;
      const next = revision(slot, hash, edit, ordered?.journal),
        nextBase = base;
      const bytes = mirrored ? null : base,
        keep = checkpoint;
      checkpoint = false;
      const tx = db.transaction("books", "readwrite", { durability: "strict" });
      const store = tx.objectStore("books"),
        read = store.get([key, "current"]);
      let writeError;
      // The compare and all writes run under the same IDB write lock.
      // No await inside an active transaction (including WebKit).
      read.onsuccess = () => {
        try {
          if (JSON.stringify(read.result) !== JSON.stringify(head)) {
            stale = true;
            tx.abort();
            return;
          }
          if (keep && head)
            store.put({ record: head, bytes: committed }, [key, "checkpoint"]);
          if (bytes) store.put(bytes, [key, slot]);
          if (head) store.put(head, [key, "previous"]);
          store.put(next, [key, "current"]);
        } catch (error) {
          writeError = error;
          tx.abort();
        }
      };
      tx.onabort = () => {
        checkpoint ||= keep;
        failed(writeError ?? tx.error);
      };
      tx.oncomplete = () => {
        mirrored = sameBase && base !== null;
        committed = nextBase;
        head = next;
        writing = false;
        if (dirty) flush();
        else {
          const retryFocused =
            state.firstElementChild === document.activeElement;
          delete state.dataset.failure;
          show("saved", "");
          settled(true);
          // The strip's Retry and subsequent edits can commit a pending capture
          // after its dialog closed. Notify only when the live book is durable.
          state.dispatchEvent(
            new CustomEvent("localsaved", { detail: { retryFocused } }),
          );
        }
      };
    } catch (error) {
      failed(error);
    }
  }
  function failed(error) {
    writing = false;
    dirty = true;
    base = null;
    settled(false);
    const reason = stale
      ? "Another tab changed this outline"
      : error?.name === "QuotaExceededError"
        ? "Storage full"
        : "Storage error";
    const message = `Not saved · ${reason}. Your changes are only in this tab. `;
    if (state.dataset.failure) {
      if (state.dataset.failure !== reason) state.firstChild.data = message;
      state.dataset.failure = reason;
      state.dataset.state = stale ? "stale" : "error";
      if (stale) {
        // Another tab saved during Retry. Keep the remaining recovery action reachable.
        const retry = state.firstElementChild;
        if (retry === document.activeElement) state.lastElementChild.focus();
        retry.remove();
      }
      return;
    }
    state.dataset.failure = reason;
    show(stale ? "stale" : "error", message);
    if (!stale) {
      const retry = document.createElement("button");
      retry.textContent = "Retry";
      retry.onmousedown = (e) => e.preventDefault();
      retry.onclick = () => {
        if (!writing) save();
      };
      state.append(retry);
    }
    const backup = document.createElement("button");
    backup.textContent = "Back up…";
    backup.ariaHasPopup = "dialog";
    backup.onclick = () => state.dispatchEvent(new Event("localbackup"));
    state.append(backup);
  }
  window.addEventListener("beforeunload", (event) => {
    if (writing || dirty) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  // Read keys first. A list of copies must not load every outline and backup.
  function copies() {
    return new Promise((resolve, reject) => {
      const store = db.transaction("books").objectStore("books"),
        items = [];
      const keys = store.getAllKeys(
        IDBKeyRange.bound([prefix], [prefix + "\uffff"]),
      );
      keys.onsuccess = () => {
        for (const [source, part] of keys.result) {
          const id = source.slice(prefix.length);
          if (part !== "current" || !copyId.test(id)) continue;
          const current = store.get([source, "current"]),
            details = store.get([source, "details"]);
          details.onsuccess = () => {
            const record = current.result,
              info = details.result;
            const date = Number.isSafeInteger(info?.createdAt)
              ? info.createdAt
              : Number.isSafeInteger(record?.savedAt)
                ? record.savedAt
                : 0;
            const name =
              isString(info?.name) && info.name ? info.name : "Restored copy";
            items.push({
              id,
              name,
              date,
              current: id === copy,
              revision: record?.revision,
              open: () => switchBook(id, record),
              async savedRows(parents) {
                // Compare exactly the revision offered for switching. Never silently
                // substitute a previous slot for an unreadable current draft.
                const { current, versions } = await readVersions(source);
                if (
                  !current?.journal ||
                  JSON.stringify(current) !== JSON.stringify(record)
                )
                  throw Error(changed);
                const h = load(current, versions[0].bytes);
                if (!h)
                  throw Error(
                    "Can’t verify this saved copy. Check Recovery Center before switching.",
                  );
                try {
                  if (!(w.blood_ios_row_policy(h, 0) & 1)) throw Error(changed);
                  const rows = JSON.parse(
                    new TextDecoder("utf-8", { fatal: true }).decode(
                      snapshot(h, true),
                    ),
                  );
                  // Review can identify local edits only from this exact sealed revision.
                  return {
                    rows,
                    journal: current.journal,
                    parents: parents?.(h),
                  };
                } finally {
                  w.blood_ios_drop_book(h);
                }
              },
            });
          };
        }
      };
      store.transaction.oncomplete = () =>
        resolve(items.sort((a, b) => (b.date || 0) - (a.date || 0)));
      store.transaction.onabort = () =>
        reject(Error("Cannot read saved copies."));
    });
  }
  async function storedHead(other) {
    const store = db.transaction("books").objectStore("books");
    const read = store.get([key, "current"]);
    // A guided capture depends on the reviewed source as well as the open
    // destination. Read both heads in the same IndexedDB transaction.
    const paired = other && store.get([prefix + other.id, "current"]);
    await new Promise((resolve, reject) => {
      store.transaction.oncomplete = () => resolve();
      store.transaction.onabort = () =>
        reject(Error("Cannot read local storage."));
    });
    if (paired && paired.result?.revision !== other.revision)
      throw Error(changed);
    return JSON.stringify(read.result);
  }
  // A destructive preview must not rotate backups. Drain existing writes, then
  // check the same local edit and persisted revision again at confirmation.
  async function checkRevision(expected, changedMessage = changed, other) {
    if (writing) await new Promise((resolve) => pending.push(resolve));
    if (dirty || readonly || stale) throw Error(unsaved);
    const saved = await storedHead(other);
    if (
      expected !== edits ||
      writing ||
      dirty ||
      stale ||
      saved !== JSON.stringify(head)
    )
      throw Error(changedMessage);
  }
  // Immutable, per-copy bytes are deliberately outside snapshot slots. Keep
  // removed files for Undo, Redo and earlier revisions of this same copy.
  function readFile(name) {
    return new Promise((resolve, reject) => {
      const read = db
        .transaction("books")
        .objectStore("books")
        .get([key, "file", name]);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
  }
  function backupFiles(names, base) {
    // Hold exactly the bytes counted in the preview. Read one at a time so
    // an over-limit copy can't load its entire 250 MB store into memory.
    return new Promise((resolve, reject) => {
      const store = db.transaction("books").objectStore("books"),
        tx = store.transaction;
      const entries = [];
      let index = 0,
        length = 16 + base.length,
        size = 0;
      let failure =
        "Could not read every attachment. Check local storage and try again.";
      function next() {
        if (index === names.length) return;
        const name = names[index++];
        let read;
        try {
          read = store.get([key, "file", name]);
        } catch {
          tx.abort();
          return;
        }
        read.onsuccess = () => {
          const bytes = read.result;
          if (bytes !== undefined) {
            if (
              !(bytes instanceof ArrayBuffer) ||
              !bytes.byteLength ||
              bytes.byteLength > 10_000_000
            ) {
              failure =
                "Each attachment must be nonempty and no larger than 10 MB.";
              tx.abort();
              return;
            }
            length += 8 + name.length + bytes.byteLength;
            if (length > maxSnapshot || entries.length >= 4096) {
              failure = "The backup with files exceeds 64 MiB or 4,096 files.";
              tx.abort();
              return;
            }
            entries.push({ name, data: new Uint8Array(bytes) });
            size += bytes.byteLength;
          }
          next();
        };
      }
      tx.onabort = () => reject(Error(failure));
      tx.oncomplete = () => resolve({ entries, size, length });
      next();
    });
  }
  function storeFile(name, bytes, ready) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("books", "readwrite", { durability: "strict" }),
        store = tx.objectStore("books");
      const check = store.get([key, "current"]),
        usage = store.get([key, "fileBytes"]);
      let failure = "Could not save the file. Check available browser storage.";
      usage.onsuccess = () => {
        try {
          if (
            !textOnly ||
            readonly ||
            writing ||
            dirty ||
            stale ||
            JSON.stringify(check.result) !== JSON.stringify(head) ||
            !ready()
          ) {
            failure = changed;
            tx.abort();
            return;
          }
          const used = usage.result ?? 0;
          if (
            !Number.isSafeInteger(used) ||
            used < 0 ||
            used + bytes.byteLength > 250_000_000
          ) {
            failure =
              "This copy can store up to 250 MB, including removed files.";
            tx.abort();
            return;
          }
          store.add(bytes, [key, "file", name]);
          store.put(used + bytes.byteLength, [key, "fileBytes"]);
        } catch {
          tx.abort();
        }
      };
      // An individual request can succeed and the transaction still abort.
      tx.onabort = () => reject(Error(failure));
      tx.oncomplete = () => resolve();
    });
  }
  async function switchBook(id, expected) {
    if (writing || dirty || stale) throw Error(unsaved);
    const current = head;
    const target = await readVersions(id === null ? rootKey : prefix + id);
    if (
      id !== null &&
      JSON.stringify(target.current) !== JSON.stringify(expected)
    )
      throw Error(changed);
    // Permit the same read-only fallback as startup, but never leave this book
    // for a missing or wholly damaged destination.
    if (
      !target.versions.some(({ record, bytes }) => {
        const h = load(record, bytes);
        if (!h) return false;
        w.blood_ios_drop_book(h);
        return true;
      })
    )
      throw Error(
        "This outline is missing or damaged. Your current outline stays open.",
      );
    const saved = await storedHead();
    if (
      writing ||
      dirty ||
      stale ||
      head !== current ||
      saved !== JSON.stringify(current)
    )
      throw Error(changed);
    location.assign(copyURL(id));
  }
  const textOnly = !!(w.blood_ios_row_policy?.(book, 0) & 1);
  if (copy !== null) {
    const back = state.parentNode.querySelector("a");
    const info = initial.details;
    const name =
      isString(info?.name) && info.name
        ? info.name.replace(/^Restored copy · /, "")
        : head?.savedAt
          ? new Date(head.savedAt).toLocaleString()
          : "";
    if (readonly || textOnly) {
      const marker = document.createElement("strong");
      marker.textContent = "Restored copy";
      back.before(marker);
    }
    if (name) {
      const label = document.createElement("bdi");
      label.className = "words";
      label.textContent = name;
      back.after(label);
    }
    // The navigator resets the title on each zoom. Keep the tab identifiable,
    // but don't expose a filename in the tab while Scribble hides it on screen.
    const tab = document.querySelector("title");
    function title() {
      const visible =
        name && !document.documentElement.classList.contains("scribble");
      const next =
        (visible ? name + " · " : "") + "Restored copy · Dotflowy Blood";
      if (tab.textContent !== next) tab.textContent = next;
    }
    const observer = new MutationObserver(title);
    observer.observe(tab, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    observer.observe(document.documentElement, { attributeFilter: ["class"] });
    title();
    back.href = copyURL(null);
    back.onclick = async (event) => {
      event.preventDefault();
      try {
        await switchBook(null);
      } catch (error) {
        document.querySelector("#status").textContent = error.message;
      }
    };
  }
  // One movable budget for the linked lab copy. If saving succeeds but the
  // link switch is interrupted, the old copy cannot spend the budget again.
  const idleKey = [rootKey, "labIdle"],
    idleLimit = 3;
  function canSpend(budget) {
    return (
      !!copy &&
      budget?.copy === copy &&
      Number.isInteger(budget.remaining) &&
      budget.remaining > 0 &&
      budget.remaining <= idleLimit
    );
  }
  function canRefreshLab() {
    return new Promise((resolve, reject) => {
      const store = db.transaction("books").objectStore("books"),
        read = store.get(idleKey);
      store.transaction.oncomplete = () => resolve(canSpend(read.result));
      store.transaction.onabort = () =>
        reject(Error("Cannot read local storage."));
    });
  }
  // Recovery and file imports both use a fresh key. The revision check, bytes,
  // head and optional display metadata must share the same write lock.
  function saveCopy(current, bytes, record, name, labBase, pack, automatic) {
    return new Promise((resolve, reject) => {
      if (writing || dirty || stale) return reject(Error(unsaved));
      const id = crypto.randomUUID(),
        destination = prefix + id;
      const tx = db.transaction("books", "readwrite", { durability: "strict" }),
        store = tx.objectStore("books");
      const budget = automatic && store.get(idleKey);
      const check = store.get([key, "current"]);
      let failure =
        "Could not save the copy. Check available storage and try again.";
      check.onsuccess = () => {
        try {
          if (
            JSON.stringify(check.result) !== JSON.stringify(current) ||
            writing ||
            dirty ||
            stale
          ) {
            failure = changed;
            tx.abort();
            return;
          }
          // The earlier read only avoids a full download. Check ownership again
          // under the same write lock that creates the new book, across all tabs.
          if (automatic && !canSpend(budget.result)) {
            tx.abort();
            return;
          }
          if (labBase)
            store.put(
              {
                copy: id,
                remaining: automatic ? budget.result.remaining - 1 : idleLimit,
              },
              idleKey,
            );
          const journal = labBase ? { base: labBase, steps: [] } : undefined;
          store.add(bytes, [destination, 0]);
          store.add(revision(0, record.base, record.edit, journal), [
            destination,
            "current",
          ]);
          store.add({ name, createdAt: Date.now() }, [destination, "details"]);
          if (pack) {
            for (const { name, data } of pack.entries)
              store.add(data.slice().buffer, [destination, "file", name]);
            store.add(pack.size, [destination, "fileBytes"]);
          }
        } catch {
          tx.abort();
        }
      };
      tx.onabort = () => reject(Error(failure));
      tx.oncomplete = () => resolve(id);
    });
  }
  // Never flush to check freshness: that would rotate the original's backups.
  // Snapshot the live book, not its base slot, so the last typing overlay and
  // its actual row revision are included in the file.
  async function outlineFile(
    file,
    json = false,
    version = null,
    offerFiles = false,
  ) {
    const current = head,
      before = edits;
    if (writing)
      throw Error(
        "A save is in progress. Wait for it to finish and try again.",
      );
    if (file && (dirty || readonly || stale)) throw Error(unsaved);
    if (file && file.size > maxSnapshot - (json ? 8 : 0))
      throw Error("Choose a smaller file. The backup must fit in 64 MB.");
    if (file && !file.size)
      throw Error("This file is empty. Choose another file.");
    const input = file && new Uint8Array(await file.arrayBuffer());
    if (file && input.length !== file.size)
      throw Error("Could not read the entire file. Try a local copy.");
    // A failed save can also leave IndexedDB unavailable. Only an explicitly
    // marked rescue download can proceed then, never a switch or file open.
    const read = () =>
      !file && (dirty || readonly || stale)
        ? storedHead().catch(() => null)
        : storedHead();
    const saved = await read();
    if (head !== current || before !== edits || writing) throw Error(changed);
    const behind =
      stale || (saved !== null && saved !== JSON.stringify(current));
    if (file && behind) throw Error(changed);
    // A selected recovery version is independent of the read-only book behind
    // the dialog. Reconstruct its own typing overlay, not the fallback's.
    if (version && saved !== null && saved !== JSON.stringify(version.current))
      throw Error(changed);
    const packed =
      input &&
      !json &&
      (/\.dfpack$/i.test(file.name) ||
        String.fromCharCode(...input.subarray(0, 4)) === "DFP1");
    const pack = packed ? openPack(w, input) : null;
    const bytes = version
      ? version.bytes
      : pack?.base || input || snapshot(book, json);
    const h = version ? load(version.record, bytes) : restore(bytes, json);
    if (!h)
      throw Error(
        !file
          ? "Could not verify this outline. Nothing downloaded."
          : json
            ? "Choose a complete synthetic NodeSchema array with valid relationships."
            : "This file is damaged or unsupported. Choose a valid .dfo or .dfpack file.",
      );
    try {
      if (!w.blood_ios_scope(h, 0, out, 4))
        throw Error("Cannot read this outline.");
      const rows = new Uint32Array(w.memory.buffer, out, 4)[1];
      const textOnly = !!(w.blood_ios_row_policy?.(h, 0) & 1);
      const removed = textOnly ? w.blood_ios_trash_count(h) : 0;
      if (file) {
        if (pack && !textOnly)
          throw Error("Choose a backup of a local outline.");
        const files = pack && fileSummary(fileKeys(w, h, out), pack);
        // Every stored base is DFO, including the first save of a JSON copy.
        const base = json ? snapshot(h) : bytes;
        const record = { base: checksum(base), edit: null };
        return {
          rows,
          textOnly,
          removed,
          files,
          restore: (labBase, { automatic } = {}) =>
            saveCopy(
              current,
              base,
              record,
              file.name,
              labBase,
              pack,
              automatic,
            ),
        };
      }
      const downloadBytes = version?.record.edit ? snapshot(h) : bytes;
      // Reopening either JSON projection cannot tell us what it omitted.
      const partial = !!json && w.blood_ios_trash_count(book) > 0;
      let warning = version
        ? `Read-only backup. This file contains the selected version: ${version.name}. Newer edits aren’t included. The damaged save stays untouched.`
        : readonly
          ? "Read-only backup. The latest save is damaged. This file contains the earlier version shown here. Newer edits aren’t included."
          : behind
            ? "Another tab changed the saved outline. This file contains only this tab’s version, not the other tab’s changes."
            : dirty && partial
              ? "Unsaved edits. This JSON is not a full backup. Choose Back up outline before leaving."
              : dirty
                ? "Unsaved edits. This file includes the edits in this tab. Downloading won’t save them in this browser."
                : "";
      if (saved === null)
        warning +=
          " Local storage is unavailable. The saved version can’t be checked.";
      let files, available;
      if (offerFiles && textOnly && !json && !version && !warning && !ordered) {
        try {
          const names = fileKeys(w, h, out);
          if (names.length) {
            available = await backupFiles(
              names.map((item) => item.name),
              downloadBytes,
            );
            files = fileSummary(names, available);
          }
        } catch (error) {
          files = {
            error:
              error instanceof DOMException
                ? "Could not read attachments from local storage."
                : error.message,
          };
        }
      }
      return {
        rows,
        textOnly,
        removed,
        partial,
        warning,
        files,
        revision: current?.revision,
        download: async (includeFiles = false) => {
          // Even an explicitly acknowledged stale preview expires on the next edit.
          if (
            (await read()) !== saved ||
            head !== current ||
            before !== edits ||
            writing
          )
            throw Error(changed);
          if (includeFiles) {
            if (!available?.entries.length)
              throw Error("Could not include files. Nothing downloaded.");
            return sealPack(w, downloadBytes, available);
          }
          return downloadBytes;
        },
      };
    } finally {
      w.blood_ios_drop_book(h);
    }
  }
  // Decode independent handles rather than comparing against the live editor:
  // it may contain uncommitted changes or be showing a read-only fallback.
  async function history() {
    const { current, versions } = await readVersions();
    if (
      stale ||
      dirty ||
      writing ||
      JSON.stringify(current) !== JSON.stringify(head)
    )
      versions[0].name = "Last saved";
    const decoder = new TextDecoder("utf-16le", { ignoreBOM: true }),
      info = out + 32768;
    for (const version of versions) {
      const { record, bytes } = version,
        h = load(record, bytes);
      if (!h) continue;
      try {
        const rows = (version.rows = new Map()),
          ancestors = [];
        for (let i = 0; ; i++) {
          const id = w.blood_ios_row(h, i, false, out, 16384, info, 5);
          if (!id) break;
          const [length, depth, folded, done] = new Uint32Array(
            w.memory.buffer,
            info,
            4,
          );
          const text = decoder.decode(
            new Uint16Array(w.memory.buffer, out, length),
          );
          const marked = textOnly && !!w.blood_ios_is_bookmarked(h, id);
          rows.set(id, {
            id,
            text,
            done,
            folded,
            marked,
            parent: ancestors[depth - 1] || 0,
            line: i + 1,
          });
          ancestors[depth] = id;
        }
      } finally {
        w.blood_ios_drop_book(h);
      }
      // Copy the exact validated bytes shown in this dialog. Never repoint a
      // source slot or navigate away from pending, failed or stale edits.
      if (readonly)
        version.backup = () =>
          outlineFile(null, false, {
            current,
            record,
            bytes,
            name: version.name,
          });
      version.restore = () =>
        saveCopy(current, bytes, record, "Restored copy · " + version.name);
    }
    const [, previous, checkpoint] = versions;
    if (
      checkpoint.rows &&
      previous.rows &&
      checkpoint.record.revision === previous.record.revision
    )
      versions.pop();
    return versions.filter((v, i) => i === 0 || v.record !== undefined);
  }
  function withLabRows(rows, inspect) {
    if (rows === null && (writing || dirty || stale || readonly)) return;
    const h = restore(
      rows === null
        ? snapshot(book, true)
        : new TextEncoder().encode(JSON.stringify(rows)),
      true,
    );
    if (!h) return;
    const exportRows = () =>
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(snapshot(h, true)),
      );
    try {
      return inspect(h, exportRows);
    } finally {
      w.blood_ios_drop_book(h);
    }
  }
  if (initial.fresh) save();
  else if (!readonly) show("saved", "");
  return {
    book,
    key,
    copy,
    ordered,
    withLabRows,
    save,
    saveAndWait,
    readonly,
    textOnly,
    history,
    copies,
    outlineFile,
    canRefreshLab,
    checkRevision,
    storeFile,
    readFile,
    get edits() {
      return edits;
    },
    requireSnapshot() {
      base = null;
    },
    get stale() {
      return stale;
    },
  };
}

// Keep a longest ordered subsequence of common siblings. Inserting or
// deleting a row must not turn every following sibling into a move.
function movedRows(before, after) {
  const moved = new Set(),
    groups = new Map();
  for (const row of after.values()) {
    const old = before.get(row.id);
    if (!old) continue;
    if (old.parent !== row.parent) {
      moved.add(row.id);
      continue;
    }
    if (!groups.has(row.parent)) groups.set(row.parent, []);
    groups.get(row.parent).push(old);
  }
  for (const siblings of groups.values()) {
    const tails = [],
      prev = new Map();
    for (const row of siblings) {
      let lo = 0,
        hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (tails[mid].line < row.line) lo = mid + 1;
        else hi = mid;
      }
      prev.set(row, tails[lo - 1]);
      tails[lo] = row;
      moved.add(row.id);
    }
    for (let row = tails.at(-1); row; row = prev.get(row)) moved.delete(row.id);
  }
  return moved;
}
function differences(before, after) {
  const moved = movedRows(before, after),
    changes = new Map();
  function change(id, kind) {
    if (!changes.has(id)) changes.set(id, []);
    changes.get(id).push(kind);
  }
  for (const row of after.values()) {
    const { id } = row,
      old = before.get(id);
    if (!old) {
      change(id, "Added");
      continue;
    }
    if (old.text !== row.text) change(id, "Edited");
    if (moved.has(id)) change(id, "Moved");
    if (old.folded !== row.folded) change(id, "Fold");
    if (old.marked !== row.marked) change(id, "Bookmark");
    if (old.done !== row.done) change(id, "Completion");
  }
  for (const id of before.keys()) if (!after.has(id)) change(id, "Deleted");
  return changes;
}

export async function recoveryCenter(storage, add, button) {
  const dialog = add(document.body, "dialog");
  dialog.id = "recovery";
  dialog.className = "mode";
  dialog.ariaLabel = "Recovery Center";
  const header = add(dialog, "header");
  add(header, "h2", "Recovery Center");
  const close = button(header, "Close", () => dialog.close());
  const choices = add(dialog, "div"),
    body = add(dialog, "section");
  body.tabIndex = 0;
  const status = add(dialog, "output", "Checking saved versions…");
  status.role = "status";
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  const state = document.querySelector("#localState");
  function offerBackup(container) {
    const backup = button(container, "Back up this tab", () => {
      dialog.close();
      state.dispatchEvent(new Event("localbackup"));
    });
    backup.className = "primary";
    backup.ariaHasPopup = "dialog";
  }
  try {
    const versions = await storage.history();
    if (!dialog.open) return;
    const valid = versions.filter((v) => v.rows);
    const footer = add(dialog, "footer"),
      notice = add(footer, "span");
    let rescue =
      !storage.readonly && (storage.stale || versions[0].name === "Last saved");
    let selected;
    if (storage.readonly)
      button(footer, "Back up version…", () =>
        outline({ add, button, storage, version: selected }),
      ).ariaHasPopup = "dialog";
    function showRescue() {
      rescue = true;
      notice.textContent =
        "Back up this tab’s entire outline, including unsaved edits. This won’t restore a saved version.";
      footer.replaceChildren(notice);
      offerBackup(footer);
    }
    if (rescue) showRescue();
    else
      button(footer, "Restore as copy", async () => {
        footer.inert = close.disabled = choices.inert = true;
        dialog.oncancel = (e) => e.preventDefault();
        status.textContent = "Creating an editable copy…";
        try {
          const id = await selected.restore();
          if (dialog.open) location.assign(copyURL(id));
        } catch (error) {
          footer.inert = close.disabled = choices.inert = false;
          dialog.oncancel = null;
          if (
            !storage.readonly &&
            (error.message === changed || error.message === unsaved)
          )
            showRescue();
          status.textContent = error.message;
        }
      }).className = "primary";
    // Match src/data/spoiler.ts. Never put concealed text into the preview DOM
    // or clipboard. A previous revision may predate the spoiler fences.
    function previewText(row) {
      const spoiler = /\|\|([^|\n]+)\|\|/gu;
      const visible = row.text.replace(spoiler, "[spoiler]");
      for (const version of valid) {
        const peer = version.rows.get(row.id);
        if (!peer || peer.text === row.text) continue;
        for (const [, secret] of peer.text.matchAll(spoiler)) {
          if (visible.includes(secret)) return "[spoiler]";
        }
      }
      return visible;
    }
    function bullet(group, version, id, kinds) {
      const row = version.rows.get(id),
        panel = add(group, "div");
      panel.className = "versionPanel";
      panel.dataset.side = version === valid[0] ? "newer" : "older";
      const line = add(panel, "div");
      line.className = "versionLabel";
      add(
        line,
        "strong",
        version === selected ? "This version" : "Compare: " + version.name,
      );
      if (!row) {
        add(panel, "small", "Not in this version");
        return;
      }
      const info = [];
      if (kinds.includes("Moved")) {
        const parent = version.rows.get(row.parent);
        info.push(
          `Row ${row.line} · ${parent ? "under " + (previewText(parent) || "Untitled") : "Top level"}`,
        );
      }
      if (kinds.includes("Fold")) info.push(row.folded ? "Folded" : "Expanded");
      if (kinds.includes("Completion"))
        info.push(row.done ? "Complete" : "Open");
      if (kinds.includes("Bookmark"))
        info.push(row.marked ? "Bookmarked" : "Not bookmarked");
      if (info.length)
        add(panel, "span", info.join(" · ")).className = "versionInfo";
      if (!row.text) {
        add(panel, "small", "Empty bullet");
        return;
      }
      const visible = previewText(row),
        masked = visible !== row.text;
      const text = add(panel, "p", visible);
      text.className = "bulletText";
      text.dir = "auto";
      const copy = button(
        line,
        masked ? "Copy visible text" : "Copy bullet",
        async () => {
          try {
            await navigator.clipboard.writeText(text.textContent);
            if (text.isConnected)
              status.textContent = `Copied from ${version.name}.`;
          } catch {
            if (!text.isConnected) return;
            const range = document.createRange();
            range.selectNodeContents(text);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            status.textContent =
              "Clipboard unavailable. Use Copy on the selected text.";
          }
        },
      );
      if (masked) {
        const toggle = button(panel, "Show spoilers", () => {
          const reveal = toggle.ariaExpanded !== "true";
          toggle.ariaExpanded = String(reveal);
          status.textContent = "";
          text.textContent = reveal ? row.text : visible;
          toggle.textContent = toggle.ariaLabel = reveal
            ? "Hide spoilers"
            : "Show spoilers";
          copy.textContent = copy.ariaLabel = reveal
            ? "Copy bullet"
            : "Copy visible text";
        });
        toggle.ariaExpanded = "false";
      }
    }
    function select(version) {
      copies.ariaPressed = "false";
      footer.hidden = false;
      selected = version;
      status.textContent = "";
      body.replaceChildren();
      body.scrollTop = 0;
      for (const item of versions)
        item.button.ariaPressed = String(item === selected);
      const date = version.record.savedAt
        ? new Date(version.record.savedAt).toLocaleString()
        : "";
      add(body, "h3", "This version: " + version.name);
      const count = `${version.rows.size.toLocaleString()} ${version.rows.size === 1 ? "bullet" : "bullets"}`;
      add(body, "small", [date, count].filter(Boolean).join(" · "));
      if (rescue) {
        add(
          body,
          "p",
          "These are saved versions, not the edits in this tab.",
        ).className = "recoveryAlert";
      } else
        notice.textContent =
          `Copy the entire outline from “${version.name}” (${count}). ` +
          (version !== versions[0] ? "Newer edits aren’t included. " : "") +
          (storage.textOnly
            ? "Only file references are copied, not the files. "
            : "") +
          "Your original stays unchanged. Opening a copy clears Undo history.";
      // Compare in time order for move detection, but always show the selected
      // version first, even when the latest readable version is Previous.
      const older = version === valid[0] ? valid[1] : version,
        other = version === valid[0] ? older : valid[0];
      const changes = older && differences(older.rows, valid[0].rows);
      if (other) {
        if (!changes.size) {
          add(body, "p", "No differences between these saved outlines.");
          return;
        }
        const counts = new Map();
        for (const kinds of changes.values())
          for (const kind of kinds) {
            const label =
              kind === "Added"
                ? "Only in " + valid[0].name
                : kind === "Deleted"
                  ? "Only in " + older.name
                  : kind;
            counts.set(label, (counts.get(label) || 0) + 1);
          }
        add(
          body,
          "p",
          [...counts].map(([label, n]) => `${label}: ${n}`).join(" · "),
        ).className = "totals";
      }
      // Don't create two panels and a clipboard handler for every bullet up front.
      const rows = changes || version.rows,
        ids = rows.keys();
      let shown = 0;
      const more = button(body, "Show more bullets", page);
      more.className = "moreBullets";
      function page() {
        const end = Math.min(shown + 8, rows.size);
        for (; shown < end; shown++) {
          const id = ids.next().value,
            kinds = changes?.get(id) || [];
          const group = add(body, "section");
          group.dataset.row = id;
          group.dataset.changes = kinds.join(" ");
          bullet(group, version, id, kinds);
          if (other) bullet(group, other, id, kinds);
        }
        if (shown < rows.size) body.append(more);
        else more.remove();
      }
      page();
    }
    for (const version of versions) {
      version.button = button(
        choices,
        version.name + (version.rows ? "" : " · Damaged"),
        () => select(version),
      );
      version.button.disabled = !version.rows;
    }
    const copies = button(choices, "Saved copies", async () => {
      selected = null;
      footer.hidden = !rescue;
      body.replaceChildren();
      body.scrollTop = 0;
      copies.ariaPressed = "true";
      for (const item of versions) item.button.ariaPressed = "false";
      status.textContent = "Checking saved copies…";
      copies.disabled = true;
      try {
        const items = await storage.copies();
        if (selected || !dialog.open) return;
        status.textContent = "";
        if (!items.length) {
          add(
            body,
            "p",
            "No saved copies yet. Open a backup or restore a version to create one.",
          );
          return;
        }
        add(
          body,
          "small",
          "Newest first · Switching outlines clears Undo history.",
        );
        for (const item of items) {
          const entry = button(body, "", async () => {
            choices.inert = body.inert = footer.inert = close.disabled = true;
            dialog.oncancel = (e) => e.preventDefault();
            try {
              await item.open();
            } catch (error) {
              choices.inert =
                body.inert =
                footer.inert =
                close.disabled =
                  false;
              dialog.oncancel = null;
              status.textContent = error.message;
              entry.focus();
            }
          });
          entry.className = "savedCopy";
          entry.removeAttribute("aria-label");
          const label = add(entry, "bdi");
          add(label, "bdi", item.name).className = "words";
          const date = item.date
            ? new Date(item.date).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "medium",
              })
            : "Date unavailable";
          add(label, "small", date);
          add(entry, "em", item.current ? "Current" : "Open");
          if (item.current) {
            entry.ariaCurrent = "true";
            entry.disabled = true;
          }
        }
      } catch (error) {
        if (!selected) status.textContent = error.message;
      } finally {
        copies.disabled = false;
      }
    });
    if (valid.length) select(valid[0]);
    else copies.click();
  } catch (error) {
    status.textContent = error.message;
    if (storage.readonly)
      button(choices, "Back up this tab…", () =>
        outline({ add, button, storage }),
      ).ariaHasPopup = "dialog";
    else if (storage.stale || state.dataset.state === "error")
      offerBackup(choices);
  }
}
