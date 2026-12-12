import { Schema } from "effect";

import { NodeSchema, ChangeOpSchema } from "../data/wire-schema";

export const DisplayPref = Schema.Union([
  Schema.Struct({
    key: Schema.Literals([
      "editor-feature:bible",
      "editor-feature:daily",
      "editor-feature:embeds",
      "editor-feature:focus",
      "appearance:ai-app-icons",
      "appearance:indent-guides",
    ]),
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    key: Schema.Literal("appearance:color-theme"),
    theme: Schema.String,
  }),
  Schema.Struct({
    key: Schema.Literal("daily:week-start"),
    weekStart: Schema.Literals(["sunday", "monday"]),
  }),
]);
export const TagStyle = Schema.Struct({
  tag: Schema.String,
  color: Schema.String,
});
export const EditorPage = Schema.Struct({
  seq: Schema.Int,
  nodes: Schema.Array(NodeSchema),
  next: Schema.NullOr(Schema.Int),
  prefs: Schema.Array(DisplayPref),
  tags: Schema.Array(TagStyle),
  days: Schema.Array(
    Schema.Struct({ key: Schema.String, nodeId: Schema.String }),
  ),
});
export const PageRequest = Schema.Struct({
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  seq: Schema.optionalKey(Schema.Int),
});
export const SaveRequest = Schema.Struct({
  seq: Schema.Int,
  ops: Schema.Array(ChangeOpSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(500),
  ),
});
