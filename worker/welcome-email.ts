/// <reference types="@cloudflare/workers-types" />

import { sendEmail, type EmailEnv } from "./email";

/** One welcome email from Cam per new verified account (ADR 0096). */
export interface WelcomeEnv extends EmailEnv {
  DB: D1Database;
  /** ISO launch time. Only accounts created at or after it get the welcome.
   *  Unset or unparsable = off, so existing accounts are never enrolled. */
  WELCOME_EMAIL_SINCE?: string;
}

export interface WelcomeUser {
  id: string;
  email: string;
  name?: string | null;
  emailVerified: boolean;
  createdAt: Date | string | number;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    return {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[char]!;
  });
}

function welcomeEmail(name: string | null | undefined, appUrl: string) {
  const first = name?.trim().split(/\s+/)[0] || "there";
  return {
    subject: "Thanks for trying Dotflowy",
    text: `Hi ${first},

Thank you for signing up for Dotflowy. I'm Cam, and I build it.

If you're not sure where to start, open Dotflowy and write three things on your mind today, one per line. Press Tab to tuck one under another. That's the whole idea: one list you can fold.

Open Dotflowy: ${appUrl}

If something feels confusing or missing, reply to this email. It comes to me, and I read every one.

Cam

You're getting this one-time note because you just created a Dotflowy account.`,
    html: `<div style="font-family: system-ui, -apple-system, sans-serif; max-width: 28rem; margin: 0 auto; padding: 24px; font-size: 14px; color: #222; line-height: 1.5;">
  <p>Hi ${escapeHtml(first)},</p>
  <p>Thank you for signing up for Dotflowy. I'm Cam, and I build it.</p>
  <p>If you're not sure where to start, open Dotflowy and write three things on your mind today, one per line. Press Tab to tuck one under another. That's the whole idea: one list you can fold.</p>
  <p style="margin: 24px 0;"><a href="${escapeHtml(appUrl)}" style="display: inline-block; background: #111; color: #fff; text-decoration: none; padding: 10px 16px; border-radius: 6px;">Open Dotflowy</a></p>
  <p>If something feels confusing or missing, reply to this email. It comes to me, and I read every one.</p>
  <p>Cam</p>
  <p style="font-size: 13px; color: #666;">You're getting this one-time note because you just created a Dotflowy account.</p>
</div>`,
  };
}

/**
 * Sends the welcome at most once. The `welcome_email` row is claimed before
 * the send and never retried, so a repeated hook or a crash after provider
 * acceptance cannot mail twice; a rare failed send stays unsent (ADR 0087's
 * rule for support replies). Never throws: callers park it on ctx.waitUntil.
 */
export async function sendWelcomeEmail(
  env: WelcomeEnv,
  user: WelcomeUser,
  appUrl: string,
): Promise<void> {
  const since = Date.parse(env.WELCOME_EMAIL_SINCE ?? "");
  if (Number.isNaN(since) || !user.emailVerified) return;
  if (new Date(user.createdAt).getTime() < since) return;
  try {
    const claim = await env.DB.prepare(
      "INSERT OR IGNORE INTO welcome_email (userId, attemptedAt) VALUES (?, ?)",
    )
      .bind(user.id, Date.now())
      .run();
    if (claim.meta.changes !== 1) return;
    const outcome = await sendEmail(env, {
      to: user.email,
      sender: "cam",
      ...welcomeEmail(user.name, appUrl),
    });
    if (outcome.status === "accepted")
      await env.DB.prepare(
        "UPDATE welcome_email SET messageId = ? WHERE userId = ?",
      )
        .bind(outcome.messageId, user.id)
        .run();
  } catch (error) {
    console.error(`Welcome email failed (user=${user.id})`, error);
  }
}
