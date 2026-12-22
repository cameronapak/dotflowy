import { Schema } from "effect";

import { OutlineSeqSchema } from "./wire-schema";

const position = {
  seq: Schema.Int.check(Schema.isGreaterThan(0)),
  opIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
};
const timeline = Schema.String.check(Schema.isUUID());

export const VersionHistoryCursorSchema = Schema.Struct({
  nodeId: Schema.NonEmptyString,
  ...position,
  timeline,
});

export const VersionHistoryPageSchema = Schema.Struct({
  timeline,
  seq: OutlineSeqSchema,
  currentText: Schema.String,
  revisions: Schema.Array(
    Schema.Struct({
      ...position,
      recordedAt: Schema.Int,
      channel: Schema.NonEmptyString,
      typingStart: Schema.optionalKey(position.seq),
      before: Schema.NullOr(Schema.String),
      after: Schema.NullOr(Schema.String),
    }),
  ),
  nextCursor: Schema.NullOr(VersionHistoryCursorSchema),
});
export type VersionHistoryPage = typeof VersionHistoryPageSchema.Type;
