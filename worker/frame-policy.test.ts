import { expect, test } from "bun:test";

import { withFramePolicy } from "./frame-policy";

const policy = (path: string) =>
  withFramePolicy(new Response(), path).headers.get("content-security-policy");

test("only /embed opens to ChatGPT; every other page keeps the app and landing policy", () => {
  // Login and consent stay unframeable by ChatGPT, and a zoomed demo path
  // still reloads inside the landing page's frame.
  for (const path of [
    "/",
    "/login",
    "/mcp-consent",
    "/settings",
    "/demo",
    "/abc123",
    "/embedded",
    "/embed/a/b",
  ])
    expect(policy(path)).toBe("frame-ancestors 'self' https://dotflowy.com");
  for (const path of ["/embed", "/embed/", "/embed/a"])
    expect(policy(path)).toBe(
      "frame-ancestors https://chatgpt.com https://*.web-sandbox.oaiusercontent.com",
    );
  const res = withFramePolicy(
    new Response("<html></html>", {
      status: 200,
      headers: { "Content-Type": "text/html", ETag: '"abc"' },
    }),
    "/demo",
  );
  // The asset response is otherwise untouched.
  expect(res.status).toBe(200);
  expect(res.headers.get("ETag")).toBe('"abc"');
  expect(res.headers.get("Content-Type")).toBe("text/html");
});
