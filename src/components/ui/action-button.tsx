import type { ComponentProps } from "react";

/** Native behavior for controls whose surface owns the hit target and appearance,
 * such as a bullet, a calendar day or a row in a picker. Never submit by default. */
export function ActionButton(props: ComponentProps<"button">) {
  return <button type="button" {...props} />;
}
