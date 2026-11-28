---
status: accepted
---

# Welcome email from Cam

New users heard nothing personal from Dotflowy. Email signups got only "Confirm
your Dotflowy email," and Google signups, verified by Google, got no email at
all. Cam approved one welcome email on November 28, 2026.

## Decisions

1. **One email, then nothing.** A short thank-you from Cam with one first step
   and an invitation to reply. A day-3 check-in, an unsubscribe route, and any
   cron step are deferred until Cam decides after reading the replies.
2. **Transactional only.** Cloudflare Email Service allows only transactional
   mail, and Dotflowy has no other sender. The welcome has no offers, pricing,
   or feature promotion. No marketing email is sent.
3. **From `Cam <cam@dotflowy.com>`.** Email Routing forwards that address to
   Cam's personal inbox, and Gmail sends replies through Cloudflare SMTP, so
   replies reach a person. The address is pinned in `worker/email.ts` and in
   the binding's `allowed_sender_addresses`.
4. **New accounts only, behind a launch time.** `WELCOME_EMAIL_SINCE` is an ISO
   time compared with `user.createdAt`. Unset or unparsable means off. Existing
   accounts and the waitlist are never enrolled.
5. **Two Better Auth triggers, one function.** Email signups send from
   `emailVerification.afterEmailVerification`. Google signups send from
   `databaseHooks.user.create.after` when `emailVerified` is true, because they
   never pass through verification. Both call `sendWelcomeEmail` on
   `ctx.waitUntil`.
6. **At most once, never retried.** `welcome_email` has one row per user,
   claimed with `INSERT OR IGNORE` before the send. `messageId` is stored only
   after provider acceptance. A repeated hook, a double-clicked link, or a crash
   after acceptance cannot mail twice. A rare failed send stays unsent, as ADR
   0087 decided for support replies. The row is deleted with the account.
7. **No tracking.** No images, pixels, or tracked links. Success is read from
   replies, per the privacy policy's promise that nothing watches how you use
   the app.
