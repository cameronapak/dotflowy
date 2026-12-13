---
status: accepted
---

# Exact text search: literal first, close matches second, options in DQL

Cam asked for exact-string search because fuzzy matching was not always
reliable. With Find's settings (threshold 0.3, ignore location), `plan` also
matched "Play guitar" and "Explain", and `notes release` matched nothing because
fuzzy matching needs the words in order. Find also disagreed with agents: plain
words were fuzzy in Find but literal substrings in `search_nodes`. Cam compared
four directions in a prototype (today, exact first, editor-style toggles, and
operators) and chose operators. This amends
[0047](./0047-query-filter-grammar.md), [0063](./0063-dql-search-parity.md),
[0083](./0083-find-and-filter.md), and [0089](./0089-one-search-box.md).

## Decisions

1. **Find's main list is DQL for every query.** Plain words are AND-ed
   case-insensitive substrings, in outline order, partitioned into In this node
   and Everywhere else. It uses the same parser and predicates as
   `search_nodes`, though the lists can differ where the surfaces do: Find
   lists source nodes and skips mirror instances, and agents match
   spoiler-redacted text.
   For plain words only, up to 10 fuzzy rows that the literal list missed follow
   under **Close matches**, as a typo safety net. Agents never get fuzzy rows.
   The Filter Home overflow row now applies to plain words as well.
2. **Options live in the query text, not in toggles.** Obsidian's model: an
   option written into the query survives saved searches, `?q=` links, the
   filter pill, MCP, and the CLI. Toggles were rejected as hidden state that
   those surfaces cannot see, so the same text would return different nodes.
3. **Three core text terms.** `word:x` matches `x` with no letter, digit, or `_`
   touching either end, ignoring case. Scripts written without spaces (Chinese,
   Japanese, Thai, Lao, Khmer, Burmese) do not extend a word, so `word:北京`
   matches inside 我在北京工作. `case:X` matches exact case. Both accept a
   quoted phrase (`word:"cat food"`). `/pattern/` is a case-insensitive
   JavaScript regular expression over the same flattened reading text as plain
   words. All three take `-` and `OR`. They are core structure, like quotes, not
   registered operators: they change how text matches, not which node property
   is tested, and `word:` and `case:` keep their value's case.
4. **Patterns are guarded by shape, not time.** Search runs synchronously in the
   Worker, where timers do not advance during CPU work, so a timeout cannot stop
   a runaway pattern. The parser refuses patterns over 100 characters,
   backreferences, more than two unbounded repeats (`*`, `+`, `{n,}`), and a
   repeated group that holds a quantifier or `|`. A refused or invalid pattern
   matches as literal text, like an unknown operator, so no caller ever gets a
   parse error.
5. **Chips write the syntax.** Find's Filters section shows **Match text**
   once there are words to match (phones keep the **Match** chip). Its menu
   (Any words, Exact phrase, Whole word, Match case, Pattern) rewrites the
   query's free-text terms and leaves tags, operators, and `OR` alone. Exact
   phrase joins the included words into one phrase unless `OR` needs them apart.

## Trade-offs

`word:x`, `case:x`, and `/x/` previously matched as literal text, so an old
saved search or link containing them changes meaning. That is unlikely and is
the cost of keeping the grammar one language. Plain-word Find results lose fuzzy
ranking in the main list; Close matches keep typo tolerance visible but
secondary. The shape guard is conservative: it refuses some safe patterns, such
as three `.*` in a row, in exchange for never stalling the Worker.
