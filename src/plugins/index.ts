// The plugin registry. ONE explicit, ordered, greppable array --
// not import.meta.glob auto-discovery. Adding a plugin = add a folder under
// src/plugins/<name>/ and one line here. Array order is the tiebreak when two
// tokens share a precedence, and the order slash commands / keymaps concatenate.
// Dogfooded: code/links/tags are themselves entries, built on the same
// public API, so the core can't grow feature-specific branches.

import type { EditorFeature } from "../data/editor-features";
import type { PluginDef } from "./types";

import { embedded } from "../data/outline-api";
import code from "./code";
import daily from "./daily";
import embeds from "./embeds";
import emphasis from "./emphasis";
import focus from "./focus";
import highlight from "./highlight";
import images from "./images";
import links from "./links";
import nodeLinks from "./node-links";
import presentation from "./presentation";
import provenance from "./provenance";
import quote from "./quote";
import routeBible from "./route-bible";
import scribble from "./scribble";
import spoiler from "./spoiler";
import tags from "./tags";
import todos from "./todos";

// `provenance` leads: it only contributes a Seam F slot, and
// as the first entry its origin mark renders leftmost — right after the bullet
// dot, ahead of the todos checkbox / daily badge. No tokens/keymap/commands, so
// its array position has no precedence side effects.
export const plugins: PluginDef[] = [
  todos,
  provenance,
  code,
  links,
  embeds,
  nodeLinks,
  routeBible,
  tags,
  emphasis,
  highlight,
  spoiler,
  quote,
  daily,
  scribble,
  presentation,
  // Focus requires a full browser account and can open a PiP window.
  ...(embedded ? [] : [focus, images]),
];

// Only these reviewed plugins have optional editor conveniences.
// The registry projects their seams generically; protection is never optional.
export const editorFeaturePlugins = new Map<PluginDef, EditorFeature>([
  [routeBible, "bible"],
  [daily, "daily"],
  [embeds, "embeds"],
  [focus, "focusSessions"],
]);
