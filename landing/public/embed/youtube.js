// YouTube's player refuses a parent page that sends it no web address, such as
// the page bundled inside the Dotflowy iOS app (Error 153). That app frames
// this page instead, and this page frames the one video named by `v`.
const id = new URLSearchParams(location.search).get("v") ?? "";
// Same shape the app accepts for a video ID; anything else frames nothing.
if (/^[\w-]{11}$/.test(id)) {
  const frame = document.createElement("iframe");
  frame.src = `https://www.youtube.com/embed/${id}`;
  frame.title = "YouTube video";
  frame.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
  frame.allowFullscreen = true;
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  document.body.append(frame);
}
