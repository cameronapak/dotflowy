import { Schema } from "effect";

export const IMAGE_BYTES = 10_000_000;
export const IMAGE_NAME = String.raw`[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:jpg|png|webp|gif)`;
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
        Schema.isPattern(new RegExp(`^${IMAGE_NAME}$`)),
      ),
      size: Schema.Number,
      since: Schema.Number,
    }),
  ),
});

export type ImageUsage = typeof ImageUsage.Type;
