import { imageSize } from "image-size";

import { IMAGE_BYTES } from "../../data/images";

// acTL and tRNS must precede IDAT. Never flatten a frame or rely on a
// downsampled alpha check: even a single transparent pixel can disappear.
function staticPng(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let p = 8; p + 12 <= data.length; p += 12 + view.getUint32(p)) {
    const tag = String.fromCharCode(...data.subarray(p + 4, p + 8));
    if (tag === "acTL" || tag === "tRNS") return false;
    if (tag === "IDAT") return true;
  }
  return false;
}

function opaque(bitmap: ImageBitmap) {
  const strip = document.createElement("canvas");
  strip.width = bitmap.width;
  strip.height = 128;
  const ctx = strip.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  ctx.globalCompositeOperation = "copy";
  for (let y = 0; y < bitmap.height; y += strip.height) {
    const rows = Math.min(strip.height, bitmap.height - y);
    ctx.drawImage(bitmap, 0, -y);
    const { data } = ctx.getImageData(0, 0, strip.width, rows);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 255) return false;
    }
  }
  return true;
}

export async function compressImage(file: File): Promise<Blob> {
  if (
    file.size > IMAGE_BYTES ||
    !["image/jpeg", "image/png"].includes(file.type)
  )
    return file;
  const data = new Uint8Array(await file.arrayBuffer());
  const { type, width, height } = imageSize(data);
  if (width * height > 40_000_000) return file;
  if (type !== "jpg" && !(type === "png" && staticPng(data))) return file;

  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    if (bitmap.width * bitmap.height !== width * height) return file;
    if (type === "png" && (data[25] === 4 || data[25] === 6) && !opaque(bitmap))
      return file;
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }

  // Unsupported canvas formats can silently produce PNG instead.
  for (const [mime, quality, format] of [
    ["image/webp", 0.8, "webp"],
    ["image/jpeg", 0.85, "jpg"],
  ] as const) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, mime, quality),
    );
    if (!blob?.size || blob.type !== mime) continue;
    if (blob.size > file.size * 0.8) return file;
    const output = imageSize(new Uint8Array(await blob.arrayBuffer()));
    if (
      output.type === format &&
      output.width === canvas.width &&
      output.height === canvas.height
    )
      return blob;
  }
  return file;
}
