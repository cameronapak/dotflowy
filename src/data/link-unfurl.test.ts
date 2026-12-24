import { describe, expect, test } from "bun:test";

import {
  applyUnfurlTitles,
  newUnfurlLinks,
  refreshLinks,
  selectionAfterTitleChange,
  titleChanges,
  trackUnfurlLink,
  unfurlLinks,
} from "./link-unfurl";

describe("new URL unfurling", () => {
  test("skips malformed URL text without losing encodable siblings", () => {
    const text =
      "https://bad.test/\ud800 https://good.test/😀 [https://bad.test/\udfff](https://bad.test/\udfff)";
    expect(unfurlLinks(text).map((link) => link.url)).toEqual([
      "https://good.test/😀",
    ]);
  });

  test("a backwards selection stays anchored across two title changes", () => {
    const before = "https://a.test. Start [Long name](https://b.test) end!";
    const after = "[Alpha](https://a.test). Start [B](https://b.test) end!";
    const range = {
      start: before.indexOf("Start"),
      end: before.indexOf("!"),
      backward: true,
    };
    expect(
      selectionAfterTitleChange(titleChanges(before, after), range),
    ).toEqual({
      start: after.indexOf("Start"),
      end: after.indexOf("!"),
      backward: true,
    });
    expect(titleChanges(before, after + " more")).toEqual([]);
  });

  test("finds multiple prose URLs without swallowing sentence punctuation", () => {
    const text = "Read https://example.com/a_(b), then (https://other.test/c).";
    expect(unfurlLinks(text).map((link) => link.url)).toEqual([
      "https://example.com/a_%28b%29",
      "https://other.test/c",
    ]);
  });

  test("skips labels, code, spoilers, and credentials", () => {
    expect(
      unfurlLinks(
        "[My https://label.test](https://custom.test) `https://code.test` ||https://private.test|| https://user:pass@secret.test [https://fresh.test](https://fresh.test)",
      ).map((link) => link.url),
    ).toEqual(["https://fresh.test"]);
  });

  test("does not backfill old URLs when another part of the node changes", () => {
    const issue = "https://example.test/browse/A-1";
    expect(
      newUnfurlLinks(issue + "0", `${issue}0 ${issue}`).map((link) => link.url),
    ).toEqual([issue]);
    expect(newUnfurlLinks(`||${issue}||`, issue)).toEqual([]);
    expect(
      newUnfurlLinks(`[hidden ${issue}](https://other.test)`, issue),
    ).toEqual([]);
    expect(newUnfurlLinks(`[${issue}0](${issue}0)`, issue)).toHaveLength(1);
    const before = "https://old.test [Custom](https://named.test)";
    expect(
      newUnfurlLinks(before, before + " https://new.test").map(
        (link) => link.url,
      ),
    ).toEqual(["https://new.test"]);
    expect(
      newUnfurlLinks(
        "https://old.test/a_(b)",
        "[https://old.test/a_(b)](https://old.test/a_%28b%29)",
      ),
    ).toEqual([]);
  });

  test("re-pasting an already-linked URL refreshes its links, custom labels included", () => {
    const pr = "https://github.com/o/r/pull/1";
    const source = `See [Old PR](${pr}) and ${pr} \`${pr}\` ||${pr}|| [Other](${pr}2)`;
    const links = refreshLinks(source, ` ${pr} `);
    expect(links.map((link) => link.token)).toEqual([`[Old PR](${pr})`, pr]);
    expect(
      applyUnfurlTitles(
        source,
        links.map((link) => ({ link, title: "Renamed PR" })),
      ),
    ).toBe(
      `See [Renamed PR](${pr}) and [Renamed PR](${pr}) \`${pr}\` ||${pr}|| [Other](${pr}2)`,
    );
    // A label edited while the title was in flight keeps the edit.
    expect(
      applyUnfurlTitles(`[Mine now](${pr})`, [
        { link: links[0]!, title: "Renamed PR" },
      ]),
    ).toBe(`[Mine now](${pr})`);
    expect(refreshLinks(source, "https://github.com/o/r/pull/9")).toEqual([]);
    expect(refreshLinks(source, `read ${pr}`)).toEqual([]);
    expect(refreshLinks(source, `\n${pr}\n`)).toEqual([]);
  });

  test("a re-paste inside code, a spoiler, or a link keeps the ordinary paste", () => {
    const api = "https://api.test/v1";
    const source = `Docs [API](${api}) run \`curl x\` ||secret x|| end`;
    const at = (needle: string) => source.indexOf(needle) + needle.length;
    const refreshed = (caret: number) =>
      refreshLinks(source, api, caret).map((link) => link.token);
    expect(refreshed(at("curl "))).toEqual([]);
    expect(refreshed(at("secret "))).toEqual([]);
    expect(refreshed(at("[AP"))).toEqual([]);
    expect(refreshed(at(`(${api})`))).toEqual([`[API](${api})`]);
    expect(refreshed(source.length)).toEqual([`[API](${api})`]);
  });

  test("an identical insertion or deletion makes the original occurrence ambiguous", () => {
    const url = "https://fresh.test";
    const both = `${url} ${url}`;
    expect(trackUnfurlLink(url, both, unfurlLinks(url)[0]!)).toBeNull();
    for (const link of unfurlLinks(both))
      expect(trackUnfurlLink(both, url, link)).toBeNull();
  });

  test("late titles preserve edits and never touch code or spoilers", () => {
    const [link] = unfurlLinks("https://fresh.test");
    expect(trackUnfurlLink(link!.token, "", link!)).toBeNull();
    expect(
      applyUnfurlTitles(`${link!.token} ${link!.token}`, [
        { link: link!, title: "First" },
      ]),
    ).toBe("[First](https://fresh.test) https://fresh.test");
    const current =
      "More text: https://fresh.test `https://fresh.test` ||https://fresh.test|| [Mine](https://fresh.test)";
    const moved = trackUnfurlLink(
      link!.token,
      "More text: https://fresh.test",
      link!,
    );
    expect(
      applyUnfurlTitles(current, [{ link: moved!, title: " Page]  title " }]),
    ).toBe(
      "More text: [Page\\] title](https://fresh.test) `https://fresh.test` ||https://fresh.test|| [Mine](https://fresh.test)",
    );
    expect(
      applyUnfurlTitles("Changed URL https://changed.test", [
        { link: link!, title: "Late" },
      ]),
    ).toBe("Changed URL https://changed.test");
    const copied = `${link!.token}0 ${link!.token}`;
    expect(applyUnfurlTitles(copied, [{ link: link!, title: "Late" }])).toBe(
      copied,
    );
  });
});
