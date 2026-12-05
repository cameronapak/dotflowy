import { expect, test } from "@playwright/test";

/**
 * The landing page's live demo (src/demo): dotflowy.com frames the app's
 * `/demo` in an iframe named `dotflowy-demo`, and the app answers its own
 * `/api` in the browser so a visitor gets an outline with no account.
 *
 * No fixtures on purpose: the shared fixtures mock `/api` as signed in, which
 * would hide a demo that falls through to the real Worker. Here any `/api`
 * request that leaves the page is a failure, and the suite's server answers
 * it with a 500, so a leak also lands on the sign-in screen.
 */
test("live demo boots an outline in the landing frame without reaching /api", async ({
  page,
}) => {
  const leaked: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api"))
      leaked.push(`${request.method()} ${request.url()}`);
  });

  // The landing page's frame (landing/src/components/home/LiveDemo.tsx). A
  // page set with setContent never loads the framed app's scripts, so a
  // routed page on the app's origin hosts it; the boot only needs a frame.
  await page.route("**/landing-frame", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<iframe name="dotflowy-demo" src="/demo" style="width:1200px;height:800px"></iframe>',
    }),
  );
  await page.goto("/landing-frame");
  const demo = page.frameLocator('iframe[name="dotflowy-demo"]');

  const outline = demo.getByText("This is the real app.");
  const signIn = demo.getByText("Welcome back");
  await expect(outline.or(signIn)).toBeVisible();
  expect(leaked).toEqual([]);
  await expect(signIn).toHaveCount(0);
  await expect(outline).toBeVisible();
});
