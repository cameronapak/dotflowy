/**
 * Unit tests for the Worker auth/identity gates (ticket #232). These are the
 * security-critical decisions e2e can't reach (the mock intercepts /api/auth),
 * so this is their only coverage. See worker/identity.ts.
 */

import { expect, test } from "bun:test";

import {
  isAdminSession,
  isPlausibleEmail,
  isRecoveryOrigin,
  isSignupOpen,
  recoveryMode,
  resolveUserId,
} from "./identity";

const session = (id: string, email: string) => ({ user: { id, email } });

test("a delivery pause applies to everyone, including the original pilot", () => {
  const pilot = { NODE_HISTORY_USER_ID: "owner", LOCAL_TEXT_USER_ID: "owner" };
  for (const account of ["owner", "other"]) {
    expect(recoveryMode({ ...pilot, RECOVERY_MODE: "all" }, account)).toBe(
      "active",
    );
    expect(recoveryMode({ ...pilot, RECOVERY_MODE: "paused" }, account)).toBe(
      "paused",
    );
    expect(recoveryMode({ ...pilot, RECOVERY_MODE: "ALL" }, account)).toBe(
      "off",
    );
  }
});

test("recovery requires a pinned HTTPS origin except for local proxies", () => {
  const app = "https://app.example.test";
  expect(isRecoveryOrigin(app, app)).toBe(true);
  expect(isRecoveryOrigin(app)).toBe(false);
  expect(isRecoveryOrigin(`${app}.example.org`, app)).toBe(false);
  expect(isRecoveryOrigin(`${app}:8443`, app)).toBe(false);
  expect(isRecoveryOrigin("http://app.test", "http://app.test")).toBe(false);
  expect(isRecoveryOrigin("http://localhost", app)).toBe(false);
  expect(
    isRecoveryOrigin("http://127.0.0.1:8787", "http://localhost:3000"),
  ).toBe(true);
});

test("resolveUserId keys each user's DO by user.id and bridges ONLY the exact OWNER_USER_ID to 'default'", () => {
  expect(resolveUserId("user_abc", {})).toBe("user_abc");
  expect(resolveUserId("user_abc", { OWNER_USER_ID: "user_owner" })).toBe(
    "user_abc",
  );
  expect(resolveUserId("user_owner", { OWNER_USER_ID: "user_owner" })).toBe(
    "default",
  );
  // A near-miss must not bridge: no prefix or substring matching.
  expect(resolveUserId("user_owner2", { OWNER_USER_ID: "user_owner" })).toBe(
    "user_owner2",
  );
  // Unset or empty OWNER_USER_ID never bridges.
  expect(resolveUserId("default", {})).toBe("default");
  expect(resolveUserId("user_x", { OWNER_USER_ID: "" })).toBe("user_x");
});

test("isAdminSession fails closed with no session or no allowlist", () => {
  expect(isAdminSession(null, { ADMIN_USER_IDS: "user_a" })).toBe(false);
  expect(isAdminSession(null, { ADMIN_EMAILS: "a@b.com" })).toBe(false);
  const user = session("user_a", "a@b.com");
  expect(isAdminSession(user, {})).toBe(false);
  expect(isAdminSession(user, { ADMIN_USER_IDS: "", ADMIN_EMAILS: "" })).toBe(
    false,
  );
  expect(isAdminSession(user, { ADMIN_USER_IDS: "   " })).toBe(false);
});

test("isAdminSession pins to the exact, case-sensitive user.id when ADMIN_USER_IDS is set, ignoring ADMIN_EMAILS", () => {
  const env = { ADMIN_USER_IDS: "user_a, user_b" };
  expect(isAdminSession(session("user_a", "a@b.com"), env)).toBe(true);
  expect(isAdminSession(session("user_b", "anything@x.com"), env)).toBe(true);
  expect(isAdminSession(session("user_c", "a@b.com"), env)).toBe(false);
  expect(isAdminSession(session("USER_A", "a@b.com"), env)).toBe(false);
  // Register-first fix: an email on the still-set email allowlist does not make
  // a non-listed user.id admin.
  const both = { ADMIN_USER_IDS: "user_a", ADMIN_EMAILS: "attacker@b.com" };
  expect(isAdminSession(session("user_evil", "attacker@b.com"), both)).toBe(
    false,
  );
  expect(isAdminSession(session("user_a", "attacker@b.com"), both)).toBe(true);
});

test("isAdminSession falls back to a trimmed, case-insensitive email match when only ADMIN_EMAILS is set", () => {
  const env = { ADMIN_EMAILS: "Admin@Dotflowy.com , other@x.com" };
  expect(isAdminSession(session("user_a", "admin@dotflowy.com"), env)).toBe(
    true,
  );
  expect(isAdminSession(session("user_b", "ADMIN@DOTFLOWY.COM"), env)).toBe(
    true,
  );
  expect(isAdminSession(session("user_c", "other@x.com"), env)).toBe(true);
  expect(isAdminSession(session("user_a", "nope@x.com"), env)).toBe(false);
});

test.each([
  ["a@b.com", true],
  ["first.last+tag@sub.example.co", true],
  ["", false],
  ["no-at-sign", false],
  ["a@b", false], // no dot in domain
  ["a @b.com", false], // whitespace
  ["a@b.com ", false], // trailing space
  [`${"a".repeat(250)}@b.com`, false], // over 254 chars
])("isPlausibleEmail(%p) is %p", (email, ok) => {
  expect(isPlausibleEmail(email)).toBe(ok);
});

test("isSignupOpen opens ONLY on the exact string 'true' and fails closed otherwise", () => {
  expect(isSignupOpen({ SIGNUP_OPEN: "true" })).toBe(true);
  expect(isSignupOpen({})).toBe(false);
  for (const value of ["", "TRUE", "True", "1", "yes", " true "])
    expect(isSignupOpen({ SIGNUP_OPEN: value })).toBe(false);
});
