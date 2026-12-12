/**
 * Who may frame the app: the app itself and the landing page at
 * dotflowy.com, which frames the live demo (`/demo`, and whatever path the
 * demo has zoomed to when it reloads inside its frame). Nobody else may frame
 * any page, so a hostile site can't overlay the editor or the OAuth consent
 * screen to steal clicks. Local landing dev frames the Vite app server
 * (`VITE_DEMO_APP_URL`), which never runs this Worker.
 */
export const FRAME_ANCESTORS = "frame-ancestors 'self' https://dotflowy.com";

/** `/embed` and `/embed/<node>` alone open to ChatGPT and the widget sandbox
 *  it nests the frame in (ADR 0101). That page signs in only with a ticket
 *  from its parent; login and OAuth consent keep the policy above. */
export const EMBED_FRAME_ANCESTORS =
  "frame-ancestors https://chatgpt.com https://*.web-sandbox.oaiusercontent.com";

/** The asset response with the frame policy attached (asset headers are
 *  immutable, so this copies the response). */
export function withFramePolicy(response: Response, path = "/"): Response {
  const framed = new Response(response.body, response);
  framed.headers.set(
    "Content-Security-Policy",
    /^\/embed(?:\/[^/]*)?$/.test(path)
      ? EMBED_FRAME_ANCESTORS
      : FRAME_ANCESTORS,
  );
  return framed;
}
