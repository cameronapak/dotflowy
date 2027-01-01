import type { ConfigContext } from "expo/config";

export default ({ config }: ConfigContext) => {
  if (
    process.env.EXPO_PUBLIC_LOCAL === "1" ||
    process.env.EXPO_PUBLIC_DEVICE_DEMO === "1"
  ) {
    config.ios = { ...config.ios, bundleIdentifier: "local.dotflowy.lab" };
  }
  // One build number for the app and its share extension: App Store Connect
  // warns when an upload's two bundles disagree. Unset for local builds.
  const build = process.env.LAB_BUILD_NUMBER;
  if (build) config.ios = { ...config.ios, buildNumber: build };
  return config;
};
