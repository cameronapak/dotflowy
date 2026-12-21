// The source apps an agent can name when it creates nodes over MCP.
// One list for both sides of the wire: the Worker publishes it as the
// `sourceApp` enum and stamps the canonical spelling into `Node.origin`; the
// provenance plugin keys each app's logo off the same names, and its typed
// table makes a listed app without a logo a compile error.

export const SOURCE_APPS = [
  "Claude",
  "Claude Code",
  "ChatGPT",
  "Codex",
  "Dots",
  "Gemini",
  "Gemini CLI",
  "Grok",
  "Grok Bot",
  "Grok CLI",
  "Cursor",
  "GitHub Copilot",
  "Windsurf",
  "Zed",
  "Cline",
  "OpenCode",
  "OpenClaw",
  "Hermes Agent",
  "Goose",
  "Pi",
  "Warp",
  "Kody",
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

// Only direct, permission-controlled Amp threads. No share links, credentials,
// extra path segments, query strings or fragments. Never resolve a redirect.
const AMP_THREAD_URL =
  /^https:\/\/ampcode\.com\/threads\/T-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

// Only direct mailbox items. Preserve the supplied account and folder verbatim.
const GMAIL_THREAD_URL =
  /^https:\/\/mail\.google\.com\/mail\/u\/\d{1,3}\/#(?:inbox|all|sent|starred|important|archive)\/(?:[a-f0-9]{16}|[A-Za-z0-9_-]{20,128})$/;

export const NAMED_SOURCE_SERVICES = ["Amp", "Gmail"] as const;
export const SOURCE_SERVICES = [
  ...NAMED_SOURCE_SERVICES,
  "Web",
  "Obsidian",
  "Slack",
] as const;
export type SourceService = (typeof SOURCE_SERVICES)[number];
export type SourceFact = { service: SourceService; linked: boolean };

// Native schemes are command dispatchers. Match the entire action and parameter
// set so callbacks, writes and duplicate parameters can't ride along with a link.
function nativeSource(url: string): SourceService | undefined {
  const [, action, query] =
    /^(obsidian:\/\/open|slack:\/\/(?:channel|user|file))\?([a-z]+=[^&#]+(?:&[a-z]+=[^&#]+)?)$/.exec(
      url,
    ) ?? [];
  if (!query) return undefined;
  const params = new URLSearchParams(query);
  if (action === "obsidian://open") {
    const vault = params.get("vault");
    const file = params.get("file");
    if (!vault || params.size !== (file === null ? 1 : 2)) return undefined;
    if (vault.includes("/") || /%(?![a-f\d]{2})/i.test(query)) return undefined;
    for (const part of [vault, ...(file?.split("/") ?? [])]) {
      if (
        !part.trim() ||
        /^\.{1,2}$/.test(part.trim()) ||
        /[\\:\p{Cc}\p{Bidi_Control}\uFFFD]|%[a-f\d]{2}|&[^&]*=/iu.test(part)
      )
        return undefined;
    }
    return "Obsidian";
  }
  if (query.includes("%") || !/^T[A-Z0-9]+$/.test(params.get("team") ?? ""))
    return undefined;
  const id = params.get("id") ?? "";
  if (action === "slack://channel" && /^[CGD][A-Z0-9]+$/.test(id))
    return "Slack";
  if (action === "slack://user" && /^[UW][A-Z0-9]+$/.test(id)) return "Slack";
  if (action === "slack://file" && /^F[A-Z0-9]+$/.test(id)) return "Slack";
  return undefined;
}

export function serviceForUrl(url: string): SourceService | undefined {
  if (AMP_THREAD_URL.test(url)) return "Amp";
  if (GMAIL_THREAD_URL.test(url)) return "Gmail";
  // Reject ambiguous authorities and characters browsers silently strip or reinterpret.
  if (/[\s\\\p{Cc}\p{Bidi_Control}]/u.test(url)) return undefined;
  if (!/^https:\/\/[^/?#@%]+(?:[/?#]|$)/i.test(url)) return nativeSource(url);
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return undefined;
    // A malformed direct link or a lookalike must not fall through as a Web link.
    if (/(^|\.)(ampcode\.com|mail\.google\.com)(\.|$)/.test(parsed.hostname))
      return undefined;
    return "Web";
  } catch {
    return undefined;
  }
}

const byLowerName = new Map<string, SourceApp>(
  SOURCE_APPS.map((app) => [app.toLowerCase(), app]),
);

/** The listed app an origin names, matched case-insensitively after trimming,
 *  or null for an unlisted name. Also resolves legacy origins,
 *  which hold the OAuth client's registered name (often "Claude"). */
export function knownSourceApp(origin: string): SourceApp | null {
  return byLowerName.get(origin.trim().toLowerCase()) ?? null;
}

// Capture sources identify the connection, separately from AI authorship. The Worker stamps
// them only from the authenticated key's server-owned `captureSource`; MCP
// callers cannot claim them, and generic API keys stay unattributed.
const CAPTURE_SOURCES = [
  "Sandbar Stream",
  "Apple Shortcut",
  "Voicenotes",
] as const;

export type CaptureSource = (typeof CAPTURE_SOURCES)[number];

const captureValues = {
  "Sandbar Stream": "sandbar",
  "Apple Shortcut": "shortcut",
  Voicenotes: "voicenotes",
} satisfies Record<CaptureSource, string>;

/** Keep legacy client names quoted so they cannot add DQL terms or collide
 * with a listed app's short name (e.g. "Claude-Code" vs Claude Code). */
export function sourceValue(origin: string): string {
  const capture = knownCaptureSource(origin);
  if (capture) return captureValues[capture];
  const app = knownSourceApp(origin);
  if (app) return app.toLowerCase().replaceAll(" ", "-");
  return quotedSourceValue(origin);
}

// A saved query can predate an app's registration. Quoted names always
// refer to the original spelling, never a slug ("Grok-Bot" ≠ "Grok Bot").
export function quotedSourceValue(origin: string): string {
  const name = origin
    .trim()
    .toLowerCase()
    .replaceAll("%", "%25")
    .replaceAll('"', "%22");
  return `"${name}"`;
}

const captureByLowerName = new Map<string, CaptureSource>(
  CAPTURE_SOURCES.map((source) => [source.toLowerCase(), source]),
);

/** The external capture source an origin names, or null for an agent origin. */
export function knownCaptureSource(origin: string): CaptureSource | null {
  return captureByLowerName.get(origin.trim().toLowerCase()) ?? null;
}

export const sourcesByValue = new Map(
  [...CAPTURE_SOURCES, ...SOURCE_APPS].map((source) => [
    sourceValue(source),
    source,
  ]),
);

/** Find and MCP list each searchable creator once, in outline order. */
export function collectUsedSources(nodes: Iterable<{ origin: string | null }>) {
  const used = new Map<string, string>();
  for (const { origin } of nodes) {
    if (!origin?.trim()) continue;
    const value = sourceValue(origin);
    if (!used.has(value))
      used.set(value, sourcesByValue.get(value) ?? origin.trim());
  }
  return used;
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
  const capture = knownCaptureSource(origin);
  return capture === "Voicenotes" ? null : capture;
}

/** Whether a node's origin means an AI agent created it. */
export function isAgentOrigin(origin: string | null): boolean {
  return origin !== null && externalSource(origin) === null;
}
