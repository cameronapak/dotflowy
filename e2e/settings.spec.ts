import { expect, test, type Page } from "@playwright/test";

import type { BillingSummary } from "../src/data/billing";

import {
  openSeededOutline,
  placeCaret,
  seedOutline,
  text,
  type SeedNode,
} from "./fixtures";

// The /settings page (#171): the home for plan & billing, account, connections,
// data, and appearance — and the reason the header More menu slimmed down.
//
// Stripe Checkout itself can't be driven here (it redirects off-origin), so
// these specs cover the SPA half: the free-plan state, the sections, the
// navigation entry point, the slimmed menu, and the whole-outline Data export.
// `subscription.list()` is mocked to a free account (no rows).

const TREE: SeedNode[] = [
  { id: "alpha", parentId: null, prevSiblingId: null, text: "Alpha" },
  { id: "bravo", parentId: null, prevSiblingId: "alpha", text: "Bravo" },
];

/** Mock the billing list endpoint as a FREE account (empty array). Registered
 *  after seedOutline so it wins (Playwright routes are last-registered-first). */
async function mockFreePlan(page: Page) {
  await page.route(
    (url) => url.pathname === "/api/membership",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          plan: "free",
          legacyLeaf: false,
          subs: [],
          welcome: null,
        }),
      }),
  );
}

async function openSettings(page: Page) {
  await page.goto("/settings");
  // Route loading uses the test budget; behavior assertions keep their 5s budget.
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
}

const isSettingsModule = (url: URL) =>
  (url.pathname === "/src/routes/settings.tsx" &&
    url.searchParams.has("tsr-split")) ||
  /^\/assets\/settings-[\w-]+\.js$/.test(url.pathname);

test("a missing Settings module lets you return to an outline with a pending edit", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  let reloads = 0;
  page.on("request", (request) => {
    if (request.resourceType() === "document") reloads++;
  });
  let lazyUrl: string | undefined;
  // The bundle also has an eager Settings route stub, already fetched. Keep
  // serving that stub on reload; only the lazy component should be missing.
  await page.route(isSettingsModule, (route) => {
    const url = route.request().url();
    lazyUrl ??= url;
    return url === lazyUrl
      ? route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
      : route.fallback();
  });

  // The edit hasn't reached the server while recovery is on screen.
  let releaseSave!: () => void;
  const save = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route("**/api/nodes", async (route) => {
    if (route.request().method() === "PATCH") await save;
    await route.fallback();
  });
  const pending = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" && request.url().endsWith("/api/nodes"),
  );
  const account = page.getByRole("button", { name: /Account and help/ });
  const settings = page.getByRole("menuitem", { name: "Settings" });
  const recovery = page.getByRole("heading", {
    name: "This page couldn’t load",
  });
  try {
    await placeCaret(text(page, "alpha"), "end");
    await page.keyboard.insertText(" edited");
    await account.press("Enter");
    await pending;
    await settings.click();
    await expect(
      recovery.or(page.getByRole("heading", { name: "Something went wrong" })),
    ).toBeVisible();
    expect(reloads).toBe(0);
    await expect(recovery).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("link", { name: "Open outline" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(text(page, "alpha")).toHaveText("Alpha edited");
    expect(reloads).toBe(0);
  } finally {
    releaseSave();
  }
  await expect
    .poll(async () => {
      const nodes: SeedNode[] = await page.evaluate(async () =>
        (await fetch("/api/nodes")).json(),
      );
      return nodes.find((node) => node.id === "alpha")?.text;
    })
    .toBe("Alpha edited");

  await account.click();
  await settings.click();
  const reload = page.getByRole("button", { name: "Reload page" });
  await Promise.all([page.waitForEvent("domcontentloaded"), reload.click()]);
  await expect(recovery).toBeVisible();
  expect(reloads).toBe(1);
});

test("an exception evaluating the Settings module keeps the generic error screen", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  await page.route(isSettingsModule, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'throw new TypeError("Failed to fetch");',
    }),
  );
  await page.getByRole("button", { name: /Account and help/ }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(
    page.getByRole("heading", { name: "Something went wrong" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("the App avatar shows a photo without a referrer and falls back when it fails", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await openSeededOutline(page, { anchorId: "alpha" });
  const trigger = page.getByRole("button", { name: /Account and help/ });
  await expect(trigger).toHaveText("T");
  const session = await page.evaluate(async () =>
    (await fetch("/api/auth/get-session")).json(),
  );
  let imageWorks = true;
  let referrer: string | undefined;
  await page.route("**/test-avatar.svg", (route) => {
    referrer = route.request().headers()["referer"];
    return imageWorks
      ? route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="green"/></svg>',
        })
      : route.fulfill({ status: 404 });
  });
  await page.route("**/api/auth/get-session", (route) =>
    route.fulfill({
      json: {
        ...session,
        user: {
          ...session.user,
          image: new URL("/test-avatar.svg", page.url()).href,
        },
      },
    }),
  );
  await page.reload();
  // Reload includes the lazy editor boot, not just the photo interaction.
  await trigger.waitFor();
  const photo = trigger.locator("img");
  await expect(photo).toBeVisible();
  await expect
    .poll(() => photo.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBe(24);
  expect(referrer).toBeUndefined();
  await trigger.click();
  await expect(page.getByRole("menuitem", { name: "Settings" })).toBeVisible();
  await page.keyboard.press("Escape");
  imageWorks = false;
  await page.reload();
  await trigger.waitFor();
  await expect(photo).toHaveAttribute("data-error");
  await expect(photo).toBeHidden();
  await expect(trigger).toHaveText("T");
  await trigger.click();
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
});

interface CapturedDownload {
  filename: string;
  text: string;
}

declare global {
  interface Window {
    __downloads?: Promise<CapturedDownload>[];
  }
}

/** Shadow blob-anchor clicks so a download is captured in page, not saved. */
async function interceptDownloads(page: Page) {
  await page.addInitScript(() => {
    window.__downloads = [];
    const blobs = new Map<string, Blob>();
    const origCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b: Blob | MediaSource) => {
      const url = origCreate(b);
      if (b instanceof Blob) blobs.set(url, b);
      return url;
    };
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      const blob = blobs.get(this.href);
      if (!blob) return HTMLElement.prototype.click.call(this);
      const filename = this.download;
      window.__downloads!.push(
        blob.text().then((text) => ({ filename, text })),
      );
    };
  });
}

test("Free CLI setup offers feedback history without requiring an upgrade", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await mockFreePlan(page);
  await openSettings(page);
  await page.getByRole("button", { name: "Set up connections" }).click();
  await page.getByRole("button", { name: "Set up CLI" }).click();

  const dialog = page.getByRole("dialog", {
    name: "Use Dotflowy from your terminal",
  });
  await expect(dialog).toBeVisible();
  const origin = new URL(page.url()).origin;
  await expect(dialog.locator("code")).toHaveText([
    "npm install --global dotflowy",
    `dotflowy login --server ${origin}`,
    `dotflowy feedback-history --server ${origin}`,
  ]);
});

test("CLI setup explains install, login, and a safe read against this deployment", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await seedOutline(page, TREE);
  await page.route("**/api/membership", (route) =>
    route.fulfill({
      json: {
        plan: "unlimited",
        legacyLeaf: false,
        subs: [
          { plan: "unlimited", status: "active", cancelAtPeriodEnd: false },
        ],
        welcome: null,
      },
    }),
  );
  await openSettings(page);
  await page.getByRole("button", { name: "Set up connections" }).click();
  await page.getByRole("button", { name: "Set up CLI" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Use Dotflowy from your terminal",
  });
  await expect(dialog).toBeVisible();
  const origin = new URL(page.url()).origin;
  await expect(dialog.locator("code")).toHaveText([
    "npm install --global dotflowy",
    `dotflowy login --server ${origin}`,
    `dotflowy outline --server ${origin}`,
  ]);
  await expect(
    dialog.getByRole("link", { name: "CLI documentation" }),
  ).toHaveAttribute(
    "href",
    "https://github.com/cameronapak/dotflowy/blob/main/cli/README.md",
  );
  for (const [name, command] of [
    ["Copy install command", "npm install --global dotflowy"],
    ["Copy login command", `dotflowy login --server ${origin}`],
    ["Copy outline command", `dotflowy outline --server ${origin}`],
  ]) {
    await dialog.getByRole("button", { name }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(command);
  }
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Clipboard denied");
    };
  });
  await dialog.getByRole("button", { name: "Copy install command" }).click();
  await expect(
    page.locator('[data-sonner-toast][data-type="error"]'),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await page.getByRole("button", { name: "Set up apps", exact: true }).click();
  const mcp = page.getByRole("dialog", { name: "Connect to your AI apps" });
  await expect(mcp).toBeVisible();
  await expect(mcp.getByRole("textbox").first()).toHaveValue(`${origin}/mcp`);
  await expect(
    mcp.getByRole("tab", { name: "Claude Claude", exact: true }),
  ).toBeVisible();
  const mcpDocs = mcp.getByRole("link", { name: /MCP documentation/ });
  await expect(mcpDocs).toHaveAttribute("href", "https://dotflowy.com/mcp");
  await expect(mcpDocs).toHaveAttribute("target", "_blank");
  await mcp.getByRole("tab", { name: "ChatGPT", exact: true }).click();
  await expect(mcpDocs).toBeVisible();
});

test("free settings exposes its sections, connections nudge, and disclosed upgrade paths", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  let releasePlan!: () => void;
  const plan = new Promise<void>((resolve) => {
    releasePlan = resolve;
  });
  await page.route("**/api/membership", async (route) => {
    await plan;
    await route.fallback();
  });
  await openSettings(page);
  // A browser translator can replace the loading text before membership arrives.
  await page.getByText("Loading your plan…", { exact: true }).evaluate((el) => {
    const label = Array.from(el.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    if (!label) throw new Error("Missing plan loading text");
    const translated = document.createElement("font");
    translated.textContent = "プランを読み込んでいます…";
    label.replaceWith(translated);
  });
  releasePlan();
  await expect(page.getByText("Current plan")).toBeVisible();
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  await expect(
    sections.getByRole("button", { name: "Appearance" }),
  ).toHaveAttribute("aria-current", "location");
  await sections.getByRole("button", { name: "Connections" }).click();
  await expect(page.locator("#connections h2")).toBeInViewport();
  await expect(page.locator("#connections h2")).toBeFocused();
  await page.getByRole("button", { name: "Set up connections" }).click();

  await expect(page.getByText("More themes with Pro")).toBeVisible();
  await expect(page.getByText("Pro and Founding", { exact: true })).toHaveCount(
    3,
  );
  await expect(
    page.getByText("Feedback on every plan", { exact: true }),
  ).toHaveCount(1);
  for (const name of ["Connections", "Plugins", "Appearance"]) {
    await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
  }
  await sections.getByRole("button", { name: "Plan & billing" }).click();
  await expect(page.locator("#billing h2")).toBeInViewport();
  for (const name of ["Plan & billing", "Account", "Data"]) {
    await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
  }
  await expect(page.getByText("Bullets used")).toBeVisible();

  // The three upgrade paths (unique CTA labels).
  await expect(
    page.getByRole("button", { name: "Choose monthly" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Choose yearly" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /founding member/i }),
  ).toBeVisible();

  // Honest founding copy — the auto-renewal must be disclosed (map rule).
  await expect(
    page.getByText(/Renews after 3 years unless you cancel/i),
  ).toBeVisible();
});

test("cardless trial requires a deliberate checkout, retries failures and distinguishes trial access from payment", async ({
  page,
}) => {
  // Six app loads and a checkout redirect can outlast 30s on a cold CI shard.
  test.setTimeout(90_000);
  await seedOutline(page, TREE);
  await page.route("**/api/keys", (route) =>
    route.fulfill({ json: { keys: [] } }),
  );
  let status: "eligible" | "trialing" | "expired" | "active" | "comp" =
    "eligible";
  await page.route("**/api/membership", (route) =>
    route.fulfill({
      json: {
        plan:
          status === "eligible" || status === "expired" ? "free" : "unlimited",
        trialEligible: status === "eligible",
        legacyLeaf: false,
        welcome: null,
        subs:
          status === "eligible" || status === "expired"
            ? []
            : [
                {
                  plan: "unlimited",
                  status: status === "trialing" ? "trialing" : "active",
                  cancelAtPeriodEnd: false,
                  stripeSubscriptionId:
                    status === "comp" ? null : "sub_trial_fixture",
                  trialEnd:
                    status === "trialing" ? "2030-06-15T12:00:00.000Z" : null,
                },
              ],
      },
    }),
  );
  let attempts = 0;
  await page.route("**/api/membership/trial", (route) => {
    expect(route.request().postDataJSON()).toEqual({ consent: true });
    attempts++;
    return route.fulfill(
      attempts === 1
        ? {
            status: 503,
            json: { error: "Trial checkout unavailable. Try again." },
          }
        : { json: { url: "https://checkout.stripe.com/c/pay/trial-fixture" } },
    );
  });
  await page.route("https://checkout.stripe.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<h1>Checkout transport fixture</h1>",
    }),
  );
  await openSettings(page);
  const start = page.getByRole("button", { name: "Start 14-day Pro trial" });
  await expect(start).toBeVisible();
  await expect(
    page.getByText("No card required.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      /Finish setup in Stripe. After 14 days, you’ll return to Free if you don’t have a payment method on file/,
    ),
  ).toBeVisible();
  expect(attempts).toBe(0);
  await start.click();
  await expect(page.getByRole("alert")).toContainText(
    "Trial checkout unavailable",
  );
  await expect(start).toBeEnabled();
  await start.click();
  await expect(page).toHaveURL(
    "https://checkout.stripe.com/c/pay/trial-fixture",
  );
  // A browser return alone never grants access or claims a payment.
  await page.goto("/settings?checkout=trial");
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(
    page.getByRole("status").filter({ hasText: "Confirming your membership" }),
  ).toBeVisible();
  status = "trialing";
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Your 14-day Pro trial is active" }),
  ).toBeVisible();
  await expect(page.getByText("Pro trial", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      /Without a payment method.*Continue Pro to add or update a payment/,
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue Pro" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: /Thank you/ })).toHaveCount(0);
  await expect(start).toHaveCount(0);
  status = "expired";
  await page.goto("/settings");
  await page.getByText("Current plan").waitFor();
  await expect(page.getByText("Bullets used")).toBeVisible();
  await expect(start).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Choose monthly" }),
  ).toBeVisible();
  for (const value of ["active", "comp"] as const) {
    status = value;
    await page.reload();
    await page.getByText("Current plan").waitFor();
    await expect(
      page.getByRole("button", { name: "Manage billing" }),
    ).toHaveCount(value === "active" ? 1 : 0);
    await expect(start).toHaveCount(0);
  }
});

test("billing estimates distinguish renewal, no-charge and unavailable states without blocking management", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedOutline(page, TREE);
  let billing: BillingSummary = {
    state: "upcoming",
    at: 1896220800000,
    amountDue: 327,
    currency: "usd",
  };
  let trialing = false;
  let gift = false;
  let canceled = false;
  await page.route("**/api/membership", (route) =>
    route.fulfill({
      json: {
        plan: "unlimited",
        legacyLeaf: false,
        welcome: null,
        giftEndsAt: gift ? 1898899200000 : null,
        subs: gift
          ? []
          : [
              {
                plan: "unlimited",
                status: trialing ? "trialing" : "active",
                stripeSubscriptionId: "sub_billing_fixture",
                cancelAtPeriodEnd: canceled,
                trialEnd: trialing ? "2030-01-01T00:00:00.000Z" : null,
              },
            ],
      },
    }),
  );
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let hold = true;
  await page.route("**/api/membership/billing", async (route) => {
    if (hold) await pending;
    await route.fulfill({ json: billing });
  });
  await openSettings(page);
  const details = page.getByRole("region", { name: "Billing details" });
  await expect(details.getByRole("status")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Manage billing" }),
  ).toBeEnabled();
  hold = false;
  release();
  await expect(details).toContainText(/USD\s*3\.27/);
  await expect(details.locator("time")).toHaveAttribute(
    "datetime",
    "2030-02-02T00:00:00.000Z",
  );
  await expect(details).toContainText(/GMT/);
  billing = {
    state: "upcoming",
    at: 1898899200000,
    amountDue: null,
    currency: null,
  };
  trialing = true;
  await page.reload();
  await expect(details).toContainText("Unavailable");
  await expect(details.locator("time")).toHaveAttribute(
    "datetime",
    "2030-03-05T00:00:00.000Z",
  );
  await expect(
    page.getByRole("button", { name: "Continue Pro" }),
  ).toBeEnabled();
  billing = { state: "none", reason: "cardless_trial", endsAt: 1898899200000 };
  await page.reload();
  await expect(details).toContainText("No automatic renewal is scheduled");
  await expect(details).toContainText("No payment method");
  await expect(details.locator("dl")).toHaveCount(0);
  canceled = true;
  trialing = false;
  billing = { state: "none", reason: "canceled", endsAt: 1898899200000 };
  await page.reload();
  await expect(details).toContainText("Your subscription ends on");
  await expect(
    page.getByRole("button", { name: "Cancel subscription", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Manage billing" }),
  ).toBeEnabled();
  gift = true;
  billing = { state: "none", reason: "no_subscription", endsAt: null };
  await page.reload();
  await expect(details).toContainText("No automatic renewal is scheduled");
  await expect(page.getByText(/Enjoy Pro until/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Manage billing" }),
  ).toHaveCount(0);
  gift = false;
  canceled = false;
  billing = { state: "unavailable" };
  await page.reload();
  await expect(details).toContainText("Couldn’t check your next payment");
  await expect(details.locator("time")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Manage billing" }),
  ).toBeEnabled();
});

test("a checkout return waits for server confirmation and the thank-you stays dismissed after reload", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  let activated = false;
  let seen = false;
  let failAck = true;
  await page.route("**/api/membership", (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ id: "sub_fixture" });
      if (failAck) {
        failAck = false;
        return route.fulfill({ status: 503, json: {} });
      }
      seen = true;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      json: {
        // An active entitlement can precede delayed payment confirmation.
        plan: "founding",
        legacyLeaf: false,
        subs: [
          { plan: "founding", status: "active", cancelAtPeriodEnd: false },
        ],
        welcome:
          activated && !seen ? { id: "sub_fixture", plan: "founding" } : null,
      },
    });
  });
  await page.goto("/settings?checkout=success");
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(
    page.getByRole("status").filter({ hasText: "Confirming your membership" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: /Thank you/ })).toHaveCount(0);
  activated = true;
  await page.getByRole("button", { name: "Check again" }).click();
  const thanks = page.getByRole("dialog", { name: "Thank you, Test." });
  await expect(thanks).toBeVisible();
  await expect(
    thanks.getByRole("button", { name: "Back to my outline" }),
  ).toBeFocused();
  await thanks.getByRole("button", { name: "Back to my outline" }).click();
  await expect(thanks.getByRole("alert")).toBeVisible();
  await thanks.getByRole("button", { name: "Choose a theme" }).click();
  await expect(thanks).toBeHidden();
  await expect(page).toHaveURL(/settings#appearance$/);
  await page.reload();
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await page.getByRole("button", { name: /^Theme, / }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Leaf", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(thanks).toHaveCount(0);
  await page.goto("/settings?checkout=canceled");
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
  await expect(page.locator("#billing h2")).toBeInViewport();
  await expect(
    page.getByRole("status").filter({ hasText: "Checkout canceled" }),
  ).toBeVisible();
  await expect(thanks).toHaveCount(0);
});

test("Connections separates collapsible setup and access, with revocation available on Free", async ({
  page,
}) => {
  await seedOutline(page, TREE);
  await mockFreePlan(page);
  let apps = [{ clientId: "cursor-client", name: "Cursor" }];
  let keys = [
    {
      id: "phone",
      name: "Phone shortcut",
      suffix: "1234",
      permission: "capture",
      createdAt: 1,
      lastUsedAt: null,
      expiresAt: Date.UTC(2099, 0, 1),
    },
  ];
  let failRevoke = true;
  let failAppRevoke = false;
  await page.route("**/api/mcp-connections", (route) => {
    if (route.request().method() === "DELETE") {
      expect(route.request().postDataJSON()).toEqual({
        clientId: "cursor-client",
      });
      if (failAppRevoke) return route.fulfill({ status: 503 });
      apps = [];
      return route.fulfill({ json: { revoked: true } });
    }
    return route.fulfill({ json: { connections: apps } });
  });
  await page.route("**/api/keys", (route) => {
    if (route.request().method() === "DELETE") {
      expect(route.request().postDataJSON()).toEqual({ id: "phone" });
      if (failRevoke) return route.fulfill({ status: 503 });
      keys = [];
      return route.fulfill({ json: { revoked: true } });
    }
    return route.fulfill({ json: { keys } });
  });
  await openSettings(page);
  const setup = page.getByRole("button", {
    name: "Set up connections",
    exact: true,
  });
  const access = page.getByRole("button", {
    name: "Connection access",
    exact: true,
  });
  const personalKeys = page.getByRole("region", {
    name: "Personal API keys",
    exact: true,
  });
  await expect(setup).toHaveAttribute("aria-expanded", "false");
  await expect(access).toHaveAttribute("aria-expanded", "false");
  await expect(personalKeys).toBeHidden();
  await setup.click();
  await access.click();
  await expect(setup).toHaveAttribute("aria-expanded", "true");
  await expect(access).toHaveAttribute("aria-expanded", "true");
  await setup.click();
  await expect(setup).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("button", { name: "Set up shortcut" }),
  ).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Revoke access for Cursor" }),
  ).toBeVisible();
  await access.focus();
  await page.keyboard.press("Enter");
  await expect(personalKeys).toBeHidden();
  await page.keyboard.press("Space");
  await expect(personalKeys).toBeVisible();
  const authorizedApps = page.locator("#authorized-apps");
  page.once("dialog", async (dialog) => {
    expect(dialog.type()).toBe("confirm");
    expect(dialog.message()).toContain("Cursor");
    await dialog.dismiss();
  });
  await authorizedApps
    .getByRole("button", { name: "Revoke access for Cursor" })
    .click();
  expect(apps).toHaveLength(1);
  failAppRevoke = true;
  page.once("dialog", (dialog) => dialog.accept());
  await authorizedApps
    .getByRole("button", { name: "Revoke access for Cursor" })
    .click();
  await expect(authorizedApps.getByRole("alert")).toBeVisible();
  await expect(
    authorizedApps.getByText("Cursor", { exact: true }),
  ).toBeVisible();
  failAppRevoke = false;
  page.once("dialog", (dialog) => dialog.accept());
  await authorizedApps
    .getByRole("button", { name: "Revoke access for Cursor" })
    .click();
  await expect(authorizedApps.getByText("Cursor", { exact: true })).toHaveCount(
    0,
  );
  page.once("dialog", async (dialog) => {
    expect(dialog.type()).toBe("confirm");
    expect(dialog.message()).toContain("Phone shortcut");
    await dialog.dismiss();
  });
  await personalKeys
    .getByRole("button", { name: "Revoke key Phone shortcut" })
    .click();
  expect(keys).toHaveLength(1);
  page.once("dialog", (dialog) => dialog.accept());
  await personalKeys
    .getByRole("button", { name: "Revoke key Phone shortcut" })
    .click();
  await expect(personalKeys.getByRole("alert")).toBeVisible();
  await expect(
    personalKeys.getByText("Phone shortcut", { exact: true }),
  ).toBeVisible();
  failRevoke = false;
  page.once("dialog", (dialog) => dialog.accept());
  await personalKeys
    .getByRole("button", { name: "Revoke key Phone shortcut" })
    .click();
  await expect(
    personalKeys.getByText("Phone shortcut", { exact: true }),
  ).toHaveCount(0);
  await access.click();
  await page.goto("/settings#authorized-apps");
  await expect(
    page.getByRole("heading", { name: "Authorized apps" }),
  ).toBeVisible();
  await setup.click();
  await expect(
    page.getByRole("button", { name: "Set up shortcut" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "See plans for Sandbar Stream" }),
  ).toHaveCount(0);
  await page.getByRole("switch", { name: "Try Sandbar Stream" }).click();
  await expect(
    page.getByRole("button", { name: "See plans for Sandbar Stream" }),
  ).toBeEnabled();
  await expect(page.getByRole("button", { name: "Set up Stream" })).toHaveCount(
    0,
  );
  await page
    .getByRole("button", { name: "Manage API keys", exact: true })
    .click();
  await expect(page.getByRole("dialog", { name: "API keys" })).toBeVisible();
  await expect(
    page.getByRole("dialog").getByText("No API keys yet."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "30 days", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "Capture only", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("Data → Export downloads the whole outline as OPML", async ({ page }) => {
  await interceptDownloads(page);
  await seedOutline(page, TREE);
  await mockFreePlan(page);
  // Load the outline first so the tree store is populated, then SPA-navigate
  // to /settings (the store survives the client-side route change).
  await openSeededOutline(page, { anchorId: "alpha" });

  await page.getByRole("button", { name: "View options" }).click();
  await expect(
    page.getByRole("menuitem", { name: /Copy as Markdown/ }),
  ).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Settings" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Account and help/ }).click();
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: /Copy as Markdown/ }),
  ).toHaveCount(0);
  for (const gone of [
    /Import OPML/,
    /Export OPML/,
    /Connect apps/,
    /^Theme$/,
    /Text size/,
    /Connect Google/,
    /Delete account/,
  ]) {
    await expect(page.getByRole("menuitem", { name: gone })).toHaveCount(0);
  }
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole("heading", { name: "Settings", level: 1 }),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("Jump to section").selectOption("data");
  await expect(page.locator("#data h2")).toBeInViewport();
  await page.getByRole("button", { name: "Export OPML" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__downloads!.length))
    .toBeGreaterThan(0);
  const { filename, text } = await page.evaluate(() =>
    Promise.all(window.__downloads!).then((d) => d[0]!),
  );
  expect(filename).toMatch(/^dotflowy-export-\d{4}-\d{2}-\d{2}\.opml$/);
  expect(text).toContain('text="Alpha"');
  expect(text).toContain('text="Bravo"');
});
