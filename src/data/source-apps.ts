// The source apps an agent can name when it creates nodes over MCP (ADR 0081).
// One list for both sides of the wire: the Worker publishes it as the
// `sourceApp` enum and stamps the canonical spelling into `Node.origin`; the
// provenance plugin keys each app's logo off the same names, and its typed
// table makes a listed app without a logo a compile error.

export const SOURCE_APPS = [
  "Claude",
  "Claude Code",
  "ChatGPT",
  "Codex",
  "Gemini",
  "Gemini CLI",
  "Grok",
  "Cursor",
  "GitHub Copilot",
  "Windsurf",
  "Zed",
  "Cline",
  "OpenCode",
  "Amp",
  "Devin",
  "Poke",
  "Muse",
  "Muse Code",
  "Perplexity",
  "Raycast",
  "Le Chat",
  "Dotflowy CLI",
] as const;

export type SourceApp = (typeof SOURCE_APPS)[number];

const byLowerName = new Map<string, SourceApp>(
  SOURCE_APPS.map((app) => [app.toLowerCase(), app]),
);

/** The listed app an origin names, matched case-insensitively after trimming,
 *  or null for an unlisted name. Also resolves origins stamped before ADR 0081,
 *  which hold the OAuth client's registered name (often "Claude"). */
export function knownSourceApp(origin: string): SourceApp | null {
  return byLowerName.get(origin.trim().toLowerCase()) ?? null;
}

// External capture sources (ADR 0097): non-AI senders that append the person's
// own words, such as a voice capture or a share-sheet Shortcut. Externally
// sourced is not AI-created, so these origins get a "Sent from" mark that
// ignores the AI icon preference and stay out of `is:agent`, like the CLI below. The Worker stamps
// them only from the authenticated key's server-owned `captureSource`; MCP
// callers cannot claim them, and generic API keys stay unattributed.
export const CAPTURE_SOURCES = ["Sandbar Stream", "Apple Shortcut"] as const;

export type CaptureSource = (typeof CAPTURE_SOURCES)[number];

const captureByLowerName = new Map<string, CaptureSource>(
  CAPTURE_SOURCES.map((source) => [source.toLowerCase(), source]),
);

/** The external capture source an origin names, or null for an agent origin. */
export function knownCaptureSource(origin: string): CaptureSource | null {
  return captureByLowerName.get(origin.trim().toLowerCase()) ?? null;
}

// Listed source apps that are tools a person runs, not AI apps. The CLI sends
// "Dotflowy CLI" by default; an agent driving it names its own app with
// `--source-app`, so CLI use alone never implies AI authorship.
const TOOL_SOURCE_APPS: ReadonlySet<SourceApp> = new Set(["Dotflowy CLI"]);

/** The non-AI source an origin names: an external capture source or a tool
 *  such as the CLI. Null for an AI app, listed or not. */
export function externalSource(origin: string): string | null {
  const app = knownSourceApp(origin);
  if (app && TOOL_SOURCE_APPS.has(app)) return app;
  return knownCaptureSource(origin);
}

/** Whether a node's origin means an AI agent created it. */
export function isAgentOrigin(origin: string | null): boolean {
  return origin !== null && externalSource(origin) === null;
}
