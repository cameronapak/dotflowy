// The only external pages the editor may frame. Keep this list in step with
// validEmbedSrc in src/data/embed-providers.ts: a new provider needs its
// origin here, in the Content-Security-Policy in boot.ts and in the webview
// navigation policy in index.tsx.
export const EMBED_FRAME_ORIGINS = [
  "https://www.youtube.com",
  "https://player.vimeo.com",
  "https://open.spotify.com",
] as const;

const embedOrigins = new Set<string>(EMBED_FRAME_ORIGINS);

/** YouTube's player refuses the bundled editor page as its parent, so the
 * editor frames this dotflowy.com page and the page frames the player. Keep
 * it in step with YOUTUBE_FRAME_PAGE in src/plugins/embeds/index.tsx. */
export const YOUTUBE_FRAME_PAGE = "https://dotflowy.com/embed/youtube";

/** Native loads the editor bundle from `www.bundle` and nowhere else. */
export function isEditorPage(url: string): boolean {
  return url.startsWith("file:") && url.includes("/www.bundle/");
}

/** A subframe may show a provider's embed or the YouTube frame page, but
 * never any other address. */
export function isEmbedFrame(url: string): boolean {
  try {
    const { origin, pathname } = new URL(url);
    return embedOrigins.has(origin) || origin + pathname === YOUTUBE_FRAME_PAGE;
  } catch {
    return false;
  }
}
