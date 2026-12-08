// The one table of who may do what (ADR 0100). Pure and binding-free, like
// spoiler.ts, so the Worker enforces and the client hints from the same rules.
//
// A check answers a yes/no question about the CALLER: their plan, admin role,
// and credential scope. Facts that are not yes/no about the caller stay where
// they live: lock validation (worker/lock-policy.ts), the node ceiling
// (worker/plan.ts), spoiler redaction (src/data/spoiler.ts), and key
// authentication (worker/capture-keys.ts).
//
// The Worker is the only enforcement. A client check shows or hides a control.
// Build a fresh checker per request with `permissionsFor`; never keep caller
// rules in module state, because one Worker isolate serves many users at once.
import { createCheck, type RulesPaths } from "permix";

import type { FeedbackKind } from "./feedback";
import type { PlanName } from "./plans";

/** What the credential alone allows, with no account lookup. `write` is the
 *  credential's write scope for any change, including sending feedback; `lock`
 *  is the human editor's right to create or remove node locks (ADR 0067). */
export type ScopeDefinition = {
  outline: ["read", "write", "lock"];
};

export type PermissionDefinition = ScopeDefinition & {
  /** Outline tools over MCP, the CLI, and WebMCP. A paid capability. */
  agent: ["use"];
  /** `daily` appends to a daily note (`/api/capture`, Apple Shortcut);
   *  `connect` manages or receives a paid external connection such as Sandbar
   *  Stream (ADR 0097). */
  capture: ["daily", "connect"];
  theme: [{ name: "save"; type: { theme: string }; required: true }];
  feedback: [
    { name: "submit"; type: { kind: FeedbackKind }; required: true },
    "readInbox",
  ];
  /** Operator surfaces: restore, backups, announce, rewards, the inbox UI. */
  admin: ["access"];
};

/** How the caller reached the Worker. `session` is the signed-in browser;
 *  `capture`, `read`, and `write` are API-key presets (ADR 0086), and OAuth
 *  MCP tokens carry `write`. */
export type CallerScope = "session" | "capture" | "read" | "write";

/** Server-owned facts about a caller. Never accept these from a client. */
export interface Principal {
  plan: PlanName;
  admin: boolean;
  scope: CallerScope;
  /** The one account allowed to keep the Leaf theme on Free. */
  legacyLeaf: boolean;
}

/** The single definition of a paid plan. Every gate reads this, so a new plan
 *  name cannot be paid at one site and free at another. */
export const isPaidPlan = (plan: PlanName) =>
  plan === "unlimited" || plan === "founding";

const outlineRules = (scope: CallerScope) => ({
  read: scope !== "capture",
  write: scope === "session" || scope === "write",
  lock: scope === "session",
});

export function rulesFor(principal: Principal) {
  const paid = isPaidPlan(principal.plan);
  const { scope } = principal;
  return {
    agent: { use: paid },
    outline: outlineRules(scope),
    capture: {
      daily: scope === "capture" || scope === "write",
      connect: paid,
    },
    theme: {
      save: ({ theme }: { theme: string }) =>
        theme === "default" ||
        paid ||
        (principal.legacyLeaf && theme === "leaf"),
    },
    feedback: {
      submit: ({ kind }: { kind: FeedbackKind }) => kind === "bug" || paid,
      readInbox: principal.admin && scope !== "capture",
    },
    admin: { access: principal.admin && scope === "session" },
  };
}

/** A stateless checker for one caller: `can("feedback.submit", { kind })`. */
export const permissionsFor = (principal: Principal) =>
  createCheck<PermissionDefinition>(rulesFor(principal));

export type Can = ReturnType<typeof permissionsFor>;
export type PermissionPath = RulesPaths<PermissionDefinition>;

/** Credential-only checks for hot paths that must not read the account, such
 *  as the editor's field writes. Agrees with `permissionsFor` by construction. */
export const scopePermissionsFor = (scope: CallerScope) =>
  createCheck<ScopeDefinition>({ outline: outlineRules(scope) });
export type ScopeCan = ReturnType<typeof scopePermissionsFor>;
