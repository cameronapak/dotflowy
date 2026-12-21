import { Schema } from "effect";

export const tipProgress = Schema.Struct({
  key: Schema.Literal("tips:progress"),
  generation: Schema.Int,
  retired: Schema.Array(
    Schema.Literals(["nest", "zoom", "fold", "home", "return"]),
  ),
  commands: Schema.Array(Schema.String),
});
export type TipProgress = Schema.Schema.Type<typeof tipProgress>;
export type Lesson = TipProgress["retired"][number] | "slash";
export const initialTips: TipProgress = {
  key: "tips:progress",
  generation: 0,
  retired: [],
  commands: [],
};

// A reset advances the generation. A late save from another tab must neither
// undo the reset nor displace another successful command in this generation.
export function mergeTips(
  current: TipProgress,
  next: TipProgress,
): TipProgress {
  if (next.generation < current.generation) return current;
  const base = next.generation === current.generation ? current : initialTips;
  return {
    key: next.key,
    generation: next.generation,
    retired: [...new Set([...base.retired, ...next.retired])],
    commands: [...new Set([...base.commands, ...next.commands])].slice(0, 3),
  };
}
