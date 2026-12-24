import { Schema } from "effect";

export const FREE_FILE_BYTES = 10_000_000;
export const PRO_FILE_BYTES = 25_000_000;
export const FREE_STORAGE_BYTES = 250_000_000;
export const PRO_STORAGE_BYTES = 5_000_000_000;
export const IMAGE_BYTES = PRO_FILE_BYTES;
const uuid = String.raw`[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}`;
export const IMAGE_NAME = String.raw`${uuid}\.(?:jpg|png|webp|gif)`;
const extensions =
  "pdf doc docx odt rtf pages xls xlsx ods numbers csv tsv ppt pptx odp key txt md epub zip 7z rar tar gz tgz bz2 xz mp3 m4a aac ogg wav flac opus mp4 m4v mov webm avi mkv gpx heic heif json yaml yml xml opml ics vcf".split(
    " ",
  );
export const FILE_ACCEPT = extensions.map((ext) => `.${ext}`).join(",");
const fileExtension = String.raw`\.(?:${extensions.join("|")})`;
const supportedExtension = new RegExp(`${fileExtension}$`, "i");
export const FILE_NAME = `${uuid}${fileExtension}`;
// Control and bidi characters, Markdown delimiters and path separators.
const unsafeCharacters = String.raw`\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\[\]\\/:*?"<>|`;
const unsafeFilename = new RegExp(`[${unsafeCharacters}\\p{Cs}]`, "gu");
export const FILE_PATTERN = String.raw`\[([^${unsafeCharacters}]{1,150})\]\(files/(${FILE_NAME}) "(\d{1,8})"\)`;

export function cleanFileName(label: string) {
  const clean = label.replace(unsafeFilename, "_").trim();
  // Keep the extension and stay below R2's 2 KiB metadata limit even after URI encoding.
  const chars = Array.from(clean);
  return chars.length > 150
    ? `${chars.slice(0, 117).join("")}…${chars.slice(-32).join("")}`
    : clean;
}

export function isSupportedFile(label: string) {
  return supportedExtension.test(label);
}

export function fileMarkdown(name: string, label: string, size: number) {
  return `[${cleanFileName(label) || name}](files/${name} "${size}")`;
}

export function fileTokens(text: string) {
  return text.includes("](files/")
    ? [...text.matchAll(new RegExp(FILE_PATTERN, "gu"))]
    : [];
}

// Relative Markdown links survive copy, history, mirrors and offline ZIP export.
export const IMAGE_PATTERN = String.raw`!\[([^\[\]\r\n]{0,300})\]\(images/(${IMAGE_NAME})(?: "((?:[1-9]\d?|100)%|thumbnail)(?: ([1-9]\d{0,7})x([1-9]\d{0,7}))?")?\)`;

export function imageMarkdown(
  name: string,
  alt: string,
  size: string,
  width?: string,
  height?: string,
) {
  const dimensions = width && height ? ` ${width}x${height}` : "";
  const title = size === "60%" && !dimensions ? "" : ` "${size}${dimensions}"`;
  return `![${alt}](images/${name}${title})`;
}

export function imageTokens(text: string) {
  return text.includes("](images/")
    ? [...text.matchAll(new RegExp(IMAGE_PATTERN, "gu"))]
    : [];
}

export const ImageUsage = Schema.Struct({
  live: Schema.Number,
  retained: Schema.Number,
  limit: Schema.Number,
  removed: Schema.Array(
    Schema.Struct({
      name: Schema.String.check(
        Schema.isPattern(new RegExp(`^(?:${IMAGE_NAME}|${FILE_NAME})$`)),
      ),
      filename: Schema.optionalKey(Schema.String),
      size: Schema.Number,
      since: Schema.Number,
    }),
  ),
});

export type ImageUsage = typeof ImageUsage.Type;
