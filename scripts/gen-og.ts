/** Render the same share card for dotflowy.com and app.dotflowy.com. */
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

function asset(path: string, type: string) {
  const data = readFileSync(new URL(`../${path}`, import.meta.url));
  return `data:${type};base64,${data.toString("base64")}`;
}

const font = asset(
  "node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2",
  "font/woff2",
);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
  });
  await page.setContent(`<!doctype html><style>
    @font-face { font-family: Geist; src: url(${font}); font-weight: 100 900; }
    body { margin: 0; text-align: center; color: #171717; }
    img { display: block; margin: 68px auto 28px; }
    p { margin: 0; font: 500 46px/1.15 Geist; letter-spacing: -0.04em; }
    span { color: oklch(0.58 0.13 250); }
    .lake { position: absolute; bottom: -8px; margin: 0; z-index: -1; }
  </style>
  <img width="534" src="${asset("public/logo-light.svg", "image/svg+xml")}">
  <p>Clear your mind. <span>One bullet at a time.</span></p>
  <img class="lake" width="1200" src="${asset("landing/public/canoe.webp", "image/webp")}">`);
  await page.evaluate(() => document.fonts.ready);
  const image = await page.screenshot();
  for (const path of ["public/og.png", "landing/public/og.png"]) {
    writeFileSync(new URL(`../${path}`, import.meta.url), image);
  }
} finally {
  await browser.close();
}
