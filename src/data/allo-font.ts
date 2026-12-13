import { Schema } from "effect";

// The Allo font experiment's knobs (ADR 0104), synced in account-prefs so every
// device shows the same Allo. Pure: the account row stores the value
// undecoded, and readers decode it here, so a value from a newer client falls
// back to the default instead of failing the whole preferences read.
const ALLO_GLYPH_TAGS = ["ss01", "ss02", "ss03", "ss05"] as const;
export type AlloGlyph = (typeof ALLO_GLYPH_TAGS)[number];

export const AlloSettingsSchema = Schema.Struct({
  weight: Schema.Number.check(Schema.isBetween({ minimum: 300, maximum: 550 })),
  round: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  glyphs: Schema.Array(Schema.Literals(ALLO_GLYPH_TAGS)),
});
export type AlloSettings = typeof AlloSettingsSchema.Type;

export const DEFAULT_ALLO_SETTINGS: AlloSettings = {
  weight: 400,
  round: 50,
  glyphs: [],
};

export const decodeAlloSettings =
  Schema.decodeUnknownOption(AlloSettingsSchema);
