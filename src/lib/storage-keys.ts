export const THEME_KEY = "dotflowy:theme";
export const SHOW_COMPLETED_KEY = "dotflowy:show-completed";
export const TEXT_SIZE_KEY = "dotflowy:text-size";
/** Local mirror of the account's color theme, for first paint. */
export const COLOR_THEME_KEY = "dotflowy:color-theme";
/** This device's custom theme: its value and derived colors, so
 *  the no-flash script paints it, and so Custom reopens the last one. */
export const CUSTOM_THEME_KEY = "dotflowy:custom-theme";
/** Allo experiment: the account's last known typeface and Allo knobs, for
 *  first paint. */
export const TYPEFACE_KEY = "dotflowy:typeface";
export const SPOTLIGHT_KEY = "dotflowy:spotlight";
export const SCRIBBLE_KEY = "dotflowy:scribble";
/** The last highlight colour picked on this device. */
export const HIGHLIGHT_COLOR_KEY = "dotflowy:highlight-color";

export const LEGACY_THEME_KEY = "dotflowy-oss:theme";
export const LEGACY_SHOW_COMPLETED_KEY = "dotflowy-oss:show-completed";

export function readStorageMigrated(
  key: string,
  legacyKey: string,
): string | null {
  const value = localStorage.getItem(key);
  if (value !== null) return value;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy === null) return null;
  localStorage.setItem(key, legacy);
  localStorage.removeItem(legacyKey);
  return legacy;
}
