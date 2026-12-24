import { expect, test } from "bun:test";

import {
  bareHttpUrl,
  encodeUrlForMarkdown,
  hasLink,
  isHttpUrl,
  linkUrlAtOffset,
  safeLinkHref,
  sanitizeLinkLabel,
  stripLinks,
  swapLinkLabel,
} from "./links";

test.each([
  ["[label](url)", true],
  ["before [x](y) after", true],
  ["plain text", false],
  ["[label]", false],
  ["(url)", false],
])("hasLink(%p) -> %p", (text, expected) => {
  expect(hasLink(text)).toBe(expected);
});

test.each([
  ["[label](http://x)", "label"],
  ["[Docs\\](https://one.test) [Next](two)", "Docs\\ Next"],
  [
    String.raw`[C:\[Archive]\report](https://one.test)`,
    String.raw`C:\[Archive]\report`,
  ],
  ["a [x](y) b [z](w) c", "a x b z c"],
  ["[[n_a_b]] [x] [[A] fix [B]](y) [z](w)", "[[n_a_b]] [x] [A] fix [B] z"],
  ["[[A fix](y)", "[A fix"], // Previously saved with the closing bracket stripped.
  ["[&#93; &#38; &#91;](x)", "&#93; &#38; &#91;"],
  ["[todo [A](one)", "[todo A"],
  ["[[A\\]](one)", "[A]"],
  [String.raw`[todo \[v1\] [A\]](one)`, String.raw`[todo \[v1\] A]`],
  ["[A]](one) [A[](two)", "A] A["],
  ["[[x]]([[x]]([next](url)", "[[x]]([[x]](next"],
  ["a[](http://x)c", "ac"], // an empty label collapses to nothing
  ["no links here", "no links here"],
])("stripLinks(%p) -> %p", (text, expected) => {
  expect(stripLinks(text)).toBe(expected);
});

test.each(["", "Next]", "Next["])(
  "legacy trailing backslash before [%s] keeps both destinations",
  (next) => {
    const text = `[Docs\\](one) [v1] and [${next}](two)`;
    expect(linkUrlAtOffset(text, 1)).toBe("one");
    expect(linkUrlAtOffset(text, text.length)).toBe("two");
    expect(stripLinks(text)).toBe(`Docs\\ [v1] and ${next}`);
  },
);

test.each([
  ["Docs [v1] \\](one) more", "Docs [v1] ](one) more"],
  ["Docs \\](one)]", "Docs ](one)]"],
  ["Docs \\](one) [v1] more", "Docs ](one) [v1] more"],
])(
  "editing an escaped label %s leaves its destination alone",
  (label, expected) => {
    const text = `[${label}](two) [Next](three)`;
    expect(linkUrlAtOffset(text, 1)).toBe("two");
    expect(linkUrlAtOffset(text, text.length)).toBe("three");
    expect(stripLinks(text)).toBe(`${expected} Next`);
  },
);

test("linkUrlAtOffset returns the url anywhere in a complete token, null outside", () => {
  const text = "see [Example](https://example.com) now";
  const url = "https://example.com";
  expect(linkUrlAtOffset(text, text.indexOf("Example"))).toBe(url); // label
  expect(linkUrlAtOffset(text, text.indexOf("]"))).toBe(url);
  expect(linkUrlAtOffset(text, text.indexOf("example.com"))).toBe(url); // url
  expect(linkUrlAtOffset(text, text.indexOf(")") + 1)).toBe(url); // behind ")"
  expect(linkUrlAtOffset(text, 0)).toBeNull();
  expect(linkUrlAtOffset("[partial]", 3)).toBeNull();
});

test.each([
  ["http://x.com", true],
  ["https://x.com", true],
  ["HTTPS://X.COM", true], // case-insensitive
  ["  https://x.com  ", true], // trimmed
  ["ftp://x.com", false],
  ["mailto:a@b.com", false],
  ["not a url", false],
])("isHttpUrl(%p) -> %p", (text, expected) => {
  expect(isHttpUrl(text)).toBe(expected);
});

test.each([
  ["https://x.com", "https://x.com"],
  ["  https://x.com  ", "https://x.com"],
  ["see https://x.com", null],
  ["https://x.com extra", null],
  ["not-a-url", null],
  ["", null],
])("bareHttpUrl(%p) -> %p", (text, expected) => {
  expect(bareHttpUrl(text)).toBe(expected);
});

test.each([
  // Only the chars that break the (url) parser are encoded.
  ["http://x.com/a b?q=(1)", "http://x.com/a%20b?q=%281%29"],
  ["http://x.com/path?a=1&b=2", "http://x.com/path?a=1&b=2"],
])("encodeUrlForMarkdown(%p) -> %p", (url, expected) => {
  expect(encodeUrlForMarkdown(url)).toBe(expected);
});

test.each([
  ["Foo ] bar", "Foo \\] bar"],
  ["a]b]c", "a\\]b\\]c"],
  ["  Hello   \n  World  ", "Hello World"], // collapses whitespace, trims
  ["Foo [bar] (baz)", "Foo [bar] (baz)"],
  ["   \n\t ", ""],
  ["]]]", "\\]\\]\\]"],
])("sanitizeLinkLabel(%p) -> %p", (title, expected) => {
  expect(sanitizeLinkLabel(title)).toBe(expected);
});

test("brackets in titles cannot redirect a link or consume its neighbors", () => {
  for (const title of [
    "[",
    "]",
    "[A [B]]",
    "[X](https://other.test)",
    "&#93; ] &#38;",
    "path\\file\\] and \\[nested]",
    "ends in \\",
  ]) {
    const text = `[[n_a_b]] [${sanitizeLinkLabel(title)}](https://one.test) [Next](https://two.test)`;
    expect(stripLinks(text)).toBe(`[[n_a_b]] ${title} Next`);
    expect(linkUrlAtOffset(text, 10)).toBe("https://one.test");
    expect(linkUrlAtOffset(text, text.indexOf("Next"))).toBe(
      "https://two.test",
    );
  }
});

test("swapLinkLabel swaps the first placeholder label, or returns null once edited", () => {
  const url = "https://anthropic.com";
  expect(swapLinkLabel(`see [${url}](${url}) now`, url, url, "Anthropic")).toBe(
    "see [Anthropic](https://anthropic.com) now",
  );
  // Only the first placeholder is touched when the url repeats.
  expect(
    swapLinkLabel(`[${url}](${url}) and [${url}](${url})`, url, url, "A"),
  ).toBe(`[A](${url}) and [${url}](${url})`);
  // The user already renamed the label, so the exact `[url](url)` is absent.
  expect(swapLinkLabel(`[My link](${url}) `, url, url, "Anthropic")).toBeNull();
});

test("swapLinkLabel matches against the ENCODED url half (parens case)", () => {
  const raw = "https://en.wikipedia.org/wiki/Foo_(bar)";
  const enc = "https://en.wikipedia.org/wiki/Foo_%28bar%29";
  expect(swapLinkLabel(`[${raw}](${enc}) tail`, enc, raw, "Foo (bar)")).toBe(
    `[Foo (bar)](${enc}) tail`,
  );
});

test.each([
  ["https://e.com/a?b=1", "https://e.com/a?b=1"],
  ["HTTP://E.COM", "HTTP://E.COM"],
  ["mailto:a@e.com", "mailto:a@e.com"],
  ["/relative/path", "/relative/path"],
  ["javascript:alert(1)", null],
  ["JaVaScRiPt:alert(1)", null],
  ["  javascript:alert(1)", null],
  ["java\tscript:alert(1)", null],
  ["java\nscript:alert(1)", null],
  ["data:text/html,<script>alert(1)</script>", null],
  ["vbscript:msgbox(1)", null],
  ["", null],
])("safeLinkHref(%p) -> %p", (url, expected) => {
  expect(safeLinkHref(url)).toBe(expected);
});
