// Keep state, validation, and writes in the editor. Fail the lab build if an
// insertion point moves rather than quietly dropping a native action.
export function transform(code, path) {
  function replace(anchor, replacement) {
    const next = code.replace(anchor, replacement);
    if (next === code)
      throw new Error(`Missing data binding in ${path}: ${anchor}`);
    code = next;
  }
  function before(anchor, binding) {
    replace(anchor, `${binding}\n  $&`);
  }

  switch (path) {
    case "src/demo/outline.ts":
      replace(
        "This is the real app. Nothing you type is saved.",
        "This demo saves only on this iPhone. Use disposable notes.",
      );
      replace(
        "Tap ⌘ up top, type pancakes, and pick it.",
        "Tap Search, type pancakes, and pick it.",
      );
      replace("The home button brings you back.", "Tap Back to return.");
      replace(
        'key: "external-embeds", enabled: true',
        'key: "external-embeds", enabled: false',
      );
      return code;
    case "src/demo/backend.ts":
      // The lab has its own WebKit container. Keep this demo between launches
      // without changing the web demo's page-lifetime behavior.
      replace("if (!hasWindow()) return false;", "return deviceDemo;");
      before("export function isDemoBoot()", "let deviceDemo = false;");
      replace("  isolateStorage();", "  deviceDemo = true;");
      replace(
        "const seed = demoSeed();",
        `const key = 'dotflowy-device-demo-v1';
        const saved = localStorage.getItem(key);
        const seed = saved === null ? demoSeed() : JSON.parse(saved);`,
      );
      before(
        "let seq = 0;",
        `function persist() {
        try {
          localStorage.setItem(key, JSON.stringify({nodes: [...store.values()],
            kv: Object.fromEntries(Array.from(kv, ([name, rows]) =>
              [name, Array.from(rows, ([key,value]) => ({key,value}))]))}));
        } catch (error) {
          window.alert('This device could not save the demo. Export OPML before closing.');
          throw error;
        }
      }`,
      );
      before("seq += 1;", "persist();");
      replace(
        "return handle(request, url);",
        `const response = await handle(request, url);
        if (url.pathname === '/api/kv' && request.method !== 'GET' && response.ok) persist();
        return response;`,
      );
      replace(
        "url.origin !== window.location.origin",
        'url.protocol !== "file:"',
      );
      replace(
        'new URL(this.url).pathname !== "/api/sync"',
        '!this.url.split("?")[0].endsWith("/api/sync")',
      );
      return code;
    default:
      return code;
  }
}
