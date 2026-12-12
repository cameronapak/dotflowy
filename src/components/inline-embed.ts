import { createContext } from "react";

// Only an inline editor omits the dock. The standalone app and fullscreen
// embeds share the normal responsive navigation.
export const InlineEmbed = createContext(false);
