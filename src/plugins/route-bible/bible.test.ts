import { expect, test } from "bun:test";

import {
  bibleRefsToMarkdownLinks,
  bibleRefUrlAtOffset,
  formatStructuredBibleRef,
  normalizeBibleRef,
  resolveBibleRef,
  suggestBibleRefs,
} from "./bible";

test.each([
  ["John 3:16", "https://route.bible/jhn.3.16?src=dotflowy"],
  ["1 John 2:1", "https://route.bible/1jn.2.1?src=dotflowy"],
  ["Genesis 1", "https://route.bible/gen.1?src=dotflowy"],
  ["II Kings 25:30", "https://route.bible/2ki.25.30?src=dotflowy"],
  ["REV.22.21", "https://route.bible/rev.22.21?src=dotflowy"],
  ["REV.22.22", null],
  ["REV.23.1", null],
  ["1 Jhon 6:1", null],
  ["I Kigs 23:1", null],
  ["John 3:0", null],
  ["John 3:18-16", null],
  ["John 3:16,18", null], // chips represent one contiguous passage
  // grab-bcv is the strict parser behind the liberal regex.
  ["Hello 3", null], // not a book
  ["Revelation 99:99", null], // out of range
  ["just some plain text", null],
  // Only exact book names and abbreviations chip. The parser also reads
  // everyday words and misspellings as books ("is 2:15" -> Isaiah 2:15,
  // "number 3" -> Numbers 3, "item 3" -> 1 Timothy 3, "like 3:30" -> Luke 3:30).
  ["is 3", null],
  ["Is 3", null],
  ["is 3 4", null],
  ["is 2:15", null],
  ["Isa 53:5", "https://route.bible/isa.53.5?src=dotflowy"],
  ["Isa 3", "https://route.bible/isa.3?src=dotflowy"],
  ["am 5", null],
  ["Act 3", null],
  ["Acts 3", "https://route.bible/act.3?src=dotflowy"],
  ["Pro 2", null],
  ["number 3", null],
  ["item 3", null],
  ["seconds 3", null],
  ["like 3:30", null],
  ["Jhon 3:16", null],
  ["II Kngs 25:30", null],
  ["Numbers 3", "https://route.bible/num.3?src=dotflowy"],
  ["Song of Solomon 2", "https://route.bible/sng.2?src=dotflowy"],
  ["Ps 23", "https://route.bible/psa.23?src=dotflowy"],
  ["", null],
])("resolveBibleRef(%p) url -> %p", (ref, url) => {
  expect(resolveBibleRef(ref)?.url ?? null).toBe(url);
});

test("normalizeBibleRef rewrites the label, suggestBibleRefs completes partial input", () => {
  expect(normalizeBibleRef("rom 8:28")).toEqual({
    label: "Romans 8:28",
    url: "https://route.bible/rom.8.28?src=dotflowy",
  });
  expect(suggestBibleRefs("rom 8").map((s) => s.label)).toContain("Romans 8");
  expect(suggestBibleRefs("II Kngs 1:", 1)).toEqual([
    {
      label: "2 Kings 1:1",
      insertText: "2 Kings 1:1",
      canonical: "2KI.1.1",
      kind: "verse",
    },
  ]);
});

test.each<[Parameters<typeof formatStructuredBibleRef>[0], string]>([
  [{ book: "JHN", chapter: 3, startVerse: 16, endVerse: 18 }, "John 3:16-18"],
  [{ book: "PRO", chapter: 4, startVerse: null, endVerse: null }, "Proverbs 4"],
])("formatStructuredBibleRef(%p) -> %p", (selection, expected) => {
  expect(formatStructuredBibleRef(selection)).toBe(expected);
});

const JOHN_URL = "https://route.bible/jhn.3.16?src=dotflowy";

test.each([
  // The caret touching either edge of the reference resolves it.
  ["Read John 3:16 today", "Read ".length, JOHN_URL],
  ["Read John 3:16 today", "Read John 3:16".length, JOHN_URL],
  ["Read John 3:16 today", 0, null],
  ["Hello 3", "Hello 3".length, null],
  // Refs inside link and code tokens never chip, so they never resolve.
  ["`see John 3:16` after", "`see John".length, null],
  ["read [John 3:16](https://example.com) now", "read [John".length, null],
])("bibleRefUrlAtOffset(%p, %p) -> %p", (text, offset, expected) => {
  expect(bibleRefUrlAtOffset(text, offset)).toBe(expected);
});

test.each([
  ["Read John 3:16 today", `Read [John 3:16](${JOHN_URL}) today`],
  [
    "Read John 3:16, then (Gen 1).",
    `Read [John 3:16](${JOHN_URL}), then ([Gen 1](https://route.bible/gen.1?src=dotflowy)).`,
  ],
  // A reference must end at a word boundary: "is 3k" is not Isaiah 3, and a
  // verse glued to letters does not fall back to the bare chapter.
  ["it is 3k now", "it is 3k now"],
  ["it is 33k now", "it is 33k now"],
  ["John 3:16a", "John 3:16a"],
  // Invalid candidates and existing markdown or code stay put.
  [
    "Hello 3 [John 3:16](https://example.com) `Romans 8:28`",
    "Hello 3 [John 3:16](https://example.com) `Romans 8:28`",
  ],
])("bibleRefsToMarkdownLinks(%p)", (text, expected) => {
  expect(bibleRefsToMarkdownLinks(text)).toBe(expected);
});
