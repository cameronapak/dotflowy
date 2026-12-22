import { describe, expect, test } from "bun:test";

import {
  applyUnfurlTitle,
  newUnfurlLinks,
  refreshLinks,
  selectionAfterTitleChange,
  titleChanges,
  unfurlLinks,
} from "./link-unfurl";

describe("new URL unfurling", () => {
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
      links.reduce(
        (text, link) => applyUnfurlTitle(text, link, "Renamed PR"),
        source,
      ),
    ).toBe(
      `See [Renamed PR](${pr}) and [Renamed PR](${pr}) \`${pr}\` ||${pr}|| [Other](${pr}2)`,
    );
    // A label edited while the title was in flight keeps the edit.
    expect(applyUnfurlTitle(`[Mine now](${pr})`, links[0]!, "Renamed PR")).toBe(
      `[Mine now](${pr})`,
    );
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

  test("late titles preserve edits and never touch code or spoilers", () => {
    const [link] = unfurlLinks("https://fresh.test");
    const current =
      "More text: https://fresh.test `https://fresh.test` ||https://fresh.test|| [Mine](https://fresh.test)";
    expect(applyUnfurlTitle(current, link!, " Page]  title ")).toBe(
      "More text: [Page title](https://fresh.test) `https://fresh.test` ||https://fresh.test|| [Mine](https://fresh.test)",
    );
    expect(
      applyUnfurlTitle("Changed URL https://changed.test", link!, "Late"),
    ).toBe("Changed URL https://changed.test");
  });
});
