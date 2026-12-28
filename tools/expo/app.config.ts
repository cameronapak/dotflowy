import type { ConfigContext } from "expo/config";

export default ({ config }: ConfigContext) => {
  if (
    process.env.EXPO_PUBLIC_LOCAL === "1" ||
    process.env.EXPO_PUBLIC_DEVICE_DEMO === "1"
  ) {
    config.ios = { ...config.ios, bundleIdentifier: "local.dotflowy.lab" };
  }
  return config;
};
