import { expect, test } from "bun:test";
import { crc32 } from "node:zlib";

import { FILE_ACCEPT, fileTokens, isSupportedFile } from "../src/data/images";
import { uploadRefusal } from "./images";
import { rasterMetadata } from "./raster";

// ImageMagick 3x2 swatches; GIF and extended WebP alternate red and blue.
const gif = Buffer.from(
  "R0lGODlhAwACAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABQAAACwAAAAAAwACAAACAoRfACH5BAAFAAAALAAAAAADAAIAgAAA/wAAAAIChF8AOw==",
  "base64",
);
const jpg = Buffer.from(
  `/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgG
BgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMD
AwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ
EBAQEBAQEBAQEBAQEBD/wAARCAACAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAA
AAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAA
AAAHCf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ADoDFU3/2Q==`,
  "base64",
);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAAA1BMVEX/AAAZ4gk3AAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC",
  "base64",
);
const webp = Buffer.from(
  "UklGRsAAAABXRUJQVlA4WAoAAAACAAAAAgAAAQAAQU5JTQYAAAD/////AABBTk1GSAAAAAAAAAAAAAIAAAEAADIAAAJWUDggMAAAANABAJ0BKgMAAgACADQloAJ0ugH4AAOwAP7wxAv/ILlhdcjX/yA/5Af8gP/48gAAAEFOTUZEAAAAAAAAAAAAAgAAAQAAMgAAAFZQOCAsAAAAlAEAnQEqAwACAAAANCWgAnS6AAOYAP75k2//kB//kB//kB//ID/iF3sgMAA=",
  "base64",
);
const lossless = Buffer.from(
  "UklGRhwAAABXRUJQVlA4TA8AAAAvAkAAAAcQ/Y/+ByKi/wEA",
  "base64",
);

function metadata(bytes: Buffer) {
  return rasterMetadata(Uint8Array.from(bytes).buffer);
}

for (const [extension, bytes] of [
  ["png", png],
  ["jpg", jpg],
  ["gif", gif],
  ["webp", webp],
  ["webp", lossless],
] as const) {
  test(`${extension} (${bytes.length} bytes) requires the whole image, not just dimensions`, () => {
    expect(metadata(bytes)).toEqual({ extension, width: 3, height: 2 });
    for (let i = 0; i < bytes.length; i++)
      expect(
        metadata(bytes.subarray(0, i)),
        `cut at byte ${i}`,
      ).toBeUndefined();
  });
}

test("rejects malformed data even with intact file endings", () => {
  const brokenPng = Buffer.from(png);
  brokenPng[58] = 0xff;
  brokenPng.writeUInt32BE(crc32(brokenPng.subarray(52, 68)), 68);
  expect(metadata(brokenPng)).toBeUndefined();
  const brokenGif = Buffer.from(gif);
  brokenGif[gif.length - 4] = 0xff; // invalid LZW code in second frame
  expect(metadata(brokenGif)).toBeUndefined();
  const brokenWebp = Buffer.from(webp);
  brokenWebp.writeUInt32LE(1000, webp.lastIndexOf("VP8 ") + 4);
  expect(metadata(brokenWebp)).toBeUndefined();
  const scan = jpg.indexOf(Buffer.from("ffda", "hex"));
  expect(
    metadata(Buffer.concat([jpg.subarray(0, scan + 14), jpg.subarray(-2)])),
  ).toBeUndefined();
});

test("reports the displayed JPEG dimensions for EXIF orientation 6", () => {
  const exif = Buffer.from(
    "ffe1002245786966000049492a0008000000010012010300010000000600000000000000",
    "hex",
  );
  expect(
    metadata(Buffer.concat([jpg.subarray(0, 2), exif, jpg.subarray(2)])),
  ).toEqual({ extension: "jpg", width: 2, height: 3 });
});

test("the raster pixel limit applies to the entire GIF canvas", () => {
  const canvas = Buffer.from(gif);
  canvas.writeUInt16LE(8000, 6);
  canvas.writeUInt16LE(5000, 8);
  expect(metadata(canvas)).toEqual({
    extension: "gif",
    width: 8000,
    height: 5000,
  });
  canvas.writeUInt16LE(5001, 8);
  expect(metadata(canvas)).toBeUndefined();
});

test("download formats share picker, upload and Markdown support", () => {
  const accept = FILE_ACCEPT.split(",");
  for (const ext of [
    "heic",
    "heif",
    "json",
    "yaml",
    "yml",
    "xml",
    "opml",
    "ics",
    "vcf",
  ]) {
    const name = `${crypto.randomUUID()}.${ext}`;
    expect(accept).toContain(`.${ext}`);
    expect(isSupportedFile(name.toUpperCase())).toBe(true);
    expect(fileTokens(`[Original](files/${name} "25000000")`)[0]?.[2]).toBe(
      name,
    );
  }
  for (const ext of ["jpg", "png", "webp", "gif", "svg", "html"]) {
    expect(accept).not.toContain(`.${ext}`);
    expect(isSupportedFile(`unsafe.${ext}`)).toBe(false);
  }
});

test("uploads stop at either storage ceiling and both rolling rate limits", () => {
  const usage = { live: 90, retained: 100, limit: 100, removed: [] };
  expect(uploadRefusal(usage, 10, [])).toBeNull();
  expect(
    uploadRefusal({ ...usage, limit: 5_000_000_000 }, 25_000_000, [
      { at: 0, size: 25_000_000 },
    ]),
  ).toBeNull();
  expect(uploadRefusal({ ...usage, retained: 0 }, 11, [])).toEqual({
    error: expect.stringContaining("Attachment storage"),
    storageFull: true,
  });
  expect(uploadRefusal({ ...usage, retained: 101 }, 10, [])).toEqual({
    error: expect.stringContaining("Recovery storage"),
    storageFull: true,
  });
  expect(uploadRefusal({ ...usage, limit: 20 }, 1, [])?.error).toContain(
    "Attachment storage",
  );
  expect(
    uploadRefusal(
      usage,
      10,
      Array.from({ length: 15 }, () => ({ at: 0, size: 1 })),
    ),
  ).toEqual({ error: expect.stringContaining("minute"), storageFull: false });
  expect(
    uploadRefusal(usage, 10, [{ at: 0, size: 49_999_991 }])?.error,
  ).toContain("minute");
});
