/**
 * Who may frame the app: the app itself and the landing page at
 * dotflowy.com, which frames the live demo (`/demo`). Nobody else may frame
 * any page, so a hostile site can't overlay the editor or the OAuth consent
 * screen to steal clicks. Local landing dev frames the Vite app server
 * (`VITE_DEMO_APP_URL`), which never runs this Worker.
 */
export const FRAME_ANCESTORS = "frame-ancestors 'self' https://dotflowy.com";

/**
 * `/embed` alone also opens to ChatGPT and the widget sandbox it nests the
 * frame in (ADR 0101). The page signs in only with a ticket from its parent,
 * so a frame shows nothing until a Dotflowy show tool has run. Login and
 * OAuth consent keep the policy above.
 */
export const EMBED_FRAME_ANCESTORS =
  "frame-ancestors 'self' https://chatgpt.com https://*.web-sandbox.oaiusercontent.com";

export const isEmbedPath = (pathname: string) =>
  pathname === "/embed" || pathname.startsWith("/embed/");

/** The asset response with the frame policy attached (asset headers are
 *  immutable, so this copies the response). */
export function withFramePolicy(response: Response, pathname = ""): Response {
  const framed = new Response(response.body, response);
  framed.headers.set(
    "Content-Security-Policy",
    isEmbedPath(pathname) ? EMBED_FRAME_ANCESTORS : FRAME_ANCESTORS,
  );
  return framed;
}
