import { expect, test } from "bun:test";

import { setTextMode } from "./query-filter-chips";

// The Match menu rewrites free-text terms without changing what else the
// query means: tags, operators, OR grouping, and syntax-looking words.
test.each<[string, Parameters<typeof setTextMode>[1], string]>([
  ["release notes -draft #work", "phrase", '"release notes" -"draft" #work'],
  ["red OR blue", "phrase", '"red" OR "blue"'],
  ['"cat food"', "word", 'word:"cat food"'],
  ["API -beta is:todo", "case", "case:API -case:beta is:todo"],
  // A pattern cannot hold a space: the tokenizer would split it.
  ['"cat food"', "pattern", "/cat\\x20food/"],
  ["/cat\\x20food/", "plain", "cat food"],
  // Words that read as syntax stay quoted, and OR operands stay whole.
  ['"red OR blue"', "plain", 'red "OR" blue'],
  ["case:is:todo", "plain", '"is:todo"'],
  ['"cat food" OR dog', "plain", '"cat food" OR dog'],
])("Match %s as %s", (query, mode, expected) => {
  expect(setTextMode(query, mode)).toBe(expected);
});
