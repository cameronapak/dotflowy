#!/usr/bin/env bun
/**
 * Post-deploy smoke check for the landing page's live demo (src/demo).
 *
 *   bun scripts/smoke-live-demo.ts [landing URL]   default https://dotflowy.com/try
 *
 * Opens the landing page in headless Chromium and passes only when its
 * `dotflowy-demo` frame shows the demo outline and no `/api` request from that
 * frame reached the app's Worker. A demo that falls through to the real
 * session check shows the sign-in screen instead, which e2e/live-demo.spec.ts
 * catches before deploy; this catches what only production shows, such as the
 * landing page and the app drifting apart. It retries so a cache that still
 * serves the previous release does not fail the deploy.
 */
import { chromium } from "@playwright/test";

const LANDING_URL = process.argv[2] ?? "https://dotflowy.com/try";
const ATTEMPTS = Number(process.env.SMOKE_ATTEMPTS ?? 4);
const OUTLINE_TEXT = "This is the real app.";
const SIGN_IN_TEXT = "Welcome back";

async function check(): Promise<string | null> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const apiRequests: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api")) apiRequests.push(url);
    });
    await page.goto(LANDING_URL);
    const frameElement = page.locator('iframe[name="dotflowy-demo"]');
    const src = await frameElement.getAttribute("src", { timeout: 15_000 });
    if (!src) return "the landing page has no dotflowy-demo frame";
    const appOrigin = new URL(src, LANDING_URL).origin;

    const demo = page.frameLocator('iframe[name="dotflowy-demo"]');
    const outline = demo.getByText(OUTLINE_TEXT);
    const signIn = demo.getByText(SIGN_IN_TEXT);
    try {
      await outline.or(signIn).first().waitFor({ timeout: 30_000 });
    } catch {
      return "the demo frame showed neither the outline nor sign-in";
    }
    const leaked = apiRequests
      .filter((url) => url.origin === appOrigin)
      .map((url) => url.href);
    if (leaked.length)
      return `the demo reached the Worker: ${leaked.join(", ")}`;
    if (await signIn.count()) return "the demo frame shows the sign-in screen";
    return null;
  } finally {
    await browser.close();
  }
}

for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
  const failure = await check();
  if (!failure) {
    console.log(`Live demo OK at ${LANDING_URL}`);
    process.exit(0);
  }
  console.error(`Attempt ${attempt}/${ATTEMPTS}: ${failure}`);
  if (attempt < ATTEMPTS) await Bun.sleep(10_000);
}
console.error(`::error::Live demo smoke check failed at ${LANDING_URL}`);
process.exit(1);
