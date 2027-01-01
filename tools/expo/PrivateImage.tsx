import { useEffect, useState, type ComponentProps } from "react";

// Keep private bytes out of the web view's network cache and release them
// when the virtualized row leaves the document.
export function PrivateImage({ src, ...props }: ComponentProps<"img">) {
  const [image, setImage] = useState<{ source: string; url: string }>();
  useEffect(() => {
    if (!src) return;
    const controller = new AbortController();
    let url: string | undefined;
    void fetch(src, { signal: controller.signal })
      .then(async (response) => {
        const blob = await response.blob();
        if (!response.ok || !blob.type.startsWith("image/"))
          throw new Error("Image unavailable");
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(blob);
          setImage({ source: src, url });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setImage({ source: src, url: "data:," });
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [src]);
  return (
    <img
      {...props}
      src={image && image.source === src ? image.url : undefined}
    />
  );
}
