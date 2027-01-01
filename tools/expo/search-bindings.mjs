// Nothing under src is rewritten for search now that W11 moved the last case
// into web source. build.mjs still calls this transform until the empty
// bindings files are deleted.
export function transform(code) {
  return code;
}
