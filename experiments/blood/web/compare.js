import {
  mount,
  pasteReplacement,
  unfurlLinks,
  encodeUrlForMarkdown,
} from "./reference.js";

const sample = "Take a **quiet** walk before sunset.";
const status = document.querySelector("#status");
const el = document.querySelector("#candidate");
const ref = document.querySelector("#reference");
const baseline = mount(ref);
const outputs = document.querySelectorAll("output");
const toggle = document.querySelector("footer input[type=checkbox]");
const actions = document.querySelector("#link-actions");
const visit = actions.querySelector("a");
const copy = actions.querySelector("#copy-link");
let linkSource,
  links = [],
  activeLink;
const tools = document.querySelector("#tools");
const suggestions = document.querySelector("#suggestions");
const dialog = document.querySelector("dialog");
const fences = new Map(
  Object.entries({
    b: "**",
    i: "*",
    u: "~",
    "shift+x": "~~",
    "shift+h": "==",
    e: "`",
    "shift+s": "||",
  }),
);
let last,
  activeTag = 0,
  tagQuery;
const metrics = document.createElement("canvas").getContext("2d");
await document.fonts.load("17px Geist");
metrics.font = "17px Geist";
const widths = new Map();
let composing = false;
let arrowPause;
let memorySize = 0;
let ptr = 0;
const {
  instance: { exports: core },
} = await WebAssembly.instantiateStreaming(fetch("node.wasm")).catch(
  (error) => {
    status.textContent = "Blood failed to load. Reload to retry.";
    throw error;
  },
);
core.__wasm_call_ctors?.();

function layout(text, anchor, focus) {
  const n = text.length;
  if (!n) return [];
  if (4 * n > memorySize) {
    if (ptr) core.blood_free(ptr, memorySize);
    memorySize = Math.max(1024, 8 * n);
    ptr = core.blood_alloc(memorySize, 16) >>> 0;
    if (!ptr) throw new Error("Could not allocate node");
  }
  const input = new Uint16Array(core.memory.buffer, ptr, n);
  for (let i = 0; i < n; i++) input[i] = text.charCodeAt(i);
  core.node_layout(ptr, n, anchor, focus, ptr + 2 * n, n);
  return new Uint16Array(core.memory.buffer, ptr + 2 * n, n);
}

function offset(node, index) {
  if (!el.contains(node)) return -1;
  const range = document.createRange();
  range.setStart(el, 0);
  range.setEnd(node, index);
  return range.toString().length;
}
function snapshot() {
  const s = getSelection();
  return {
    text: el.textContent,
    anchor: offset(s.anchorNode, s.anchorOffset),
    focus: offset(s.focusNode, s.focusOffset),
  };
}
function point(index) {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    if (
      index === walk.currentNode.length &&
      walk.currentNode.parentNode.localName === "button"
    ) {
      const next = walk.nextNode();
      return next ? [next, 0] : [el, el.childNodes.length];
    }
    if (index <= walk.currentNode.length) return [walk.currentNode, index];
    index -= walk.currentNode.length;
  }
  return [el, el.childNodes.length];
}
function showSource() {
  if (!toggle.checked) return;
  outputs[0].textContent = baseline.source();
  outputs[1].textContent = el.textContent;
}
function webAddress(value) {
  if (
    !/^https?:\/\//i.test(value) ||
    /[\s\\]/.test(value) ||
    !URL.canParse(value)
  )
    return null;
  const url = new URL(value);
  return url.username || url.password ? null : url;
}
function linkAt(a, b = a) {
  return links.find((link) => link.start <= a && b <= link.end);
}
function showLink(link) {
  if (activeLink === link) return;
  activeLink = link;
  actions.hidden = !link;
  if (!link) return;
  const url = webAddress(link.url);
  const host = actions.querySelector("span");
  host.textContent = url?.host ?? "Invalid address";
  host.title = link.url;
  visit.hidden = copy.hidden = !url;
  visit.removeAttribute("href");
  if (url) visit.href = url.href;
  copy.textContent = "Copy";
  actions.querySelector("#unlink").hidden = link.plain;
}
// Keep the browser's live text nodes, selection and composition whenever
// a run still matches. Changing only its class animates the two fences.
function paint({ text, anchor, focus }) {
  if (composing) return;
  // A range selects the rendered words. Only a caret reveals their syntax.
  const selecting = anchor !== focus;
  el.classList.toggle("selecting", selecting);
  const styles = selecting ? layout(text, -1, -1) : layout(text, anchor, focus);
  if (linkSource !== text) {
    linkSource = text;
    links = [];
    for (let i = 0; i < text.length; i++) {
      if (styles[i] !== 512) continue;
      let start = i - 2;
      while (start > 0 && !(text[start] === "[" && styles[start] & (128 | 256)))
        start--;
      let end = i + 1;
      while (styles[end] === 512) end++;
      links.push({
        start,
        end,
        label: text.slice(start + 1, i - 1),
        url: text.slice(i + 1, end - 1),
        labelEnd: i - 1,
        plain: false,
      });
      i = end - 1;
    }
    if (text.includes("://"))
      for (const { start, end, token } of unfurlLinks(text)) {
        if (
          token.startsWith("[") ||
          linkAt(start) ||
          styles[start] & (32 | 16384)
        )
          continue;
        links.push({ start, end, label: "", url: token, plain: true });
      }
  }
  for (const link of links) {
    if (link.plain) styles.fill(64, link.start, link.end);
    else {
      // Only the URL is atomic. Both parentheses remain source characters.
      styles[link.labelEnd + 1] = styles[link.end - 1] = styles[link.labelEnd];
    }
  }
  if (focus >= 0) showLink(selecting ? null : linkAt(focus));
  else if (!actions.contains(document.activeElement)) showLink(null);
  if (anchor >= 0 && focus >= 0) last = { text, anchor, focus };
  const tags = new Set();
  el.classList.toggle("quoted", text.startsWith("> "));
  let run = 0,
    changed = false;
  for (let start = 0; start < text.length;) {
    const style = styles[start];
    let end = start + 1;
    const fence = style === 128 || style === 256;
    if (fence)
      end = start + String.fromCodePoint(text.codePointAt(start)).length;
    while (
      end < text.length &&
      styles[end] === style &&
      (!fence || text[end] === text[start])
    )
      end++;
    const name = style === 512 ? "button" : style & 1 ? "strong" : "span";
    let child = el.childNodes[run];
    if (child?.localName !== name) {
      const next = document.createElement(name);
      if (child) child.replaceWith(next);
      else el.append(next);
      child = next;
      changed = true;
    }
    const value = text.slice(start, end);
    if (child.textContent !== value) {
      child.textContent = value;
      changed = true;
    }
    // Don't pull the caret backwards by folding a run mid-keystroke burst.
    const hold =
      !selecting && arrowPause && style === 128 && child.className === "marker";
    let classes;
    if (fence) {
      const glyph = String.fromCodePoint(value.codePointAt(0));
      if (!widths.has(glyph))
        widths.set(glyph, `-${metrics.measureText(glyph).width}px`);
      child.style.setProperty("--fold-width", widths.get(glyph));
      classes = hold || style === 256 ? "marker" : "fold";
    } else if (style === 512) {
      classes =
        child.previousSibling?.className === "marker"
          ? "link-url-chip"
          : "destination";
      child.type = "button";
      child.setAttribute("aria-label", "Edit link");
      child.contentEditable = "false";
      child.onmousedown = (event) => event.preventDefault();
      const caret = start;
      child.onclick = () =>
        editLink({ text, anchor: caret, focus: caret }, caret, caret);
    } else {
      classes = [
        style & 2 && "italic",
        style & 4 && "underline",
        style & 8 && "strike",
        style & 16 && `highlight color${(style >> 10) & 7}`,
        style & 32 && "inline-code",
        style & 64 && "link",
        style & 8192 && "tag",
        style & 16384 && "concealed",
        style & 32768 && "quote",
      ]
        .filter(Boolean)
        .join(" ");
      if (style & 8192 && !(style & 16384)) tags.add(value);
    }
    if (child.className !== classes) {
      child.className = classes;
    }
    start = end;
    run++;
  }
  while (el.childNodes.length > run) {
    el.lastChild.remove();
    changed = true;
  }
  if (changed && anchor >= 0 && focus >= 0)
    getSelection().setBaseAndExtent(...point(anchor), ...point(focus));
  const query =
    focus >= 0 &&
    anchor === focus &&
    !(styles[focus - 1] & (32 | 64 | 512)) &&
    !/[\p{L}\p{N}_-]/u.test(text.slice(focus, focus + 1)) &&
    text.slice(0, focus).match(/(?:^|\s)(#[\p{L}\p{N}_-]*)$/u)?.[1];
  if (query !== tagQuery) {
    tagQuery = query;
    activeTag = 0;
    suggestions.replaceChildren();
    if (query)
      for (const tag of tags) {
        if (tag === query || !tag.toLowerCase().startsWith(query.toLowerCase()))
          continue;
        const option = document.createElement("button");
        option.textContent = tag;
        option.setAttribute("role", "option");
        option.setAttribute(
          "aria-selected",
          String(!suggestions.childElementCount),
        );
        option.onclick = () =>
          replace(last, last.focus - query.length, last.focus, tag + " ");
        suggestions.append(option);
        if (suggestions.childElementCount === 5) break;
      }
  }
  showSource();
}
// Neither side uses the outline's history. Give each isolated node the
// same undo boundary, including its pre-edit selection direction.
function localHistory(editor, capture, restore) {
  const undo = [],
    redo = [];
  let marked = false;
  function remember(state = capture()) {
    undo.push(state);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
  }
  function replay(event, forward) {
    event.preventDefault();
    const target = (forward ? redo : undo).pop();
    if (!target) return;
    (forward ? undo : redo).push(capture());
    restore(target);
    showSource();
  }
  editor.addEventListener("compositionstart", () => {
    remember();
    marked = true;
  });
  editor.addEventListener("compositionend", () => {
    marked = false;
  });
  editor.addEventListener("beforeinput", (event) => {
    if (marked || event.isComposing || event.defaultPrevented) return;
    if (event.inputType.startsWith("history"))
      replay(event, event.inputType === "historyRedo");
    else remember();
  });
  editor.addEventListener(
    "keydown",
    (event) => {
      if (marked || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z") replay(event, event.shiftKey);
      else if (
        editor === ref &&
        fences.has((event.shiftKey ? "shift+" : "") + key) &&
        !getSelection().isCollapsed
      ) {
        remember();
        queueMicrotask(showSource);
      }
    },
    true,
  );
  if (editor === ref) editor.addEventListener("paste", () => remember(), true);
  return {
    remember,
    replay,
    clear() {
      undo.length = redo.length = 0;
    },
  };
}
el.contentEditable = "plaintext-only";
el.addEventListener("compositionstart", () => {
  composing = true;
});
el.addEventListener("compositionend", () => {
  composing = false;
  paint(snapshot());
});
el.addEventListener("beforeinput", (event) => {
  if (composing || event.isComposing) return;
  if (["insertParagraph", "insertLineBreak"].includes(event.inputType)) {
    event.preventDefault();
  }
});
el.addEventListener("input", () => paint(snapshot()));
el.addEventListener("paste", (event) => {
  event.preventDefault();
  const text = event.clipboardData
    .getData("text/plain")
    .replace(/\r\n?|\n/g, " ");
  if (composing) return;
  const state = snapshot();
  const a = Math.min(state.anchor, state.focus),
    b = Math.max(state.anchor, state.focus);
  const link = linkAt(a, b);
  if (link && !link.plain && a > link.labelEnd && b < link.end) {
    if (text) replace(state, a, b, text);
    return;
  }
  const value =
    pasteReplacement({
      plain: text,
      html: event.clipboardData.getData("text/html"),
      selectedText: state.text.slice(a, b),
      hasSelection: a !== b,
      source: state.text,
      caret: a,
    }) ?? text;
  if (value) replace(state, a, b, value.replace(/\r\n?|\n/g, " "));
});
el.addEventListener("keydown", (event) => {
  if (composing || event.isComposing) return;
  const count = suggestions.childElementCount;
  if (
    count &&
    ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)
  ) {
    event.preventDefault();
    if (event.key === "Escape") suggestions.replaceChildren();
    else if (event.key === "Enter") suggestions.children[activeTag].click();
    else {
      activeTag =
        (activeTag + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      Array.from(suggestions.children).forEach((item, i) =>
        item.setAttribute("aria-selected", String(i === activeTag)),
      );
    }
    return;
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    clearTimeout(arrowPause);
    arrowPause = setTimeout(() => {
      arrowPause = undefined;
      if (document.activeElement === el) paint(snapshot());
    }, 150);
    if (!event.altKey && !event.metaKey && !event.ctrlKey) {
      const { anchor, focus } = snapshot();
      const link = linkAt(focus);
      if (link && !link.plain && (anchor === focus || event.shiftKey)) {
        const left = link.labelEnd + 2,
          right = link.end - 1;
        const next =
          event.key === "ArrowLeft" && focus === right
            ? left
            : event.key === "ArrowRight" && focus === left
              ? right
              : null;
        if (next !== null) {
          event.preventDefault();
          getSelection().setBaseAndExtent(
            ...point(event.shiftKey ? anchor : next),
            ...point(next),
          );
        }
      }
    }
    return;
  }
  if (!(event.ctrlKey || event.metaKey)) return;
  const key = (event.shiftKey ? "shift+" : "") + event.key.toLowerCase();
  if (!fences.has(key) && key !== "k") return;
  event.preventDefault();
  format(key, snapshot());
});
function replace(
  state,
  a,
  b,
  value,
  anchor = a + value.length,
  focus = anchor,
) {
  candidateHistory.remember(state);
  restore({
    text: state.text.slice(0, a) + value + state.text.slice(b),
    anchor,
    focus,
  });
}
function format(key, state) {
  const { text, anchor, focus } = state;
  const a = Math.min(anchor, focus),
    b = Math.max(anchor, focus);
  if (a < 0) return;
  if (key === "k") return editLink(state, a, b);
  if (key === "quote") {
    const remove = text.startsWith("> ");
    const shift = (i) => Math.max(0, i + (remove ? -2 : 2));
    return replace(
      state,
      0,
      remove ? 2 : 0,
      remove ? "" : "> ",
      shift(anchor),
      shift(focus),
    );
  }
  if (key === "tag") {
    if (text[a] === "#") return replace(state, a, a + 1, "");
    if (text[a - 1] === "#") return replace(state, a - 1, a, "");
    return replace(
      state,
      a,
      b,
      (a && !/\s/.test(text[a - 1]) ? " " : "") + "#" + text.slice(a, b),
    );
  }
  const fence = fences.get(key);
  const n = fence.length;
  const wrapped =
    a >= n &&
    text.slice(a - n, a) === fence &&
    text.slice(b, b + n) === fence &&
    !(
      n === 1 &&
      text[a - 2] === fence &&
      text[b + 1] === fence &&
      text[a - 3] !== fence
    );
  const delta = wrapped ? -n : n;
  const body = text.slice(a, b);
  replace(
    state,
    wrapped ? a - n : a,
    wrapped ? b + n : b,
    wrapped ? body : fence + body + fence,
    anchor + delta,
    focus + delta,
  );
}
function editLink(state, a, b) {
  const { text } = state;
  const form = dialog.querySelector("form");
  const { label, address, plain } = form.elements;
  const link = linkAt(a, b);
  label.value = link?.label ?? text.slice(a, b);
  address.value = link?.url ?? "";
  plain.checked = !!link?.plain;
  plain.onchange = () => {
    label.disabled = plain.checked;
  };
  plain.onchange();
  const open = dialog.querySelector("a");
  const remove = dialog.querySelector("#remove");
  remove.hidden = !link || link.plain;
  if (link) {
    a = link.start;
    b = link.end;
  }
  address.oninput = () => {
    const url = webAddress(address.value);
    address.setCustomValidity(
      url ? "" : "Enter an HTTP or HTTPS address without login details.",
    );
    open.hidden = !url;
    open.removeAttribute("href");
    if (url) open.href = url.href;
  };
  address.oninput();
  function cancel(event) {
    event.preventDefault();
    dialog.close();
    restore(state);
  }
  dialog.oncancel = cancel;
  function apply(value) {
    dialog.close();
    replace(state, a, b, value);
  }
  remove.onclick = () => apply(link.label);
  dialog.querySelector("#cancel").onclick = cancel;
  form.onsubmit = (event) => {
    event.preventDefault();
    const url = address.value;
    if (!webAddress(url)) return;
    apply(
      plain.checked
        ? url
        : `[${label.value.trim() || url}](${encodeUrlForMarkdown(url)})`,
    );
  };
  label.oninput = () =>
    label.setCustomValidity(
      /[[\]\\]/.test(label.value.replace(/\[[^[\]]*\]/g, ""))
        ? "Choose text without brackets or backslashes."
        : "",
    );
  label.oninput();
  dialog.showModal();
  (label.value || plain.checked ? address : label).focus();
}
actions.querySelector("#edit-link").onclick = () => format("k", last);
actions.querySelector("#unlink").onclick = () =>
  replace(last, activeLink.start, activeLink.end, activeLink.label);
copy.onclick = async () => {
  const link = activeLink;
  try {
    await navigator.clipboard.writeText(link.url);
    if (link === activeLink) copy.textContent = "Copied";
  } catch {
    if (link === activeLink) {
      format("k", last);
      dialog.querySelector("[name=address]").select();
    }
  }
};
el.addEventListener("click", (event) => {
  if (!event.target.closest(".link") || !getSelection().isCollapsed) return;
  paint(snapshot());
  if ((event.metaKey || event.ctrlKey) && activeLink && !visit.hidden)
    visit.click();
});
actions.addEventListener("focusout", (event) => {
  if (!actions.contains(event.relatedTarget) && event.relatedTarget !== el)
    showLink(null);
});
for (const container of [tools, suggestions, actions])
  container.onmousedown = (event) => event.preventDefault();
tools.onclick = (event) => {
  const key = event.target.closest("button")?.dataset.action;
  if (!key || composing) return;
  restore(last);
  if (key === "undo" || key === "redo")
    candidateHistory.replay(event, key === "redo");
  else format(key, last);
};
document.addEventListener("selectionchange", () => {
  if (document.activeElement === el) paint(snapshot());
});
el.addEventListener("blur", (event) => {
  clearTimeout(arrowPause);
  arrowPause = undefined;
  if (actions.contains(event.relatedTarget) || el.contains(event.relatedTarget))
    return;
  paint({ text: el.textContent, anchor: -1, focus: -1 });
});
ref.addEventListener("input", showSource);
const referenceHistory = localHistory(ref, baseline.snapshot, baseline.restore);
const candidateHistory = localHistory(el, snapshot, restore);
function restore(target) {
  el.focus({ preventScroll: true });
  paint(target);
  if (target.anchor >= 0 && target.focus >= 0)
    getSelection().setBaseAndExtent(
      ...point(target.anchor),
      ...point(target.focus),
    );
}
toggle.onchange = showSource;
for (const row of document.querySelectorAll(".row"))
  row.onclick = (event) => {
    if (event.target === row) row.firstElementChild.focus();
  };
function reset(text = sample) {
  referenceHistory.clear();
  candidateHistory.clear();
  baseline.restore({ text, selection: null });
  last = { text, anchor: text.length, focus: text.length };
  paint({ text, anchor: -1, focus: -1 });
}
document.querySelector("#reset").onclick = () => reset();
document.querySelector("#spoiler").onclick = () =>
  reset("Meet at ||the garden|| before sunset.");
document.querySelector("#examples").onclick = () =>
  reset(
    "Take a **quiet *morning* walk** by the ~river~. Bring ==water==, ~~email~~ `notes` and [a map](https://example.com). #outside #morning",
  );
reset();
status.textContent = "Local edits only. Reload to start over.";
