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

/** Native loads the editor bundle from `www.bundle` and nowhere else. */
export function isEditorPage(url: string): boolean {
  return url.startsWith("file:") && url.includes("/www.bundle/");
}

/** A subframe may show a provider's embed, but never any other origin. */
export function isEmbedFrame(url: string): boolean {
  try {
    return embedOrigins.has(new URL(url).origin);
  } catch {
    return false;
  }
}
