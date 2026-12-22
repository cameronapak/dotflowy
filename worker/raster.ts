import { imageSize } from "image-size";
import { crc32 } from "node:zlib";
import {
  ZStream,
  Z_NO_FLUSH,
  Z_OK,
  Z_STREAM_END,
  zlibInflate,
  zlibInflateInit,
} from "pako";

import { IMAGE_BYTES } from "../src/data/images";

// Walk the entire container, including every scan/frame. Never materialize a
// pixel buffer: even one 40 MP RGBA frame exceeds the isolate's memory limit.
// JPEG and WebP entropy data remain opaque; this isn't a rendering guarantee.
function complete(
  data: Uint8Array,
  type: string,
  width: number,
  height: number,
) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  switch (type) {
    case "gif":
      return gif(view, width, height);
    case "jpg":
      return jpeg(view, width, height);
    case "png":
      return png(view, data, width, height);
    case "webp":
      return (
        view.getUint32(4, true) + 8 === data.length &&
        webp(view, 12, data.length, width, height)
      );
    default:
      return false;
  }
}

export function rasterMetadata(bytes: ArrayBuffer) {
  if (bytes.byteLength > IMAGE_BYTES) return;
  const data = new Uint8Array(bytes);
  const header = String.fromCharCode(...data.subarray(0, 12));
  if (
    !(
      header.startsWith("\xff\xd8\xff") ||
      header.startsWith("\x89PNG\r\n\x1a\n") ||
      /^GIF8[79]a/.test(header) ||
      (header.startsWith("RIFF") && header.slice(8) === "WEBP")
    )
  )
    return;
  try {
    const { width, height, type, orientation } = imageSize(data);
    if (
      width > 0 &&
      height > 0 &&
      width * height <= 40_000_000 &&
      type &&
      complete(data, type, width, height)
    )
      return orientation && orientation >= 5 && orientation <= 8
        ? { extension: type, width: height, height: width }
        : { extension: type, width, height };
  } catch {
    // DataView bounds checks also reject truncated fields and missing terminators.
    return;
  }
}

function gif(v: DataView, width: number, height: number) {
  const palette = (flags: number) => (flags & 128 ? 2 << (flags & 7) : 0);
  const global = palette(v.getUint8(10));
  let p = 13 + 3 * global;
  let frames = 0;
  const lengths = new Uint16Array(4096);
  for (;;) {
    const block = v.getUint8(p++);
    if (block === 0x3b) return frames > 0 && p === v.byteLength;
    if (block === 0x21) {
      const label = v.getUint8(p++);
      if (label === 0xf9 && (v.getUint8(p) !== 4 || v.getUint8(p + 5) !== 0))
        return false;
      while (v.getUint8(p)) p += 1 + v.getUint8(p);
      p++;
      continue;
    }
    if (block !== 0x2c) return false;
    const w = v.getUint16(p + 4, true),
      h = v.getUint16(p + 6, true);
    const local = palette(v.getUint8(p + 8));
    if (
      !w ||
      !h ||
      v.getUint16(p, true) + w > width ||
      v.getUint16(p + 2, true) + h > height ||
      !(local || global)
    )
      return false;
    p += 9 + 3 * local;

    // LZW: only dictionary entry lengths are needed to count decoded pixels.
    const min = v.getUint8(p++);
    if (min < 2 || min > 8) return false;
    const clear = 1 << min;
    let size = min + 1,
      next = clear + 2,
      previous = 0;
    let bits = 0,
      value = 0,
      pixels = 0,
      ended = false;
    for (let n = v.getUint8(p++); n; n = v.getUint8(p++)) {
      while (n--) {
        if (ended) return false;
        value |= v.getUint8(p++) << bits;
        bits += 8;
        while (bits >= size) {
          const code = value & ((1 << size) - 1);
          value >>>= size;
          bits -= size;
          if (code === clear) {
            size = min + 1;
            next = clear + 2;
            previous = 0;
          } else if (code === clear + 1) {
            ended = true;
            break;
          } else {
            if (code < clear && code >= (local || global)) return false;
            if (code > next || (code === next && !previous)) return false;
            if (previous && next < 4096) {
              lengths[next++] = previous + 1;
              if (next === 1 << size && size < 12) size++;
            }
            previous = code < clear ? 1 : lengths[code]!;
            pixels += previous;
            if (pixels > w * h) return false;
          }
        }
      }
    }
    if (!ended || pixels !== w * h) return false;
    frames++;
  }
}

function jpeg(v: DataView, width: number, height: number) {
  let p = 2,
    components = 0,
    scans = 0;
  let quantization = false,
    huffman = false;
  while (p < v.byteLength) {
    if (v.getUint8(p++) !== 0xff) return false;
    while (v.getUint8(p) === 0xff) p++;
    const marker = v.getUint8(p++);
    if (marker === 0xd9) return scans > 0 && p === v.byteLength;
    const size = v.getUint16(p);
    const end = p + size;
    if (size < 2 || end > v.byteLength) return false;
    p += 2;
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (
        components ||
        v.getUint16(p + 1) !== height ||
        v.getUint16(p + 3) !== width
      )
        return false;
      components = v.getUint8(p + 5);
      if (!components || components > 4 || size !== 8 + 3 * components)
        return false;
    } else if (marker === 0xdb || marker === 0xc4) {
      if (p === end) return false;
      while (p < end) {
        const table = v.getUint8(p++);
        if (table & 0xec) return false;
        if (marker === 0xdb) {
          p += table & 16 ? 128 : 64;
          quantization = true;
        } else {
          let symbols = 0;
          for (let i = 0; i < 16; i++) symbols += v.getUint8(p++);
          if (!symbols || symbols > 256) return false;
          p += symbols;
          huffman = true;
        }
      }
      if (p !== end) return false;
    } else if (marker === 0xda) {
      const count = v.getUint8(p);
      if (
        !quantization ||
        !huffman ||
        !count ||
        count > components ||
        size !== 6 + count * 2
      )
        return false;
      p = end;
      // Stuffed FF bytes and restart markers belong to the current scan.
      while (p < v.byteLength) {
        if (v.getUint8(p) !== 0xff) {
          p++;
          continue;
        }
        const next = v.getUint8(p + 1);
        if (next && (next < 0xd0 || next > 0xd7)) break;
        p += 2;
      }
      if (p === end) return false;
      scans++;
      continue;
    } else if (
      marker === 0xdd
        ? size !== 4
        : marker !== 0xfe && (marker < 0xe0 || marker > 0xef)
    )
      return false;
    p = end;
  }
  return false;
}

function fourCC(v: DataView, p: number) {
  return String.fromCharCode(
    v.getUint8(p),
    v.getUint8(p + 1),
    v.getUint8(p + 2),
    v.getUint8(p + 3),
  );
}

function png(v: DataView, data: Uint8Array, width: number, height: number) {
  const depth = v.getUint8(24),
    color = v.getUint8(25),
    interlace = v.getUint8(28);
  const channels = [1, 0, 3, 1, 2, 0, 4][color];
  if (
    !channels ||
    ![1, 2, 4, 8, 16].includes(depth) ||
    (color === 3 && depth === 16) ||
    (channels > 1 && depth < 8) ||
    v.getUint16(26) ||
    interlace > 1
  )
    return false;
  // Adam7 passes: first column, first row, column stride, row stride.
  const passes = interlace
    ? ([
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ] as const)
    : ([[0, 0, 1, 1]] as const);
  const rows = [];
  let expected = 0;
  for (const [x, y, dx, dy] of passes) {
    if (x >= width || y >= height) continue;
    const stride =
      1 + Math.ceil((Math.ceil((width - x) / dx) * channels * depth) / 8);
    expected += stride * Math.ceil((height - y) / dy);
    rows.push({ stride, end: expected });
  }

  // Stream the default image through one scratch buffer. Check ancillary
  // chunks (including animation data) by CRC, not by inflating every frame.
  const stream = new ZStream();
  if (zlibInflateInit(stream) !== Z_OK) return false;
  stream.input = data;
  stream.output = new Uint8Array(65536);
  let pass = 0,
    filterOffset = 0;
  let palette = false,
    started = false,
    finished = false,
    closed = false;
  let p = 8;
  while (p < data.length) {
    const size = v.getUint32(p),
      tag = fourCC(v, p + 4);
    const end = p + 8 + size;
    if (
      end + 4 > data.length ||
      crc32(data.subarray(p + 4, end)) !== v.getUint32(end)
    )
      return false;
    if (p === 8) {
      if (tag !== "IHDR" || size !== 13) return false;
    } else if (tag === "PLTE") {
      if (
        started ||
        palette ||
        !size ||
        size % 3 ||
        size > 768 ||
        color === 0 ||
        color === 4 ||
        (color === 3 && size > 3 * (1 << depth))
      )
        return false;
      palette = true;
    } else if (tag === "IDAT") {
      if (closed || (color === 3 && !palette)) return false;
      started = true;
      stream.next_in = p + 8;
      stream.avail_in = size;
      while (stream.avail_in) {
        if (finished) return false;
        stream.next_out = 0;
        stream.avail_out = stream.output.length;
        const status = zlibInflate(stream, Z_NO_FLUSH);
        finished = status === Z_STREAM_END;
        if ((!finished && status !== Z_OK) || stream.total_out > expected)
          return false;
        // Every scanline starts with a PNG filter method, even when the
        // scanline spans output buffers or starts a new interlace pass.
        while (filterOffset < stream.total_out) {
          const offset = filterOffset - (stream.total_out - stream.next_out);
          if (stream.output[offset]! > 4) return false;
          const row = rows[pass]!;
          filterOffset += row.stride;
          if (filterOffset === row.end) pass++;
        }
      }
    } else if (tag === "IEND") {
      return (
        finished &&
        stream.total_out === expected &&
        size === 0 &&
        end + 4 === data.length
      );
    } else {
      if (!/^[a-z][A-Za-z][A-Z][A-Za-z]$/.test(tag)) return false;
      closed = started;
    }
    p = end + 4;
  }
  return false;
}

// ANMF embeds its own chunk list. Only the outer list may contain ANMF,
// so recursion is limited to one level regardless of the uploaded bytes.
function webp(
  v: DataView,
  p: number,
  limit: number,
  width: number,
  height: number,
) {
  const frame = p !== 12;
  const u24 = (at: number) =>
    v.getUint16(at, true) + (v.getUint8(at + 2) << 16);
  let animated = false,
    animationHeader = false,
    alpha = false,
    image = false;
  while (p < limit) {
    const tag = fourCC(v, p),
      size = v.getUint32(p + 4, true);
    p += 8;
    const end = p + size;
    if (end > limit || (size % 2 && v.getUint8(end) !== 0)) return false;
    if (tag === "VP8X") {
      if (p !== 20 || size !== 10 || u24(p + 1)) return false;
      animated = !!(v.getUint8(p) & 2);
    } else if (tag === "ANIM") {
      if (!animated || animationHeader || size !== 6) return false;
      animationHeader = true;
    } else if (tag === "ANMF") {
      if (!animationHeader || size < 16 || v.getUint8(p + 15) & 0xfc)
        return false;
      const w = u24(p + 6) + 1,
        h = u24(p + 9) + 1;
      if (
        2 * u24(p) + w > width ||
        2 * u24(p + 3) + h > height ||
        !webp(v, p + 16, end, w, h)
      )
        return false;
      image = true;
    } else if (tag === "ALPH") {
      if (
        animated ||
        image ||
        alpha ||
        size < 2 ||
        v.getUint8(p) & 0xc2 ||
        (!(v.getUint8(p) & 1) && size !== 1 + width * height)
      )
        return false;
      alpha = true;
    } else if (tag === "VP8 " || tag === "VP8L") {
      if (animated || image) return false;
      if (tag === "VP8 ") {
        const partition = u24(p) >>> 5;
        if (
          !partition ||
          10 + partition >= size ||
          (v.getUint8(p) & 0x19) !== 16 ||
          u24(p + 3) !== 0x2a019d ||
          (v.getUint16(p + 6, true) & 0x3fff) !== width ||
          (v.getUint16(p + 8, true) & 0x3fff) !== height
        )
          return false;
      } else {
        const bits = v.getUint32(p + 1, true);
        if (
          alpha ||
          size < 10 ||
          v.getUint8(p) !== 0x2f ||
          bits >>> 29 ||
          (bits & 0x3fff) + 1 !== width ||
          ((bits >>> 14) & 0x3fff) + 1 !== height
        )
          return false;
      }
      image = true;
    } else if (frame || (alpha && !image)) return false;
    p = end + (size % 2);
  }
  return image && p === limit;
}
