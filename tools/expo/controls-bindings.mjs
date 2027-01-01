// Bind committed React owners, not their rendered buttons. A missing anchor
// must stop the lab build before a control disappears on a phone.
export function transform(code, path) {
  function replace(anchor, value) {
    const next = code.replace(anchor, value);
    if (next === code)
      throw new Error(`Missing control binding in ${path}: ${anchor}`);
    code = next;
  }
  switch (path) {
    case "src/components/OutlineRow.tsx":
      replace(
        'import { clearSelection } from "../data/selection-state";',
        `import { clearSelection, getSelectionState, selectSpan, useIsSelectionActive } from "../data/selection-state";
        import { unselectRow } from "./selection-mode";`,
      );
      replace(
        "const selectionFill = useSelectionFill(rowKey);",
        "$&\n  const selecting = useIsSelectionActive();",
      );
      replace(
        'aria-label={label || "Empty bullet"}',
        'aria-label={(label || "Empty bullet") + (selectionFill ? ", selected" : "")}',
      );
      replace(
        'className="bullet touch-hitbox"',
        "$& aria-pressed={selecting ? !!selectionFill : undefined}",
      );
      replace(
        'ordinal === undefined ? "Zoom in"',
        'selecting ? (label || "Empty bullet") : $&',
      );
      // Assistive activation can dispatch click without the touchend that
      // normally selects a row. Use the same operations as the circle.
      replace(
        "onClick={() => commands.onBulletClick(content.id)}",
        `onClick={() => {
          const selection = getSelectionState();
          if (!selection) commands.onBulletClick(content.id);
          else if (selectionFill) unselectRow(rowKey);
          else selectSpan(selection.anchorId, rowKey);
        }}`,
      );
      break;
    default:
      return code;
  }
  return (
    `import {useId as labId} from 'react';import {useSurface as useLabSurface,useChrome as useLabChrome,text as labText,notifyFocus} from 'virtual:lab';\n` +
    code
  );
}
