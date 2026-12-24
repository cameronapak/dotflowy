import { expect, test } from "bun:test";

import { flattenInline } from "./inline-text";

// The code plugin's precedence (code 10 < emphasis 30) shields a run's
// interior, so the editor draws `` `**x**` `` as a code chip reading `**x**`.
// Flatten must agree and NOT eat the asterisks.
test.each([
  ["plain reading text", "plain reading text"],
  [
    'Trail[East Loop.pdf](files/12345678-1234-1234-1234-123456789abc.pdf "324")',
    "Trail East Loop.pdf",
  ],
  [
    'Trail![Sunrise](images/12345678-1234-1234-1234-123456789abc.png "thumbnail 720x405")',
    "Trail Sunrise",
  ],
  [
    '![](images/12345678-1234-1234-1234-123456789abc.jpg "60% 405x720")',
    "Image",
  ],
  ["run `bun test` first", "run bun test first"],
  ["`a` `b` `c`", "a b c"], // back-to-back runs
  ["a `stray tick", "a `stray tick"],
  ["``", "``"], // an empty run is not a run
  ["`a\nb`", "`a\nb`"], // a run cannot span a line break
  ["**bold** ==🔴hot== ||secret||", "bold hot secret"],
  ["see [the docs](https://x.com)", "see the docs"],
  ["[`x\\]y`](https://x.test) `x\\]y`", "x]y x\\]y"],
  ["[`C:\\\\work`](https://x.test)", "C:\\work"],
  ["`**x**`", "**x**"], // a code span shields its emphasis interior
  ["`~~strike~~`", "~~strike~~"],
  ["`==highlight==`", "==highlight=="],
  // Emphasis WRAPPING code: the bold markers sit outside the code interior, so
  // they still strip; the shielded interior then drops its ticks.
  ["**`code`**", "code"],
  [
    "run `**verbatim**` but **flatten** this",
    "run **verbatim** but flatten this",
  ],
  // An unclosed backtick is safe: markup around it still flattens.
  ["a `stray tick with **bold**", "a `stray tick with bold"],
  ["`*a*` `*b*`", "*a* *b*"],
  ["`[literal](https://example.com)`", "[literal](https://example.com)"],
  ["  `[x](images/a)`", "  [x](images/a)"],
  ["`[[2026-07-08]]`", "[[2026-07-08]]"],
  ["_THIS **IS** ITALIC_", "THIS IS ITALIC"],
  ["**foo*bar**", "foo*bar"],
  ["*foo**bar*", "foo**bar"],
  ["*foo**bar**baz*", "foobarbaz"],
  // Only a leading `> ` (with its space) is a quote marker.
  ["> **said** it", "said it"],
  [">5 and -> stay", ">5 and -> stay"],
  ["a > b", "a > b"],
])("flattenInline(%p) -> %p", (text, expected) => {
  expect(flattenInline(text)).toBe(expected);
});
