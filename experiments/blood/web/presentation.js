import { presentation } from "./modes.js";
import { trustedActivation } from "./navigation.js";
import { disabledPlugins } from "./preferences.js";

const decode = new TextDecoder("utf-16le", { ignoreBOM: true });
// A 16K row can expand well past 64K. Even the shortest note reference
// (9 units) can display forty 9-unit spoiler labels and an ellipsis.
const capacity = 1 << 20;

function caption(w, book, id, ptr, rich, add) {
  const styles = ptr + capacity * 2;
  const length = w.blood_ios_slide_runs(
    book,
    id,
    ptr,
    capacity,
    styles,
    capacity,
    disabledPlugins(),
  );
  if (!(length > 0 && length <= capacity)) throw Error();
  // Read both outputs after the call and detach before further WASM calls.
  const text = decode.decode(new Uint16Array(w.memory.buffer, ptr, length));
  const flags = new Uint16Array(w.memory.buffer, styles, length).slice();
  const body = document.createElement("span");
  body.className = "reading";
  let start = 0;
  function prose(end) {
    if (start === end) return;
    // Keep adjacent emphasis in one pass so nested highlights share edges.
    const runs = rich(text.slice(start, end), flags.subarray(start, end));
    if (runs.lastChild?.nodeName === "BR") runs.lastChild.remove();
    for (const el of runs.querySelectorAll(".mark,.tag")) {
      el.removeAttribute("title");
      delete el.dataset.start;
      delete el.dataset.offset;
    }
    body.append(runs);
  }
  for (let i = 0, end; i < length; i = end) {
    const flag = flags[i];
    end = i + 1;
    while (end < length && flags[end] === flag) end++;
    // Exclusive runs already contain their final labels. Never send them to
    // the editor's token resolver or interpret the adjacent bit as strike.
    const missing = flag === 4354; // Slide-only NODE | MARK has no interaction.
    const policy = w.blood_ios_interaction(flag);
    if (!policy && !missing) continue;
    prose(i);
    const label = text.slice(i, end),
      kind = flag & 7;
    if (kind === 2)
      add(body, "span", label).className = missing ? "missing" : "mention";
    else if (kind === 3) add(body, "time", label);
    else if (policy === 2) add(body, "span", label).className = "attachment";
    else if (policy === 4) add(body, "span", label).className = "bare";
    else body.append(label);
    start = end;
  }
  prose(length);
  return body;
}

// Page actions always use the zoom root. A row action may also present a
// physical occurrence at Home, but never Home itself or an uncreated date.
export function pagePresentation(
  w,
  book,
  more,
  { add, button, storage, localOutline, busy },
  {
    page,
    rows,
    byId,
    shortTitle,
    rich,
    projection,
    ready,
    notify,
    slideCreator,
  },
) {
  if (
    !w.blood_ios_deck ||
    !w.blood_ios_slide ||
    !w.blood_ios_slide_runs ||
    !localOutline(true)
  )
    return;
  const scribble = () =>
    document.documentElement.classList.contains("scribble");
  const enabled = () =>
    localOutline() && !storage.stale && !busy() && !scribble();
  const available = () => page() > 0 && enabled();
  const group = add(more, "section");
  group.className = "presentActions";
  let opening;
  function prepare() {
    group.replaceChildren();
    opening = { dialog: more, id: page(), revision: storage.edits };
    if (available() && !more.hasAttribute("data-bullet"))
      offer("page", byId.get(opening.id));
  }
  function bullet(target, selected, parent) {
    if (enabled() && selected()) offer("bullet", target, selected, parent);
  }
  function offer(scope, target, selected, parent = group) {
    // Share one pending check, but never let a later opening inherit this target.
    const intent = opening;
    const item = button(parent, "Present this " + scope, (event) =>
      present(
        event,
        intent,
        () => intent === opening && parent.contains(item) && parent.isConnected,
        selected && { target, selected },
      ),
    );
    item.dataset.present = scope;
    item.ariaHasPopup = "dialog";
    const label = add(item, "span");
    label.append(item.firstChild);
    add(label, "bdi", shortTitle(target)).id = "present-target-" + scope;
    add(label, "small", "Includes folded branches").id =
      "present-scope-" + scope;
    item.setAttribute(
      "aria-describedby",
      `present-target-${scope} present-scope-${scope}`,
    );
    // Hugeicons Free Play, as in the app toolbar.
    item.insertAdjacentHTML(
      "afterbegin",
      '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18.8906 12.846C18.5371 14.189 16.8667 15.138 13.5257 17.0361C10.296 18.8709 8.6812 19.7884 7.37983 19.4196C6.8418 19.2671 6.35159 18.9776 5.95624 18.5787C5 17.6139 5 15.7426 5 12C5 8.2574 5 6.3861 5.95624 5.42132C6.35159 5.02245 6.8418 4.73288 7.37983 4.58042C8.6812 4.21165 10.296 5.12907 13.5257 6.96393C16.8667 8.86197 18.5371 9.811 18.8906 11.154C19.0365 11.7084 19.0365 12.2916 18.8906 12.846Z"/></svg>',
    );
  }
  async function present(event, intent, current, bullet) {
    if (!trustedActivation(event) || !intent || intent.pending || !current())
      return;
    const { dialog, id, revision } = intent;
    if (!dialog.open || (!bullet && dialog.hasAttribute("data-bullet"))) return;
    const cancel = () => (intent.pending = null);
    intent.pending = cancel;
    dialog.addEventListener("beforetoggle", cancel, { once: true });
    let problem;
    try {
      await storage.checkRevision(
        revision,
        "The saved outline changed. Reload before presenting.",
      );
    } catch (error) {
      problem = error.message;
    }
    dialog.removeEventListener("beforetoggle", cancel);
    if (intent.pending !== cancel) return;
    intent.pending = null;
    if (!dialog.open || !current()) return;
    const root = bullet ? bullet.target : byId.get(id);
    const valid = () =>
      enabled() &&
      id === page() &&
      byId.get(root.id) === root &&
      revision === storage.edits;
    if (!problem && bullet && !bullet.selected())
      problem = "The selection changed. Open the menu again.";
    if (problem || !root || !valid() || !ready()) {
      dialog.close();
      return notify(
        problem || "Check the page and turn off Scribble before presenting.",
      );
    }
    // Capture the visible occurrences, including folded children. A modal
    // pins this tab's revision; never refresh a slide from a different book.
    let source;
    try {
      source = pageSource(w, book, root, rows, byId, projection());
    } catch {
      dialog.close();
      return notify("Couldn’t prepare this presentation. Try a smaller page.");
    }
    dialog.close();
    const cache = new Map();
    function content(key) {
      const row = source.rows[key - 1];
      if (cache.has(row)) return cache.get(row);
      const body = caption(w, book, row.id, source.scratch, rich, add);
      const places = w.blood_ios_occurrences(book, row.id);
      const point = {
        body,
        done: row.done,
        places,
        ordinal: row.ordinal,
        task: !!(w.blood_ios_row_policy(book, row.id) & 8),
      };
      cache.set(row, point);
      return point;
    }
    const display = {
      origins: false,
      mirrors: true,
      parent: true,
      progress: true,
    };
    presentation(w, source.deck, 1, source.rows.length, {
      add,
      button,
      display,
      valid,
      release: source.release,
      title: (key) => content(key).body.textContent,
      paint(item, key) {
        const point = content(key);
        const { body, done, places, ordinal, task } = point;
        if (done) item.className = "finished";
        if (item.tagName !== "H2" && w.blood_ios_slide_faded(source.deck, key))
          item.style.color = "var(--detail)";
        if (ordinal) item.dataset.ordinal = ordinal + ".";
        if (task)
          add(item, "span", done ? "☑ " : "☐ ").ariaLabel = done
            ? "Complete task"
            : "Incomplete task";
        if (display.origins) {
          if (!("creator" in point))
            point.creator = slideCreator(source.rows[key - 1].id);
          if (point.creator) item.append(point.creator.cloneNode(true));
        }
        item.append(body.cloneNode(true));
        // A count only, never a link to other locations. Keep the number
        // out of the slide text, selection and live announcement.
        if (display.mirrors && places > 1) {
          const badge = add(item, "span");
          badge.className = "places";
          badge.dataset.count = places;
          badge.role = "img";
          badge.ariaLabel = badge.title = `Appears in ${places} places`;
        }
      },
    });
  }
  return { group, prepare, available, present, bullet };
}

// The deck owns the reveal order; the open book still owns every row.
function pageSource(w, book, root, rows, byId, { showing, filter }) {
  // null means no query; undefined is a failed Blood projection.
  if (filter !== null && filter?.length !== rows.length) throw Error();
  const limit = 10000,
    count = filter?.length ?? 0;
  const bytes = (limit + count) * 4,
    ptr = w.blood_alloc(bytes, 16);
  if (!ptr) throw Error();
  let deck;
  try {
    const mask = count ? ptr + limit * 4 : 0;
    if (count) new Uint32Array(w.memory.buffer, mask, count).set(filter);
    deck = w.blood_ios_deck(
      book,
      root.id,
      Number(showing),
      mask,
      count,
      ptr,
      limit,
    );
    if (!deck) throw Error();
    const points = [];
    for (const key of new Uint32Array(w.memory.buffer, ptr, limit)) {
      if (!key) break;
      const row = byId.get(key);
      if (!row) throw Error();
      points.push(row);
    }
    if (points[0] !== root) throw Error();
    const scratch = w.blood_alloc(capacity * 4, 16);
    if (!scratch) throw Error();
    return {
      deck,
      rows: points,
      scratch,
      release() {
        w.blood_free(scratch, capacity * 4);
        w.blood_ios_drop_book(deck);
      },
    };
  } catch (error) {
    if (deck) w.blood_ios_drop_book(deck);
    throw error;
  } finally {
    w.blood_free(ptr, bytes);
  }
}
