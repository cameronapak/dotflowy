import { test, expect } from "@playwright/test";

import { widgetHtml } from "../worker/mcp-widget";

test("an embedded outline saves only after selection, then supports tasks and focus", async ({
  page,
}) => {
  await page.evaluate((html) => {
    const frame = document.createElement("iframe");
    frame.sandbox.add("allow-scripts");
    const log = document.createElement("pre");
    document.body.append(log);
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow) return;
      const { id, method, params } = event.data;
      if (method === "ui/notifications/initialized")
        frame.contentWindow?.postMessage(
          {
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: {
              _meta: {
                draft: [
                  {
                    text: "Launch",
                    children: [{ text: "Test", isTask: true }],
                  },
                ],
              },
            },
          },
          "*",
        );
      if (id === undefined) return;
      log.textContent += JSON.stringify(params);
      frame.contentWindow?.postMessage(
        {
          jsonrpc: "2.0",
          id,
          result: {
            _meta: {
              proposedText: "Suggested title",
              rows: [{ id: "a", depth: 0, text: "Test", isTask: true }],
            },
          },
        },
        "*",
      );
    });
    frame.srcdoc = html;
    document.body.append(frame);
  }, widgetHtml);
  const app = page.frameLocator("iframe");
  const click = (name: string) =>
    app.getByRole("button", { name, exact: true }).click();
  await app.getByLabel("Draft text").first().fill("Launch plan");
  await click("Save outline");
  await expect(app.getByRole("status")).toContainText("Choose a destination");
  await expect(page.locator("pre")).not.toContainText("add_subtree");
  await app.getByLabel("Save under").selectOption("today");
  await click("Save outline");
  await expect(page.locator("pre")).toContainText(
    '"nodes":[{"text":"Launch plan","children":[{"text":"Test","isTask":true}]}]',
  );
  await click("Home");
  await click("Review edit");
  await expect(app.getByLabel("Node text")).toHaveValue("Suggested title");
  await expect(page.locator("pre")).not.toContainText("update_node");
  await click("Save");
  await expect(page.locator("pre")).toContainText(
    '"nodeId":"a","text":"Suggested title"',
  );
  await app.getByRole("checkbox").click();
  await expect(app.getByRole("checkbox")).toBeChecked();
  await expect(page.locator("pre")).toContainText(
    '"nodeId":"a","completed":true',
  );
  await click("Actions");
  await click("Open in Dotflowy");
  await expect(page.locator("pre")).toContainText("https://app.dotflowy.com/a");
  await click("Mirror to Today");
  await expect(page.locator("pre")).toContainText("mirror_to_today");
  await click("Actions");
  await click("Focus");
  await click("Pop out");
  await expect(page.locator("pre")).toContainText('"mode":"pip"');
  await click("Pause");
  await click("Resume");
  await click("End");
  await click("Fullscreen");
  await expect(page.locator("pre")).toContainText('"mode":"fullscreen"');
});
