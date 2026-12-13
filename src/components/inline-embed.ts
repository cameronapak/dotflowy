import { createContext } from "react";

// Only a narrow inline editor omits Today. The standalone app and fullscreen
// embeds share the normal responsive navigation.
export const InlineEmbed = createContext(false);
