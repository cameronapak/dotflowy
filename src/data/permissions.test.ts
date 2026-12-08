import { expect, test } from "bun:test";

import { permissionsFor, type Principal } from "./permissions";

const caller = (overrides: Partial<Principal>): Principal => ({
  plan: "free",
  admin: false,
  scope: "session",
  legacyLeaf: false,
  ...overrides,
});

// Expected values come from ADRs 0043, 0067, 0086, 0087, 0090, 0097, and 0098.
test.each([
  // Agent access is paid on every plan name that is paid, and only those.
  ["free agent", caller({}), "agent.use", undefined, false],
  ["pro agent", caller({ plan: "unlimited" }), "agent.use", undefined, true],
  [
    "founding agent",
    caller({ plan: "founding" }),
    "agent.use",
    undefined,
    true,
  ],
  // Feedback: bugs on every plan, ideas and questions paid.
  ["free bug", caller({}), "feedback.submit", { kind: "bug" }, true],
  ["free idea", caller({}), "feedback.submit", { kind: "idea" }, false],
  [
    "founding question",
    caller({ plan: "founding" }),
    "feedback.submit",
    { kind: "question" },
    true,
  ],
  // Themes: default for everyone, Leaf only for the legacy account on Free.
  ["free default theme", caller({}), "theme.save", { theme: "default" }, true],
  ["free leaf", caller({}), "theme.save", { theme: "leaf" }, false],
  [
    "legacy leaf",
    caller({ legacyLeaf: true }),
    "theme.save",
    { theme: "leaf" },
    true,
  ],
  [
    "legacy other theme",
    caller({ legacyLeaf: true }),
    "theme.save",
    { theme: "dusk" },
    false,
  ],
  [
    "pro custom theme",
    caller({ plan: "unlimited" }),
    "theme.save",
    { theme: "custom:abc" },
    true,
  ],
  // Key scopes: read keys cannot write, capture keys cannot read.
  [
    "read key write",
    caller({ scope: "read" }),
    "outline.write",
    undefined,
    false,
  ],
  ["read key read", caller({ scope: "read" }), "outline.read", undefined, true],
  [
    "capture key read",
    caller({ scope: "capture" }),
    "outline.read",
    undefined,
    false,
  ],
  [
    "capture key daily",
    caller({ scope: "capture" }),
    "capture.daily",
    undefined,
    true,
  ],
  [
    "read key daily",
    caller({ scope: "read" }),
    "capture.daily",
    undefined,
    false,
  ],
  [
    "write key daily",
    caller({ scope: "write" }),
    "capture.daily",
    undefined,
    true,
  ],
  // Only the signed-in editor changes locks, even on a paid write key.
  ["editor lock", caller({}), "outline.lock", undefined, true],
  [
    "pro write key lock",
    caller({ plan: "founding", scope: "write" }),
    "outline.lock",
    undefined,
    false,
  ],
  // Paid connections such as Sandbar Stream.
  [
    "free connect",
    caller({ scope: "capture" }),
    "capture.connect",
    undefined,
    false,
  ],
  [
    "pro connect",
    caller({ plan: "unlimited", scope: "capture" }),
    "capture.connect",
    undefined,
    true,
  ],
  // Admin: operator pages need a session; the inbox also opens to admin keys.
  ["admin session", caller({ admin: true }), "admin.access", undefined, true],
  [
    "admin write key pages",
    caller({ admin: true, scope: "write" }),
    "admin.access",
    undefined,
    false,
  ],
  [
    "admin read key inbox",
    caller({ admin: true, scope: "read" }),
    "admin.readFeedback",
    undefined,
    true,
  ],
  [
    "admin capture key inbox",
    caller({ admin: true, scope: "capture" }),
    "admin.readFeedback",
    undefined,
    false,
  ],
  // The share target captures from a signed-in session.
  ["session daily", caller({}), "capture.daily", undefined, true],
  ["free session connect", caller({}), "capture.connect", undefined, false],
  [
    "paid non-admin inbox",
    caller({ plan: "founding" }),
    "admin.readFeedback",
    undefined,
    false,
  ],
] as const)("%s", (_name, principal, path, data, expected) => {
  const can = permissionsFor(principal);
  // SAFETY: each row pairs a path with the entity data its definition requires.
  const args = (data === undefined ? [path] : [path, data]) as Parameters<
    typeof can
  >;
  expect(can(...args)).toBe(expected);
});
