// Apply the WebView security patches to tools/expo's installed dependencies.
// postinstall, build.mjs and the prebuild config plugin all run this, so a
// checkout with an older node_modules install cannot build without the guard.
// The anchors are pinned to the exact versions in package.json, so an upgrade
// fails here until the patched code is reviewed against the new release.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const modules = join(dirname(fileURLToPath(import.meta.url)), "node_modules");

function patch(file, marker, edits) {
  const path = join(modules, file);
  if (!existsSync(path))
    throw new Error(
      `Missing ${file}. Run \`npm --prefix tools/expo install\` first.`,
    );
  let source = readFileSync(path, "utf8");
  if (source.includes(marker)) return "already patched";
  for (const [anchor, replacement] of edits) {
    if (!source.includes(anchor))
      throw new Error(`Missing patch anchor in ${file}: ${anchor}`);
    source = source.replace(anchor, replacement);
  }
  writeFileSync(path, source);
  return "patched";
}

const messageMarker = "// Dotflowy: only the bundled editor page may";
const topFrameMarker = "// Dotflowy: target frame is the navigation's frame";

// Expo's DOM wrapper dispatches NATIVE_ACTION for any message it receives.
// Frames created for embeds can post to the same handler, so drop messages
// whose sending frame is not the bundled editor page before parsing them.
const guardJs =
  "const frameUrl = event.nativeEvent.url;\n" +
  'if (typeof frameUrl !== "string" || !frameUrl.startsWith("file:") || !frameUrl.includes("/www.bundle/")) return;';

patch("expo/build/dom/webview-wrapper.js", messageMarker, [
  [
    "        onMessage: (event)=>{\n            const { type, data } = JSON.parse(event.nativeEvent.data);",
    [
      `        ${messageMarker} use the native bridge.`,
      "        onMessage: (event)=>{",
      `            ${guardJs.replace(/\n/g, "\n            ")}`,
      "            const { type, data } = JSON.parse(event.nativeEvent.data);",
    ].join("\n"),
  ],
]);

patch("expo/src/dom/webview-wrapper.tsx", messageMarker, [
  [
    "    onMessage: (event) => {\n      const { type, data } = JSON.parse(event.nativeEvent.data);",
    [
      `    ${messageMarker} use the native bridge.`,
      "    onMessage: (event) => {",
      "      const frameUrl = event.nativeEvent.url;",
      "      if (",
      "        typeof frameUrl !== 'string' ||",
      "        !frameUrl.startsWith('file:') ||",
      "        !frameUrl.includes('/www.bundle/')",
      "      ) {",
      "        return;",
      "      }",
      "      const { type, data } = JSON.parse(event.nativeEvent.data);",
    ].join("\n"),
  ],
]);

// react-native-webview forwards every script message to onMessage with the
// sending frame's URL. Drop messages from any non-main frame, and from a main
// frame that is not the bundled editor page, before JS or native actions run.
patch("react-native-webview/apple/RNCWebViewImpl.m", messageMarker, [
  [
    [
      "  } else if ([message.name isEqualToString:MessageHandlerName]) {",
      "    if (_onMessage) {",
      "      NSMutableDictionary<NSString *, id> *event = [self baseEvent];",
    ].join("\n"),
    [
      "  } else if ([message.name isEqualToString:MessageHandlerName]) {",
      "    if (_onMessage) {",
      `      ${messageMarker} trigger native actions.`,
      "      NSURL *frameURL = message.frameInfo.request.URL;",
      "      if (!message.frameInfo.isMainFrame || frameURL == nil ||",
      '          ![frameURL.scheme isEqualToString:@"file"] ||',
      '          ![frameURL.absoluteString containsString:@"/www.bundle/"]) {',
      "        return;",
      "      }",
      "      NSMutableDictionary<NSString *, id> *event = [self baseEvent];",
    ].join("\n"),
  ],
  [
    "    BOOL isTopFrame = [request.URL isEqual:request.mainDocumentURL];",
    [
      `    ${topFrameMarker};`,
      "    // A new window (nil target) would load into this webview too.",
      "    BOOL isTopFrame = navigationAction.targetFrame == nil || navigationAction.targetFrame.isMainFrame;",
    ].join("\n"),
  ],
]);

console.log("Patched Expo WebView dependencies for embed frames.");
