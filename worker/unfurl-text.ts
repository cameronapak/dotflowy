import { Effect } from "effect";

import { applyUnfurlTitles, newUnfurlLinks } from "../src/data/link-unfurl";

/** Compute enrichment outside the DO transaction. Its caller must compare
 * the original text atomically before persisting this optional result. */
export const unfurlTextE = Effect.fn("Unfurl.text")(function* (
  before: string,
  text: string,
  lookup: (url: string) => Effect.Effect<string | null>,
) {
  const links = newUnfurlLinks(before, text);
  const urls = [...new Set(links.map((link) => link.url))];
  const titles = yield* Effect.forEach(urls, (url) => lookup(url), {
    concurrency: 3,
  });
  if (!links.length) return text;
  const byUrl = new Map(urls.map((url, i) => [url, titles[i]]));
  return applyUnfurlTitles(
    text,
    links.map((link) => ({ link, title: byUrl.get(link.url) })),
  );
});
