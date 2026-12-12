export function withFramePolicy(response: Response, path = "/"): Response {
  const ancestors = /^\/embed(?:\/[^/]*)?$/.test(path)
    ? "https://chatgpt.com https://*.web-sandbox.oaiusercontent.com"
    : /^\/demo\/?$/.test(path)
      ? "'self' https://dotflowy.com"
      : "'none'";
  const framed = new Response(response.body, response);
  framed.headers.set("Content-Security-Policy", `frame-ancestors ${ancestors}`);
  return framed;
}
