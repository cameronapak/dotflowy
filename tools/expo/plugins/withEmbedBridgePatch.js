// Runs before CocoaPods reads react-native-webview during expo prebuild, so a
// checkout that skipped npm install still compiles the guarded WebView.
const { withDangerousMod } = require("@expo/config-plugins");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

module.exports = function withEmbedBridgePatch(config) {
  return withDangerousMod(config, [
    "ios",
    async (config) => {
      execFileSync(
        process.execPath,
        [path.join(__dirname, "..", "patch-deps.mjs")],
        { stdio: "inherit" },
      );
      return config;
    },
  ]);
};
