import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { hasNativeHost, NativeView } from "./native";

// Tests are outside the app and tools/expo programs, so no shell has to draw it.
declare module "@/host/native" {
  interface NativeViews {
    test: { text: string };
  }
}

test("a browser has no host and a native view renders nothing", () => {
  expect(hasNativeHost()).toBe(false);
  expect(
    renderToStaticMarkup(
      createElement(NativeView<"test">, { name: "test", model: { text: "a" } }),
    ),
  ).toBe("");
});
