// Section chrome for the view stream: the windowed list items that
// are not outline rows -- a placeholder section's title and first line, a fold
// of empty sections, and the page end that fills each section to a screen.
// Section titles with a node reuse the zoomed title (OutlineEditor).

import type { ReactNode } from "react";

import { memo, useCallback } from "react";

import { ActionButton } from "@/components/ui/action-button";
import { hasNativeHost } from "@/host/native";

import type { ViewStream } from "../data/view-stream";

import { labDayHeading } from "../data/date-links";

interface ShellProps {
  kind: "title" | "placeholder" | "fold" | "end";
  section: string;
  index: number;
  start: number;
  scrollMargin: number;
  measureRef: (el: HTMLLIElement | null) => void;
  children: ReactNode;
  height?: number;
}

/** A windowed list item positioned like an outline row. */
export function StreamShell({
  kind,
  section,
  index,
  start,
  scrollMargin,
  measureRef,
  children,
  height,
}: ShellProps) {
  return (
    <li
      className="stream-item"
      data-stream-item={kind}
      data-section={section}
      data-index={index}
      ref={measureRef}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        minHeight: height,
        transform: `translateY(${start - scrollMargin}px)`,
      }}
    >
      {children}
    </li>
  );
}

/** The title of a section that has no node yet. Read-only: the date is the
 *  identity, and nothing exists to rename. */
export const StreamPlaceholderTitle = memo(function StreamPlaceholderTitle({
  stream,
  section,
}: {
  stream: ViewStream;
  section: string;
}) {
  const title = stream.placeholderTitle(section);
  const badge = stream.badge(section);
  return (
    <h2 className="zoomed-title stream-title" data-placeholder="">
      <span className="row-body">
        {badge ? <span className="stream-badge">{badge}</span> : null}
        {/* iOS shortens an unchanged generated day title from this attribute;
            browsers leave the full title alone. */}
        <span
          className="zoomed-title-text stream-placeholder-text"
          data-day-heading={
            hasNativeHost() ? labDayHeading(section, title) : undefined
          }
        >
          {title}
        </span>
      </span>
    </h2>
  );
});

/**
 * The faint first line of an empty section. Typing in it starts the section:
 * The editor owns creation and retains drafts across rollback and windowing.
 */
export const StreamEntryLine = memo(function StreamEntryLine({
  entryKey,
  section,
  title,
  drafts,
  onWrite,
}: {
  entryKey: string;
  section: string;
  title: string;
  drafts: Map<string, string>;
  onWrite: (section: string, el: HTMLElement) => void;
}) {
  const restore = useCallback(
    (el: HTMLSpanElement | null) => {
      // Reattaching the ref must not reset a restored selection.
      const draft = drafts.get(section);
      if (el && draft && el.textContent !== draft) el.textContent = draft;
    },
    [drafts, section],
  );
  return (
    <div className="outline-row stream-entry">
      <span className="collapse-toggle touch-hitbox" aria-hidden="true" />
      <span className="bullet touch-hitbox" aria-hidden="true">
        <span className="bullet-dot" />
      </span>
      <span
        className="stream-entry-text"
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        role="textbox"
        ref={restore}
        aria-label={`Write something for ${title}`}
        data-placeholder="Write something…"
        data-stream-entry={section}
        data-entry-key={entryKey}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
        onPaste={(e) => {
          // Plain text only: the real row's paste pipeline takes over once the
          // section exists.
          e.preventDefault();
          const text = e.clipboardData.getData("text/plain").split("\n")[0];
          document.execCommand("insertText", false, text ?? "");
        }}
        onInput={(e) => {
          const text = e.currentTarget.textContent ?? "";
          drafts.set(section, text);
          if (text) onWrite(section, e.currentTarget);
        }}
      />
    </div>
  );
});

/** One line standing in for a run of empty sections. Expands on click. */
export function StreamFold({
  label,
  onExpand,
}: {
  label: string;
  onExpand: () => void;
}) {
  return (
    <ActionButton className="stream-fold" onClick={onExpand}>
      <span aria-hidden="true" className="stream-fold-mark">
        ···
      </span>
      <span>{label}</span>
    </ActionButton>
  );
}
