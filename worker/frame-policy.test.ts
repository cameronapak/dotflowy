import { expect, test } from "bun:test";

import { withFramePolicy } from "./frame-policy";

test("only the outline embed and landing demo allow framing", () => {
  for (const path of [
    "/",
    "/login",
    "/mcp-consent",
    "/settings",
    "/embedded",
    "/embed/a/b",
  ]) {
    expect(
      withFramePolicy(new Response(), path).headers.get(
        "content-security-policy",
      ),
    ).toBe("frame-ancestors 'none'");
  }
  for (const path of ["/embed/", "/embed/a"]) {
    expect(
      withFramePolicy(new Response(), path).headers.get(
        "content-security-policy",
      ),
    ).toBe(
      "frame-ancestors https://chatgpt.com https://*.web-sandbox.oaiusercontent.com",
    );
  }
  const res = withFramePolicy(
    new Response("<html></html>", {
      status: 200,
      headers: { "Content-Type": "text/html", ETag: '"abc"' },
    }),
    "/demo",
  );
  expect(res.headers.get("Content-Security-Policy")).toBe(
    "frame-ancestors 'self' https://dotflowy.com",
  );
  // The asset response is otherwise untouched.
  expect(res.status).toBe(200);
  expect(res.headers.get("ETag")).toBe('"abc"');
  expect(res.headers.get("Content-Type")).toBe("text/html");
});
