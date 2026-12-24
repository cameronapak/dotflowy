/**
 * Pure-logic tests for the link-unfurl endpoint's security-critical helpers
 * (worker/unfurl.ts) -- the SSRF target guard, the http(s) param check, and the
 * server-side title sanitizer. These are the parts that decide what the Worker
 * will and won't fetch and what it returns, so they're worth pinning here in the
 * `bun test` pure tier. The hardened fetch + HTMLRewriter extraction need the CF
 * runtime and aren't unit-tested (they import Workers globals).
 */

import { expect, test } from "bun:test";

import {
  canonicalYouTubeVideoUrl,
  isAllowedUnfurlTarget,
  isHttpUrlString,
  sanitizeServerTitle,
} from "./unfurl-core";

test.each([
  ["http://example.com", true],
  ["https://example.com/a?b=1", true],
  ["ftp://example.com", false],
  ["javascript:alert(1)", false],
  ["not a url", false],
])(
  "isHttpUrlString(%p) is %p (only http(s) passes the 400 check)",
  (url, ok) => {
    expect(isHttpUrlString(url)).toBe(ok);
  },
);

test.each([
  // Ordinary public http(s) URLs and public IPs pass.
  ["https://anthropic.com", true],
  ["http://example.com/path", true],
  ["http://8.8.8.8/", true],
  ["http://172.32.0.1/", true], // just outside 172.16/12
  ["http://[::ffff:8.8.8.8]/", true], // IPv4-mapped IPv6 to a public address
  // X stays browser-only, including alternate hosts and redirect targets.
  ["https://x.com/jack/status/20", false],
  ["https://www.x.com/jack/status/20", false],
  ["https://mobile.twitter.com/jack/status/20", false],
  [
    "https://publish.twitter.com/oembed?url=https://x.com/jack/status/20",
    false,
  ],
  ["https://X.COM./jack/status/20", false],
  ["https://twitter.com./jack/status/20", false],
  ["https://notx.com/", true],
  ["https://x.com.example.com/", true],
  // Non-http(s) schemes and unparseable input.
  ["ftp://example.com", false],
  ["file:///etc/passwd", false],
  ["not a url", false],
  ["", false],
  // localhost and internal-suffix hostnames.
  ["http://localhost/", false],
  ["http://app.localhost/", false],
  ["http://printer.local/", false],
  ["http://db.internal/", false],
  // Normalize the entire DNS root-dot suffix before checking hostnames.
  ["http://db.internal./", false],
  ["http://db.internal../", false],
  ["http://printer.local.../", false],
  ["http://app.localhost../", false],
  ["https://X.COM../jack/status/20", false],
  ["https://example.com./", true],
  // Private, loopback, link-local, and CGNAT IPv4 literals.
  ["http://127.0.0.1/", false],
  ["http://10.0.0.5/", false],
  ["http://192.168.1.1/", false],
  ["http://172.16.0.1/", false],
  ["http://172.31.255.255/", false],
  ["http://169.254.169.254/", false], // cloud metadata
  ["http://0.0.0.0/", false],
  ["http://100.64.0.1/", false], // CGNAT
  // IPv6 loopback, link-local, and ULA.
  ["http://[::1]/", false],
  ["http://[fe80::1]/", false],
  ["http://[fd00::1]/", false],
  // IPv4-mapped IPv6 smuggling a private target (#232), dotted and hex spellings.
  ["http://[::ffff:127.0.0.1]/", false],
  ["http://[::ffff:7f00:1]/", false],
  ["http://[::ffff:10.0.0.1]/", false],
  ["http://[::ffff:169.254.169.254]/", false],
  // IPv6 forms that embed or tunnel to IPv4, and other non-global-unicast v6.
  ["http://[64:ff9b::7f00:1]/", false], // NAT64 -> 127.0.0.1
  ["http://[64:ff9b::a9fe:a9fe]/", false], // NAT64 -> 169.254.169.254
  ["http://[64:ff9b::8.8.8.8]/", false], // NAT64 is denied outright
  ["http://[2002:7f00:1::]/", false], // 6to4 -> 127.0.0.1
  ["http://[2002:808:808::1]/", false], // 6to4 is denied outright
  ["http://[::7f00:1]/", false], // IPv4-compatible -> 127.0.0.1
  ["http://[::127.0.0.1]/", false],
  ["http://[::]/", false],
  ["http://[2001::1]/", false], // Teredo
  ["http://[2001:db8::1]/", false], // documentation
  ["http://[ff02::1]/", false], // multicast
  ["http://[fc00::1]/", false], // ULA
  ["http://[fec0::1]/", false], // deprecated site-local
  ["http://[2606:4700:4700::1111]/", true], // global unicast
  ["http://[2001:4860:4860::8888]/", true],
  // Names that merely start with v6-looking prefixes are hostnames, not literals.
  ["https://fcbarcelona.com/", true],
  ["https://fdic.gov/", true],
  // Reserved, benchmarking, documentation, multicast, and broadcast IPv4.
  ["http://198.18.0.1/", false],
  ["http://198.19.255.255/", false],
  ["http://192.0.0.1/", false],
  ["http://192.0.2.1/", false],
  ["http://198.51.100.1/", false],
  ["http://203.0.113.1/", false],
  ["http://224.0.0.1/", false],
  ["http://240.0.0.1/", false],
  ["http://255.255.255.255/", false],
  ["http://0x7f.1/", false], // WHATWG normalizes to 127.0.0.1
  ["http://[::ffff:198.18.0.1]/", false],
  ["https://fixture.test/\ud800", false],
  ["https://fixture.test/\udfff", false],
  ["https://fixture.test/😀", true],
])("isAllowedUnfurlTarget(%p) is %p (SSRF guard)", (url, ok) => {
  expect(isAllowedUnfurlTarget(url)).toBe(ok);
});

test("sanitizeServerTitle decodes known entities, collapses whitespace, caps length, and nulls empties", () => {
  expect(sanitizeServerTitle("  Tom &amp; Jerry\n  Show ")).toBe(
    "Tom & Jerry Show",
  );
  expect(sanitizeServerTitle("Caf&#233; &#x2014; Menu")).toBe("Café — Menu");
  expect(sanitizeServerTitle("A &weird; B")).toBe("A &weird; B");
  expect(sanitizeServerTitle("&#93abc;")).toBe("&#93abc;");
  expect(sanitizeServerTitle("&#1114112;")).toBeNull();
  expect(sanitizeServerTitle("&#xD800;")).toBeNull();
  expect(sanitizeServerTitle("a".repeat(299) + "😀")).toBe("a".repeat(299));
  expect(sanitizeServerTitle("x".repeat(500))).toBe("x".repeat(300));
  for (const empty of [null, undefined, "", "   \n\t "])
    expect(sanitizeServerTitle(empty)).toBeNull();
});

test.each([
  "https://www.youtube.com/watch?v=BsJGo1wFTvQ&t=1s",
  "https://youtube.com/watch?list=abc&v=BsJGo1wFTvQ",
  "https://m.youtube.com/watch?v=BsJGo1wFTvQ",
  "https://music.youtube.com/watch?v=BsJGo1wFTvQ",
  "https://youtu.be/BsJGo1wFTvQ?t=1",
  "https://www.youtube.com/v/BsJGo1wFTvQ",
  "https://www.youtube.com/shorts/BsJGo1wFTvQ?feature=share",
  "https://www.youtube.com/embed/BsJGo1wFTvQ",
  "https://www.youtube.com/live/BsJGo1wFTvQ",
])("canonicalYouTubeVideoUrl(%p) strips presentation params", (url) => {
  expect(canonicalYouTubeVideoUrl(url)).toBe(
    "https://www.youtube.com/watch?v=BsJGo1wFTvQ",
  );
});

test.each([
  "https://youtube.com.evil.example/watch?v=BsJGo1wFTvQ",
  "https://youtu.be.evil.example/BsJGo1wFTvQ",
  "https://notyoutube.com/watch?v=BsJGo1wFTvQ",
  "https://www.youtube-nocookie.com/embed/BsJGo1wFTvQ",
  "https://www.youtube.com/playlist?list=PL123",
  "https://www.youtube.com/channel/UC123",
  "https://www.youtube.com/results?search_query=dotflowy",
  "https://www.youtube.com/watch",
  "https://www.youtube.com/watch?v=too-short",
  "https://youtu.be/BsJGo1wFTvQ/extra",
  "https://www.youtube.com:8443/watch?v=BsJGo1wFTvQ",
  "ftp://www.youtube.com/watch?v=BsJGo1wFTvQ",
  "not a url",
])(
  "canonicalYouTubeVideoUrl(%p) rejects lookalikes and non-video pages",
  (url) => {
    expect(canonicalYouTubeVideoUrl(url)).toBeNull();
  },
);
