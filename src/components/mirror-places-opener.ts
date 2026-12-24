let opener: ((instanceId: string) => void) | null = null;

export function setMirrorPlacesOpener(fn: typeof opener) {
  opener = fn;
}

/**
 * Open the "appears in N places" list for a mirrored node, from anywhere (the
 * mirror-count badge in a row or the zoomed title). Pass the clicked instance
 * so the list can distinguish it from other mirrors in the same location.
 */
export function openMirrorPlaces(instanceId: string) {
  opener?.(instanceId);
}
