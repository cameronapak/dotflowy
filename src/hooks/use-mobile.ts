import { useSyncExternalStore } from "react";

const MOBILE_BREAKPOINT = 768;

function subscribe(onStoreChange: () => void) {
  const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
  mql.addEventListener("change", onStoreChange);
  return () => mql.removeEventListener("change", onStoreChange);
}

function getSnapshot() {
  return window.innerWidth < MOBILE_BREAKPOINT;
}

function getServerSnapshot() {
  return false;
}

export function useIsMobile() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

// A sideways phone crosses the desktop width breakpoint but has even less
// room for a caret-anchored menu once the keyboard opens.
const suggestions = `(max-width: ${MOBILE_BREAKPOINT - 1}px), (pointer: coarse) and (max-height: 500px)`;

function subscribeSuggestions(onChange: () => void) {
  const media = window.matchMedia(suggestions);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function useCompactSuggestions() {
  return useSyncExternalStore(
    subscribeSuggestions,
    () => window.matchMedia(suggestions).matches,
    getServerSnapshot,
  );
}
