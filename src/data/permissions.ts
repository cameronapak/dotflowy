// The one table of who may do what (ADR 0100). Pure and binding-free, like
// spoiler.ts, so the Worker enforces and the client hints from the same rules
// (the client builds its checker with membershipPermissions).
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

/** What the credential plus the admin role allow, with no plan lookup. Admin
 *  surfaces check this so they never depend on billing storage. */
export type RoleDefinition = {
  /** `access`: operator pages (restore, backups, announce, rewards, the inbox
   *  UI), browser session only. `readFeedback`: the feedback inbox, also over
   *  an admin's MCP token or Read-only/Read and write key. */
  admin: ["access", "readFeedback"];
};

export type PermissionDefinition = ScopeDefinition &
  RoleDefinition & {
    /** Outline tools over MCP, the CLI, and WebMCP. A paid capability. */
    agent: ["use"];
    /** `daily` appends to a daily note (`/api/capture`, Apple Shortcut);
     *  `connect` manages or receives a paid external connection such as Sandbar
     *  Stream (ADR 0097). */
    capture: ["daily", "connect"];
    theme: [{ name: "save"; type: { theme: string }; required: true }];
    feedback: [
      { name: "submit"; type: { kind: FeedbackKind }; required: true },
    ];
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

const roleRules = (admin: boolean, scope: CallerScope) => ({
  access: admin && scope === "session",
  readFeedback: admin && scope !== "capture",
});

export function rulesFor(principal: Principal) {
  const paid = isPaidPlan(principal.plan);
  const { scope } = principal;
  return {
    agent: { use: paid },
    outline: outlineRules(scope),
    capture: {
      // A session captures through the share target (/api/share).
      daily: scope !== "read",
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
    },
    admin: roleRules(principal.admin, scope),
  };
}

/** A stateless checker for one caller: `can("feedback.submit", { kind })`. */
export const permissionsFor = (principal: Principal) =>
  createCheck<PermissionDefinition>(rulesFor(principal));

export type Can = ReturnType<typeof permissionsFor>;

/** The client's copy of the table, built from the server's /api/membership
 *  answer. A display hint only: the Worker enforces. Null until membership is
 *  ready, so nothing is locked or offered while loading or after an error.
 *  Admin hints come from AdminAccessProvider, so admin is false here. */
export const membershipPermissions = (membership: {
  state: "loading" | "error" | "ready";
  plan: PlanName | null;
  legacyLeaf: boolean;
}): Can | null =>
  membership.state === "ready" && membership.plan !== null
    ? permissionsFor({
        plan: membership.plan,
        admin: false,
        scope: "session",
        legacyLeaf: membership.legacyLeaf,
      })
    : null;
export type PermissionPath = RulesPaths<PermissionDefinition>;

/** Credential-only checks for hot paths that must not read the account, such
 *  as the editor's field writes. Agrees with `permissionsFor` by construction. */
export const scopePermissionsFor = (scope: CallerScope) =>
  createCheck<ScopeDefinition>({ outline: outlineRules(scope) });
export type ScopeCan = ReturnType<typeof scopePermissionsFor>;

/** Role checks without a plan lookup, for admin surfaces. Agrees with
 *  `permissionsFor` by construction. */
export const rolePermissionsFor = (admin: boolean, scope: CallerScope) =>
  createCheck<RoleDefinition>({ admin: roleRules(admin, scope) });
export type RoleCan = ReturnType<typeof rolePermissionsFor>;
