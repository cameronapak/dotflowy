import { expect, test } from "bun:test";

import { redactSpoilers, stripSpoilers } from "./spoiler";

// Strip (in-app) keeps the interior so your own search finds inside; redact
// (MCP egress) replaces the whole run with a fixed sentinel, so the interior
// and its length never leave.
test.each([
  [
    "the killer is ||Bob|| ok",
    "the killer is Bob ok",
    "the killer is [spoiler] ok",
  ],
  ["||a|| and ||b||", "a and b", "[spoiler] and [spoiler]"],
  ["||a|| ||b||", "a b", "[spoiler] [spoiler]"],
  ["a || b || c", "a  b  c", "a [spoiler] c"],
  ["||x||", "x", "[spoiler]"],
  ["||a much longer secret||", "a much longer secret", "[spoiler]"],
])("%p strips to %p and redacts to %p", (text, stripped, redacted) => {
  expect(stripSpoilers(text)).toBe(stripped);
  expect(redactSpoilers(text)).toBe(redacted);
});

test.each(["plain text", "||unclosed", "||a|b||", "||||"])(
  "%p stays literal for both audiences",
  (text) => {
    expect(stripSpoilers(text)).toBe(text);
    expect(redactSpoilers(text)).toBe(text);
  },
);
