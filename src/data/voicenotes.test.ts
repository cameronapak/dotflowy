import { expect, test } from "bun:test";

import { formatVoicenote } from "./voicenotes";

test("only summary content becomes an outline, with suggestions kept as notes", () => {
  const event = "creation.summary";
  const data = {
    type: "summary",
    title: "  Lake\nweekend ",
    content: "Stay by the lake.\n\n- Food\n  - [x] Pack lunch",
  };
  const note = formatVoicenote({ event, data });
  expect(note?.text).toBe("Lake weekend");
  expect(note?.children.map((child) => child.text)).toEqual([
    "Stay by the lake.",
    "Food",
  ]);
  expect(note?.children[1]?.children).toEqual([
    {
      text: "Pack lunch",
      children: [],
      kind: null,
      isTask: false,
      completed: false,
    },
  ]);
  expect(formatVoicenote({ event: "recording.created", data })).toBeNull();
  for (const change of [
    { content: " " },
    { content: "- [ ]" },
    { type: "todo" },
    { transcript: "private" },
  ]) {
    expect(formatVoicenote({ event, data: { ...data, ...change } })).toBeNull();
  }
});
