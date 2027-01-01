import type { NativeViewComponents } from "@/host/native";

import { bibleViews } from "./bible";
import { colorViews } from "./colors";
import { dailyViews } from "./daily";
import { dataViews } from "./data";
import { datePickViews } from "./date-pick";
import { editorViews } from "./editor";
import { findViews } from "./find";
import { focusViews } from "./focus";
import { headerViews } from "./header";
import { imagesViews } from "./images";
import { linksViews } from "./links";
import { menusViews } from "./menus";
import { pilotViews } from "./pilots";
import { quickAddViews } from "./quick-add";
import { settingsViews } from "./settings";

// Not Partial: a name declared in src/ without a view here fails the typecheck.
// Each file's own `satisfies` catches the reverse, a view nobody declares.
export const views: NativeViewComponents = {
  ...pilotViews,
  ...dataViews,
  ...menusViews,
  ...findViews,
  ...headerViews,
  ...dailyViews,
  ...datePickViews,
  ...bibleViews,
  ...linksViews,
  ...colorViews,
  ...focusViews,
  ...imagesViews,
  ...settingsViews,
  ...quickAddViews,
  ...editorViews,
};
