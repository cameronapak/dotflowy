// Applied to the web sources only in the Expo bundle. Fail at build time if
// a registration point disappears rather than silently losing a native button.
export function transform(code, path) {
  function replace(anchor, replacement) {
    const next = code.replace(anchor, replacement);
    if (next === code)
      throw new Error(`Missing navigation binding in ${path}: ${anchor}`);
    code = next;
  }

  switch (path) {
    // The native toolbar still needs the mobile Search, breadcrumb and menu
    // registrations when the unfolded screen crosses the web breakpoint.
    case "src/components/Header.tsx":
      replace("const mobile = useIsMobile();", "const mobile = true;");
      return code;
    case "src/components/OutlineEditor.tsx":
      // Forced mobile stays until the mobile-layout package.
      replace("const isMobile = useIsMobile();", "const isMobile = true;");
      return code;

    case "src/components/ui/responsive-menu.tsx":
      // Forced mobile stays until the mobile-layout package.
      replace("const mobile = useIsMobile();", "const mobile = true;");
      break;

    default:
      return code;
  }
  return `import {useSurface, useChrome} from "virtual:lab";\n` + code;
}
