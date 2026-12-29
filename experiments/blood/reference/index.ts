import {
  decorate,
  getCaretOffset,
  getSelectionRange,
  readSource,
  revealLinkAtCaret,
  setCaretOffset,
  setSelectionOffsets,
  watchCaretReveal,
} from "../../../src/components/inline-code";
import {
  toggleHighlightSelection,
  toggleWrapSelection,
} from "../../../src/components/wrap";
import {
  hasFoldingToken,
  pasteReplacement,
} from "../../../src/plugins/registry";

export { pasteReplacement };
export { unfurlLinks } from "../../../src/data/link-unfurl";
export {
  encodeUrlForMarkdown,
  encodeLinkLabel,
  decodeLinkLabel,
} from "../../../src/data/links";
export {
  planMarkerToggle,
  detectMarkerWrap,
} from "../../../src/data/inline-wrap";
export {
  HIGHLIGHT_EMOJI,
  buildHighlightRun,
  parseHighlight,
  HIGHLIGHT_PATTERN,
} from "../../../src/data/highlight";

const shortcuts = new Map([
  ["b", "**"],
  ["i", "*"],
  ["u", "~"],
  ["shift+x", "~~"],
  ["shift+s", "||"],
]);

export function mount(el: HTMLElement) {
  el.contentEditable = "true";
  el.spellcheck = false;
  el.setAttribute("role", "textbox");
  let composing = false;
  let stop: (() => void) | undefined;
  const source = () => readSource(el);

  function paint() {
    if (!composing) decorate(el, source(), getCaretOffset(el), true);
  }

  el.addEventListener("focus", () => {
    stop = watchCaretReveal(el, () => composing);
    if (hasFoldingToken(source())) revealLinkAtCaret(el);
  });
  el.addEventListener("blur", () => {
    stop?.();
    decorate(el, source(), null, false);
  });
  el.addEventListener("compositionstart", () => {
    composing = true;
  });
  el.addEventListener("compositionend", () => {
    composing = false;
    paint();
  });
  el.addEventListener("input", paint);
  el.addEventListener("beforeinput", (event) => {
    if (
      event.inputType === "insertParagraph" ||
      event.inputType === "insertLineBreak"
    )
      event.preventDefault();
  });
  el.addEventListener("paste", (event) => {
    event.preventDefault();
    const data = event.clipboardData;
    if (!data || composing) return;
    const plain = data
      .getData("text/plain")
      .replace(/\r\n?/g, "\n")
      .replace(/\n$/, "");
    const text = source();
    const { start, end } = getSelectionRange(el) ?? {
      start: text.length,
      end: text.length,
    };
    const inserted =
      pasteReplacement({
        plain,
        html: data.getData("text/html"),
        selectedText: text.slice(start, end),
        hasSelection: end > start,
        source: text,
        caret: start,
      }) ?? plain;
    if (!inserted) return;
    // Splice source offsets, not rendered labels, even across folded atoms.
    const line = inserted.replace(/\r\n?|\n/g, " ");
    const caret = start + line.length;
    decorate(el, text.slice(0, start) + line + text.slice(end), caret, false);
    setCaretOffset(el, caret);
    el.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertFromPaste",
        data: line,
      }),
    );
  });
  el.addEventListener("keydown", (event) => {
    if (composing || !(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (event.shiftKey && key === "h") {
      event.preventDefault();
      toggleHighlightSelection("local", () => {});
      return;
    }
    const marker = shortcuts.get(event.shiftKey ? `shift+${key}` : key);
    if (!marker) return;
    event.preventDefault();
    toggleWrapSelection("local", { pre: marker, post: marker }, () => {});
  });

  function snapshot() {
    return { text: source(), selection: getSelectionRange(el) };
  }
  function restore({ text, selection }: ReturnType<typeof snapshot>) {
    decorate(el, text, selection?.end ?? null, false);
    if (selection)
      setSelectionOffsets(
        el,
        selection.start,
        selection.end,
        selection.backward,
      );
  }
  return { source, snapshot, restore };
}
