import {
  Children,
  isValidElement,
  type ComponentType,
  type ReactNode,
} from "react";

import * as Icons from "@/lib/icons";

// The web's icon for an action decides its SF Symbol, so a new command gets the
// right one without a list of command names here.
const symbols = new Map<unknown, string>([
  [Icons.AlignLeftIcon, "text.alignleft"],
  [Icons.ArrowDownIcon, "arrow.down"],
  [Icons.ArrowUpIcon, "arrow.up"],
  [Icons.AttachmentIcon, "paperclip"],
  [Icons.BoldIcon, "bold"],
  [Icons.BookmarkIcon, "bookmark"],
  [Icons.CalendarIcon, "calendar"],
  [Icons.CalendarAddIcon, "calendar.badge.plus"],
  [Icons.CalendarArrowDownIcon, "calendar.badge.clock"],
  [Icons.CircleIcon, "circle"],
  [Icons.CircleCheckIcon, "checkmark.circle"],
  [Icons.ClockIcon, "clock.arrow.circlepath"],
  [Icons.CollapseIcon, "arrow.down.right.and.arrow.up.left"],
  [Icons.CopyIcon, "doc.on.doc"],
  [Icons.CopyPlusIcon, "plus.square.on.square"],
  [Icons.DownloadIcon, "square.and.arrow.down"],
  [Icons.EmbedIcon, "arrow.up.right.square"],
  [Icons.ExpandIcon, "arrow.up.left.and.arrow.down.right"],
  [Icons.FileIcon, "doc"],
  [Icons.FocusIcon, "lightbulb"],
  [Icons.ForwardIcon, "folder"],
  [Icons.GitForkIcon, "plus.square.on.square"],
  [Icons.HighlighterIcon, "highlighter"],
  [Icons.HomeIcon, "house"],
  [Icons.ImageIcon, "photo"],
  [Icons.IndentIcon, "increase.indent"],
  [Icons.InfoIcon, "info.circle"],
  [Icons.ItalicIcon, "italic"],
  [Icons.LinkIcon, "link"],
  [Icons.ListIcon, "list.bullet"],
  [Icons.LockIcon, "lock"],
  [Icons.MaximizeIcon, "plus.magnifyingglass"],
  [Icons.MoveIcon, "folder"],
  [Icons.MoveToBottomIcon, "arrow.down.to.line"],
  [Icons.MoveToTopIcon, "arrow.up.to.line"],
  [Icons.NumberedIcon, "list.number"],
  [Icons.OutdentIcon, "decrease.indent"],
  [Icons.PencilIcon, "pencil"],
  [Icons.PlayIcon, "play.rectangle"],
  [Icons.PlusIcon, "plus"],
  [Icons.RedoIcon, "arrow.uturn.forward"],
  [Icons.SearchIcon, "magnifyingglass"],
  [Icons.SelectIcon, "checklist"],
  [Icons.SettingsIcon, "gearshape"],
  [Icons.SpoilerIcon, "eye.slash"],
  [Icons.SquareCheckIcon, "checkmark.square"],
  [Icons.StopwatchIcon, "timer"],
  [Icons.StrikethroughIcon, "strikethrough"],
  [Icons.TagIcon, "tag"],
  [Icons.TextIcon, "textformat"],
  [Icons.TextQuoteIcon, "text.quote"],
  [Icons.TrashIcon, "trash"],
  [Icons.UnderlineIcon, "underline"],
  [Icons.UndoIcon, "arrow.uturn.backward"],
  [Icons.UnlinkIcon, "personalhotspot.slash"],
  [Icons.UnlockIcon, "lock.open"],
]);

export function symbolFor(icon: ComponentType<{ className?: string }>) {
  return symbols.get(icon);
}

/** The symbol for a menu row, from the icon among its children. */
export function symbolIn(children: ReactNode) {
  for (const child of Children.toArray(children)) {
    const symbol = isValidElement(child) && symbols.get(child.type);
    if (symbol) return symbol;
  }
  return undefined;
}
