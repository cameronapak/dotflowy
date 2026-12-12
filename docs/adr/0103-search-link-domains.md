---
status: accepted
---

# Search finds links by their site

A public review of Dotflowy (xlrocket.blog, December 2026) reported that a link
shown as "Deployment Reference" could be found by its title but not by
`github`, the site it pointed to: "we may not remember the title when we saved
it, but we remember which website it came from." Links fold to their label, and
search matched only what you see ([ADR 0047](./0047-query-filter-grammar.md)
decision 3), so a link's address was unsearchable everywhere: Find, the outline
filter, MCP, and the CLI. Cam chose to have plain words match domains, and to
add `site:`. This builds on [ADR 0102](./0102-exact-text-search.md).

## Decisions

1. **Plain words and quoted phrases also match link domains.** A text term
   matches when it is a substring of the visible text or of the host of any
   http(s) URL in the node: link targets, bare URLs, and embeds. Hosts are
   lowercase without a leading `www.`. Only the host counts; paths, query
   strings, and fragments stay unsearchable, so `com` or a token in a URL path
   does not flood results.
2. **`site:` matches a domain exactly.** `site:github.com` matches
   `github.com` and its subdomains (`gist.github.com`) but not
   `notgithub.com`. A value without a dot, `site:github`, matches any host
   with that label (`github.com`, `cameron.github.io`). A pasted URL or path
   is reduced to its host. `-site:` excludes. An empty `site:` adds no term.
3. **`word:`, `case:`, and `/pattern/` still read only visible text.** They
   exist for precision about what you see; a hidden domain should not satisfy
   `case:GitHub`.
4. **`site:` is core grammar, not a plugin operator.** Registered operators
   claim fixed `key:value` pairs, and `site:` takes any domain. Making the
   registry accept open values would add a second lookup path for one key,
   while domain extraction (`linkHosts` in `src/data/links.ts`) is already
   shared by plain words. Text and `site:` terms depend only on the node's own
   text, so the outline filter's single-row fast path still applies.

## Trade-offs

A result can now match text you cannot see. Find highlights only visible
matches, so a row found by its domain shows no highlight. Spoiler redaction
happens before matching, so a link inside a spoiler cannot match for agents.
Find does not yet suggest domains after `site:`; that needs a domain corpus and
is left for later.
