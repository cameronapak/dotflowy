// The pure string core of token write-back, split out from `token-kit.ts` so it
// carries ZERO imports. `token-kit.ts` also holds DOM helpers (it imports the
// tree store, view state, and `OutlineRow`'s JSX types), so any module that
// pulls a helper out of it drags the whole DOM surface along. The worker
// compilation reaches this function through `src/data/{links,highlight}.ts` and
// `route-bible/bible.ts` (via OPML import/export), and the Workers-types
// tsconfig has no DOM lib — so `spliceToken` must live where nothing DOM-shaped
// can ride in. Keep this file dependency-free.

/** Splice a verbatim token replacement into `text`, or null if the token is no
 *  longer present (it was edited/deleted since). `start` is where the caller
 *  saw the token: a line can hold the same token twice, and the first match is
 *  then the wrong one. The token is replaced there when it still sits there,
 *  otherwise at its first occurrence. The pure core of every token write-back. */
export function spliceToken(
  text: string,
  oldToken: string,
  newToken: string,
  start?: number,
): string | null {
  const at =
    start !== undefined && text.startsWith(oldToken, start)
      ? start
      : text.indexOf(oldToken);
  if (at < 0) return null;
  return text.slice(0, at) + newToken + text.slice(at + oldToken.length);
}
