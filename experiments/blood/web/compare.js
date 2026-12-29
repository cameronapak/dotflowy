import {
  mount,
  pasteReplacement,
  unfurlLinks,
  encodeUrlForMarkdown,
  encodeLinkLabel,
  decodeLinkLabel,
  HIGHLIGHT_EMOJI,
  parseHighlight,
  buildHighlightRun,
} from "./reference.js";

const sample = "Take a **quiet** walk before sunset.";
const status = document.querySelector("#status");
const el = document.querySelector("#candidate");
const ref = document.querySelector("#reference");
const floating = document.querySelector("#selection-tools");
const palette = document.querySelector("#palette");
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
const markerKeys = new Map([...fences].map(([key, marker]) => [marker, key]));
markerKeys.set("_", "i");
markerKeys.set("__", "b");
markerKeys.set("[", "k");
let spans = [],
  tagStart = -1;
function activeSpan(key, text, a, b) {
  // Select-all includes the hidden outer markers. Treat it like dragging
  // over the same visible word, even for nested styles such as ***walk***.
  if (a === 0 && b > 2 && text.startsWith("> ")) a = 2;
  for (let i = spans.length - 1; i >= 0 && a < b; i--) {
    const s = spans[i];
    if (s.start === a && s.end === b) {
      a = s.body;
      b = s.close;
    }
  }
  return spans.find((s) => s.key === key && s.body <= a && b <= s.close);
}
const commands = new Map();
for (const button of tools.querySelectorAll("button")) {
  const key = button.dataset.action;
  if (key === "undo" || key === "redo") continue;
  commands.set(key, key === "k" ? "Link" : button.title);
  if (["b", "i", "u", "shift+x", "shift+h", "k"].includes(key)) {
    const clone = button.cloneNode(true);
    clone.removeAttribute("data-action");
    clone.dataset.format = key;
    floating.append(clone);
  }
}
let highlight;
for (const { color } of HIGHLIGHT_EMOJI) {
  const button = document.createElement("button");
  button.title = `Highlight ${color}`;
  button.setAttribute("aria-label", button.title);
  button.style.setProperty(
    "--swatch",
    {
      red: "#df5759",
      orange: "#eb8b39",
      yellow: "#e6c232",
      green: "#32a461",
      blue: "#337ad5",
      purple: "#9358d8",
    }[color],
  );
  button.onclick = () => {
    if (!highlight || highlight.color === color) return;
    const { start, end, interior } = highlight;
    const value = buildHighlightRun(color, interior);
    const delta = value.length - (end - start);
    const shift = (i) => (i < start + 2 ? i : Math.max(start + 2, i + delta));
    replace(last, start, end, value, shift(last.anchor), shift(last.focus));
  };
  palette.append(button);
}
function positionSelection() {
  const selection = getSelection();
  floating.hidden = true;
  if (
    !matchMedia("(pointer: fine)").matches ||
    selection.isCollapsed ||
    !el.contains(selection.anchorNode) ||
    !el.contains(selection.focusNode) ||
    document.activeElement !== el
  )
    return;
  const box = selection.getRangeAt(0).getBoundingClientRect();
  if (box.bottom < 0 || box.top > innerHeight) return;
  floating.hidden = false;
  floating.style.left = `${Math.max(6, Math.min(innerWidth - floating.offsetWidth - 6, box.left + (box.width - floating.offsetWidth) / 2))}px`;
  floating.style.top = `${box.top > floating.offsetHeight + 8 ? box.top - floating.offsetHeight - 6 : Math.min(box.bottom + 6, innerHeight - floating.offsetHeight - 6)}px`;
}
window.addEventListener("scroll", positionSelection, true);
window.addEventListener("resize", positionSelection);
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

function layout(text, anchor, focus, addresses) {
  const n = text.length;
  spans = [];
  if (!n) return [];
  if (12 * n > memorySize) {
    if (ptr) core.blood_free(ptr, memorySize);
    memorySize = Math.max(1024, 24 * n);
    ptr = core.blood_alloc(memorySize, 16) >>> 0;
    if (!ptr) throw new Error("Could not allocate node");
  }
  const input = new Uint16Array(core.memory.buffer, ptr, n);
  for (let i = 0; i < n; i++) input[i] = text.charCodeAt(i);
  // A delimiter inside a URL path cannot close the surrounding emphasis.
  // Substitute punctuation only in the parser input, never in the source.
  for (const { index, 0: token } of addresses) {
    let end = token.length;
    while (end && "*_~=.,;:!?)".includes(token[end - 1])) end--;
    for (let i = 0; i < end; i++) {
      if ("*_~".includes(token[i])) input[index + i] = "/".charCodeAt(0);
    }
  }
  const count = core.node_layout(
    ptr,
    n,
    anchor,
    focus,
    ptr + 2 * n,
    n,
    ptr + 4 * n,
    2 * n,
  );
  const ranges = new Uint32Array(core.memory.buffer, ptr + 4 * n, count * 4);
  for (let i = 0; i < ranges.length; i += 4) {
    const start = ranges[i],
      body = ranges[i + 1];
    const key = markerKeys.get(text.slice(start, Math.min(body, start + 2)));
    spans.push({ key, start, body, close: ranges[i + 2], end: ranges[i + 3] });
  }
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
function pencilAt(a, b) {
  // Allow replacing a whole link, but don't leave a fragment of its hidden URL.
  return links.find((link) => {
    if (link.plain || !link.url || (a <= link.start && b >= link.end))
      return false;
    const left = link.labelEnd + 2,
      right = link.end - 1;
    return a === b ? left <= a && a <= right : a < right && b > left;
  });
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
  const addresses = Array.from(text.matchAll(/https?:\/\/[^\s<>`|[\]]+/gi));
  const styles = layout(
    text,
    selecting ? -1 : anchor,
    selecting ? -1 : focus,
    addresses,
  );
  if (linkSource !== text) {
    linkSource = text;
    links = [];
    for (const { key, start, body, close, end } of spans) {
      if (key !== "k") continue;
      links.push({
        start,
        end,
        label: decodeLinkLabel(text.slice(body, close)),
        url: text.slice(close + 2, end - 1),
        labelEnd: close,
        plain: false,
      });
    }
    if (addresses.length) {
      // Hide closing fences before URL validation (e.g. :8443** is not a
      // port). Preserve UTF-16 offsets and literal punctuation inside paths.
      const prose = text.split("");
      for (const { index } of addresses) {
        if (linkAt(index) || styles[index] & (32 | 16384 | 512)) continue;
        const wrapper = spans.find((s) => s.body <= index && index < s.close);
        if (wrapper && wrapper.key !== "shift+s") prose[wrapper.close] = " ";
      }
      for (const { start, end, token } of unfurlLinks(prose.join(""))) {
        if (
          token.startsWith("[") ||
          linkAt(start) ||
          styles[start] & (32 | 16384)
        )
          continue;
        links.push({ start, end, label: "", url: token, plain: true });
      }
    }
  }
  for (const link of links) {
    if (link.plain) {
      // Keep the enclosing style, but render punctuation inside the URL literally.
      styles.fill(styles[link.start] | 64, link.start, link.end);
    } else {
      // Only the URL is atomic. Both parentheses remain source characters.
      styles[link.labelEnd + 1] = styles[link.end - 1] = styles[link.labelEnd];
    }
  }
  if (focus >= 0) showLink(selecting ? null : linkAt(focus));
  else if (!actions.contains(document.activeElement)) showLink(null);
  if (anchor >= 0 && focus >= 0) last = { text, anchor, focus };
  const a = Math.min(anchor, focus),
    b = Math.max(anchor, focus);
  el.classList.toggle("quoted", text.startsWith("> "));
  const marked = activeSpan("shift+h", text, a, b);
  highlight = marked && {
    ...marked,
    ...parseHighlight(text.slice(marked.start, marked.end)),
  };
  palette.hidden = !highlight;
  if (highlight)
    HIGHLIGHT_EMOJI.forEach(({ color }, i) =>
      palette.children[i].setAttribute(
        "aria-pressed",
        String(color === highlight.color),
      ),
    );
  tagStart = styles[a] & 8192 ? a : -1;
  while (tagStart > 0 && styles[tagStart - 1] & 8192) tagStart--;
  tools
    .querySelector('[data-action="tag"]')
    .setAttribute("aria-pressed", String(tagStart >= 0));
  for (const key of [...fences.keys(), "k"]) {
    const pressed = (key === "k" ? linkAt(a, b) : activeSpan(key, text, a, b))
      ? "true"
      : a !== b && spans.some((s) => s.key === key && s.body < b && a < s.close)
        ? "mixed"
        : "false";
    tools
      .querySelector(`[data-action="${key}"]`)
      .setAttribute("aria-pressed", String(pressed));
    floating
      .querySelector(`[data-format="${key}"]`)
      ?.setAttribute("aria-pressed", String(pressed));
  }
  tools
    .querySelector('[data-action="quote"]')
    .setAttribute("aria-pressed", String(text.startsWith("> ")));
  const tags = new Set();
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
        widths.set(glyph, `-${metrics.measureText(glyph).width / 17}em`);
      child.style.setProperty("--fold-width", widths.get(glyph));
      classes = hold || style === 256 ? "marker" : "fold";
    } else if (style === 512) {
      classes =
        a === start && b === end
          ? "link-url-chip selected"
          : child.previousSibling?.className === "marker"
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
      if (style & 16384 || classes === "fold")
        child.setAttribute("aria-hidden", "true");
      else child.removeAttribute("aria-hidden");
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
    text.slice(0, focus).match(/(?:^|\s)(#[\p{L}\p{N}_-]*|\/[a-z]*)$/iu)?.[1];
  if (query !== tagQuery) {
    tagQuery = query;
    activeTag = 0;
    suggestions.replaceChildren();
    el.removeAttribute("aria-activedescendant");
    if (query) {
      const slash = query.startsWith("/");
      const entries = slash ? commands : Array.from(tags, (tag) => [tag, tag]);
      for (const [key, name] of entries) {
        if (
          (!slash && name === query) ||
          !name
            .toLowerCase()
            .startsWith(query.slice(slash ? 1 : 0).toLowerCase())
        )
          continue;
        const option = document.createElement("button");
        option.id = `option-${suggestions.childElementCount}`;
        option.textContent = name;
        option.setAttribute("role", "option");
        option.setAttribute(
          "aria-selected",
          String(!suggestions.childElementCount),
        );
        option.onclick = () => {
          const start = last.focus - query.length;
          if (!slash) return replace(last, start, last.focus, name + " ");
          format(key, last, start, last.focus);
        };
        suggestions.append(option);
        if (!slash && suggestions.childElementCount === 5) break;
      }
      if (suggestions.firstChild)
        el.setAttribute("aria-activedescendant", suggestions.firstChild.id);
    }
  }
  positionSelection();
  showSource();
}
// Neither side uses the outline's history. Give each isolated node the
// same undo boundary, including its pre-edit selection direction.
function localHistory(editor, capture, restore) {
  const undo = [],
    redo = [];
  let marked, pending, typing;
  function update() {
    if (editor !== el) return;
    tools.querySelector('[data-action="undo"]').disabled = !undo.length;
    tools.querySelector('[data-action="redo"]').disabled = !redo.length;
  }
  function remember(state = capture()) {
    typing = undefined;
    undo.push(state);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
    update();
  }
  function replay(event, forward) {
    event.preventDefault();
    const target = (forward ? redo : undo).pop();
    if (!target) return;
    (forward ? undo : redo).push(capture());
    typing = undefined;
    update();
    restore(target);
    showSource();
  }
  editor.addEventListener("compositionstart", () => {
    marked = capture();
    if (editor === el) composing = true;
  });
  editor.addEventListener("compositionend", (event) => {
    const before = marked;
    marked = undefined;
    if (editor === el) composing = false;
    if (!before) return;
    const after = capture();
    if (editor === el) {
      // insertCompositionText isn't cancelable. Protect the pencil and
      // restore a canceled replacement without taking over a live IME.
      const a = Math.min(before.anchor, before.focus),
        b = Math.max(before.anchor, before.focus);
      if (
        pencilAt(a, b) ||
        (event.data === "" &&
          after.text === before.text.slice(0, a) + before.text.slice(b))
      ) {
        restore(before);
        return;
      }
      paint(after);
    }
    if (after.text !== before.text) remember(before);
  });
  editor.addEventListener("beforeinput", (event) => {
    pending = undefined;
    if (marked || event.isComposing || event.defaultPrevented) return;
    if (event.inputType.startsWith("history"))
      replay(event, event.inputType === "historyRedo");
    else pending = capture();
  });
  editor.addEventListener("input", (event) => {
    const before = pending;
    pending = undefined;
    if (!before || marked || event.isComposing) return;
    const after = capture();
    if (before.text === after.text) return;
    const type = event.inputType;
    const start =
      before.selection?.start ?? Math.min(before.anchor, before.focus);
    const end = before.selection?.end ?? Math.max(before.anchor, before.focus);
    const continuous = [
      "insertText",
      "deleteContentBackward",
      "deleteContentForward",
    ].includes(type);
    if (
      !continuous ||
      start !== end ||
      typing?.type !== type ||
      typing.end !== start ||
      event.timeStamp - typing.time > 750
    )
      remember(before);
    // Use the actual post-edit caret: a single Backspace can remove a whole
    // grapheme, and the first character may have replaced a selection.
    if (continuous && (type === "insertText" || start === end))
      typing = {
        type,
        end: after.focus ?? after.selection?.end,
        time: event.timeStamp,
      };
  });
  editor.addEventListener("blur", () => {
    typing = undefined;
  });
  editor.addEventListener(
    "keydown",
    (event) => {
      if (marked || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z" || (key === "y" && event.ctrlKey))
        replay(event, key === "y" || event.shiftKey);
    },
    true,
  );
  return {
    remember,
    replay,
    clear() {
      typing = undefined;
      undo.length = redo.length = 0;
      update();
    },
  };
}
el.contentEditable = "plaintext-only";
// The pencil is one editing unit. Removing it keeps the label and drops
// the surrounding link syntax, just like the native editor's Unlink action.
function deletePencil(state, type) {
  const a = Math.min(state.anchor, state.focus);
  const b = Math.max(state.anchor, state.focus);
  const link = pencilAt(a, b);
  if (!link) return false;
  const left = link.labelEnd + 2,
    right = link.end - 1;
  if (
    a === b &&
    !(
      (type.endsWith("Backward") && a === right) ||
      (type.endsWith("Forward") && a === left)
    )
  )
    return false;
  if (a !== b && (a !== left || b !== right)) return true;
  replace(state, link.start, link.end, link.label);
  return true;
}
el.addEventListener("beforeinput", (event) => {
  if (composing || event.isComposing) return;
  // Typing next to the pencil would silently edit an invisible address.
  if (links.length && event.inputType.startsWith("insert")) {
    const { anchor, focus } = snapshot();
    if (pencilAt(Math.min(anchor, focus), Math.max(anchor, focus)))
      event.preventDefault();
  }
  if (
    event.inputType.startsWith("delete") &&
    deletePencil(snapshot(), event.inputType)
  )
    event.preventDefault();
  if (["insertParagraph", "insertLineBreak"].includes(event.inputType)) {
    event.preventDefault();
  }
});
el.addEventListener("input", () => paint(snapshot()));
for (const type of ["copy", "cut"])
  el.addEventListener(type, (event) => {
    if (!event.clipboardData || composing) return;
    const state = snapshot();
    const a = Math.min(state.anchor, state.focus),
      b = Math.max(state.anchor, state.focus);
    if (a < 0 || a === b) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", state.text.slice(a, b));
    if (type === "cut" && !deletePencil(state, type)) replace(state, a, b, "");
  });
let literalPaste = false;
el.addEventListener("keyup", () => {
  literalPaste = false;
});
el.addEventListener("paste", (event) => {
  event.preventDefault();
  if (!event.clipboardData || composing) return;
  const text = event.clipboardData
    .getData("text/plain")
    .replace(/(?:\r\n?|\n)$/, "")
    .replace(/\r\n?|\n/g, " ");
  const state = snapshot();
  const a = Math.min(state.anchor, state.focus),
    b = Math.max(state.anchor, state.focus);
  const pencil = pencilAt(a, b);
  if (pencil) {
    if (a === pencil.labelEnd + 2 && b === pencil.end - 1 && webAddress(text))
      replace(
        state,
        pencil.labelEnd + 2,
        pencil.end - 1,
        encodeUrlForMarkdown(text),
      );
    return;
  }
  if (literalPaste) {
    literalPaste = false;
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
  literalPaste =
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    event.key.toLowerCase() === "v";
  const count = suggestions.childElementCount;
  if (
    count &&
    ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)
  ) {
    event.preventDefault();
    if (event.key === "Escape") {
      suggestions.replaceChildren();
      el.removeAttribute("aria-activedescendant");
    } else if (event.key === "Enter") suggestions.children[activeTag].click();
    else {
      activeTag =
        (activeTag + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      el.setAttribute(
        "aria-activedescendant",
        suggestions.children[activeTag].id,
      );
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
      // A rapid key repeat can arrive while the pencil is still hidden.
      // Cross each parenthesis separately even before selectionchange paints.
      const step = event.key === "ArrowLeft" ? -1 : 1;
      const link = linkAt(
        Math.min(focus, focus + step),
        Math.max(focus, focus + step),
      );
      if (link?.url && !link.plain && (anchor === focus || event.shiftKey)) {
        const left = link.labelEnd + 2,
          right = link.end - 1;
        if (focus >= left - 1 && focus + step >= left - 1) {
          let next = focus + step;
          if (left < next && next < right) next = step < 0 ? left : right;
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
function format(key, state, commandStart, commandEnd) {
  const command = commandStart !== undefined;
  const text = command
    ? state.text.slice(0, commandStart) + state.text.slice(commandEnd)
    : state.text;
  const anchor = commandStart ?? state.anchor,
    focus = commandStart ?? state.focus;
  let a = Math.min(anchor, focus),
    b = Math.max(anchor, focus);
  if (a < 0) return;
  if (key === "k") return editLink(state, a, commandEnd ?? b, command);
  if (key === "quote") {
    const remove = text.startsWith("> ");
    const shift = (i) => Math.max(0, i + (remove ? -2 : 2));
    return replace(
      state,
      0,
      state.text.length,
      remove ? text.slice(2) : "> " + text,
      shift(anchor),
      shift(focus),
    );
  }
  if (
    !command &&
    (pencilAt(a, b) ||
      spans.some(
        (s) => s.key === "e" && key !== "e" && a >= s.body && b <= s.close,
      ))
  )
    return;
  if (key === "tag") {
    if (command) return replace(state, a, commandEnd, "#");
    const start = tagStart >= 0 ? tagStart : text[a - 1] === "#" ? a - 1 : a;
    if (text[start] === "#")
      return replace(
        state,
        start,
        start + 1,
        "",
        Math.max(start, anchor - 1),
        Math.max(start, focus - 1),
      );
    const prefix = a && !/\s/.test(text[a - 1]) ? " #" : "#";
    return replace(
      state,
      a,
      a,
      prefix,
      anchor + prefix.length,
      focus + prefix.length,
    );
  }
  const fence = fences.get(key);
  if (command)
    return replace(state, a, commandEnd, fence + fence, a + fence.length);
  if (a === 0 && b > 2 && text.startsWith("> ")) a = 2;
  const current = activeSpan(key, text, a, b);
  if (current) {
    const { start, body, close, end } = current;
    const shift = (i) => start + Math.max(0, Math.min(i, close) - body);
    return replace(
      state,
      start,
      end,
      text.slice(body, close),
      shift(anchor),
      shift(focus),
    );
  }
  if (a === b) {
    if (
      spans.some(
        (s) => (s.start < a && a < s.body) || (s.close < a && a < s.end),
      )
    )
      return;
    if (text.slice(0, a).endsWith(fence) && text.startsWith(fence, a))
      return replace(state, a - fence.length, a + fence.length, "");
  }
  // Extend a partial crossing to the full token. Strip only matching
  // delimiters before wrapping a mixed selection, preserving other styles.
  const remove = [];
  for (const s of spans) {
    if ((a >= s.body && b <= s.close) || b <= s.start || a >= s.end) continue;
    a = Math.min(a, s.start);
    b = Math.max(b, s.end);
    if (s.key === key) remove.push([s.start, s.body], [s.close, s.end]);
  }
  let body = "",
    pos = a;
  for (const [from, to] of remove.sort((x, y) => x[0] - y[0])) {
    body += text.slice(pos, from);
    pos = to;
  }
  body += text.slice(pos, b);
  const left = a + fence.length,
    right = left + body.length;
  replace(
    state,
    a,
    b,
    fence + body + fence,
    anchor > focus ? right : left,
    anchor > focus ? left : right,
  );
}
function editLink(state, a, b, command = false) {
  const { text } = state;
  const form = dialog.querySelector("form");
  const { label, address, plain } = form.elements;
  const link = linkAt(a, b);
  if (!link && pencilAt(a, b)) return;
  if (!command && !link) {
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
  }
  label.value = command ? "" : (link?.label ?? text.slice(a, b));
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
        : `[${encodeLinkLabel(label.value || url)}](${encodeUrlForMarkdown(url)})`,
    );
  };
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
for (const container of [tools, floating, palette, suggestions, actions])
  container.onmousedown = (event) => event.preventDefault();
tools.onclick = floating.onclick = (event) => {
  const data = event.target.closest("button")?.dataset;
  const key = data?.action ?? data?.format;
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
  literalPaste = false;
  clearTimeout(arrowPause);
  arrowPause = undefined;
  if (
    [actions, el, palette, suggestions, floating, tools].some((container) =>
      container.contains(event.relatedTarget),
    )
  )
    return;
  paint({ text: el.textContent, anchor: -1, focus: -1 });
});
const baseline = mount(ref, () => {
  referenceHistory.remember();
  queueMicrotask(showSource);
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
const fixtures = {
  demo: sample,
  worst:
    "**Aleksandra Wiśniewska-Kowalczyk** · 李小龍 · مرحبا بالعالم · 👩🏽‍💻 · bartholomew.fitzgerald@northwind-industries-holdings.example.com · [Q4 accessibility review [final]](https://engineering.northwind-industries-holdings.example.com/reports/2026/quarterly?review=accessibility&lang=vi) · ==🟢Đã duyệt== · ||Private meeting location|| #InternationalizationAndLocalizationWorkingGroup #東京 #café #",
  empty: "",
  one: "Å",
  many: Array.from({ length: 1000 }, (_, i) => `#issue-${i + 1}`).join(" "),
  spoiler: "Meet at ||the garden|| before sunset.",
  rich: "Take a **quiet *morning* walk** by the ~river~. Bring ==water==, ~~email~~ `notes` and [a map](https://example.com). #outside #morning",
};
function reset(name) {
  const text = fixtures[name];
  const url = new URL(location.href);
  if (name === "demo") url.searchParams.delete("data");
  else url.searchParams.set("data", name);
  history.replaceState(null, "", url);
  for (const button of document.querySelectorAll("[data-set]"))
    button.setAttribute("aria-pressed", String(button.dataset.set === name));
  referenceHistory.clear();
  candidateHistory.clear();
  baseline.restore({ text, selection: null });
  last = { text, anchor: text.length, focus: text.length };
  paint({ text, anchor: -1, focus: -1 });
}
for (const button of document.querySelectorAll("[data-set]"))
  button.onclick = () => reset(button.dataset.set);
document.querySelector("#reset").onclick = () => reset("demo");
document.querySelector("#spoiler").onclick = () => reset("spoiler");
document.querySelector("#examples").onclick = () => reset("rich");
const preset = new URL(location.href).searchParams.get("data");
reset(Object.hasOwn(fixtures, preset) ? preset : "demo");
status.textContent = "Local edits only. Reload to start over.";
