# Dotflowy Privacy Policy

**Effective date:** July 11, 2026 · **Last updated:** December 22, 2026

Dotflowy is operated by **FAITH TOOLS SOFTWARE SOLUTIONS, LLC**, an Oklahoma limited liability company. This policy says exactly what data we handle, where it lives, who can see it, and what we will never do with it. We'd rather over-disclose than hide anything.

**The short version:**

- Your notes live in your own isolated database, encrypted at rest and in transit.
- No analytics, no ads, no trackers. We never sell your data or use it to train AI models.
- Your notes are isolated from **other users** — but they are not end-to-end encrypted, so we're not going to pretend we couldn't access them. We don't, outside the narrow cases listed below.
- You can export everything anytime, and delete your account yourself, in the app.

## What we collect

**Account data.** Your email address and a hashed password (we can't read your password). If you sign in with Google, we receive your name, email address, and profile picture from Google instead. We store Google access and refresh tokens encrypted and don't keep Google ID tokens. If you signed up with an invite code while signups were invite-only, we keep a record of it. After you sign up and your email is confirmed, we send you one welcome email from Cam. We don't track whether you open it or click its links. If you reply, your message goes to Cam's inbox, which Google hosts.

**Your notes.** We store your outline to display it, sync your edits across devices and help you recover earlier versions.

**Images.** Your browser may resize and compress JPEGs and PNGs before upload. When it does, we receive and store only the optimized copy. Compression can remove metadata, but images may still contain location and camera information. We store images in private Cloudflare R2 storage. Only your signed-in account can download them through the app. Agents and embedded outlines can see the reference and alt text in your notes, but cannot fetch the image through their connections. Individual downloads and the Markdown ZIP in Settings → Data include the images as stored.

**Billing data.** Handled by Stripe. We store your subscription status and plan; Stripe holds your card details. We never see your card number.

**Feedback.** If you send a bug report, idea, or question in the app or through a connected agent or CLI, we store the text you choose to send, its type, app version, time, account ID, and plan at submission in a private Cloudflare D1 inbox for support and product decisions. Browser information and a broad page category are optional in the app. We do not automatically attach outline text, screenshots, full URLs, or node identifiers. You can view the text, type, reference, and submission time of your own reports through a connected agent or CLI. Other users cannot access your reports. Authorized administrators can review reports, track completion, and add internal support comments, which stay in the private inbox and are removed with the report. We use your account email to send an automatic receipt, identify your report in an owner notification, and contact you about your feedback from a Dotflowy support address. Automatic receipts and owner notifications include a reference, not your feedback text or technical details. If an administrator emails you from the inbox, we keep the recipient address, message, time and send status privately with the report; internal comments are never included in those emails. Replies to our support address arrive by email and do not sync into the in-app inbox. Reports and their reply history remain until you delete your account or ask us to remove them; emails may remain in their recipients' mailboxes. Public GitHub ideas are separate and follow GitHub's policies.

**Thank-you rewards.** To issue and deliver rewards, maintain their history, and prevent misuse, we store a code hash and partial label, the issuing administrator, a private reason or issue reference, creation and claim-deadline dates, redemption time and account, delivery status, access dates, and any related subscription identifiers and billing dates. A reason or reference may include information from public GitHub feedback. We also keep account-linked redemption-attempt counts and timing to limit abuse. Reward records live in Cloudflare D1 and are available only to authorized administrators and, for your own reward status and dates, to you. Internal reasons are not shown to recipients. For an existing subscription, Stripe processes the related subscription change and reward identifier; we do not send Stripe the internal reason or full reward code.

**Waitlist.** We no longer run a waitlist. If you joined it before signups opened, we keep the email you submitted only to tell you Dotflowy is open.

**Operational logs.** Cloudflare, our hosting provider, processes every request and may transiently log IP addresses and request metadata for security and operations. We count reconnections and failed sync requests by outcome, without adding your writing, account ID or bullet IDs to those counts. We don't build profiles from logs.

**What we don't collect:** no third-party analytics, no advertising trackers, no session recording, no fingerprinting. Nothing watches how you use the app. If we ever add analytics — even a privacy-respecting kind — we'll update this policy first, and it will say so plainly.

## Where your data lives

Your outline is stored in a **per-user database** (a Cloudflare Durable Object with its own SQLite database) — one per account, keyed to your account alone. Account, waitlist, and subscription records live in Cloudflare D1. Cloudflare encrypts this data at rest and all traffic is encrypted in transit (TLS).

**On your device.** Dotflowy automatically saves pending edits, recovery drafts and the information needed to check for conflicting changes in your browser when storage is available.

When you open the installed app online and signed in, Dotflowy also saves a copy of your outline for offline use by default. Opening Dotflowy in a regular browser tab doesn't turn this on. The app and browser may share storage. Anyone using the same unlocked browser profile can read the copy without signing in. On a shared device, turn off **Settings → Account → Open offline in this browser**. Dotflowy remembers that choice in this profile.

Turning off offline access removes the outline copy while keeping pending edits. Signing out clears local recovery data for that account in that browser after you review any unsynced work. An expired session can leave drafts on the device until you sign back in. Clearing browser data can erase unsynced edits. We can't remotely clear a disconnected device.

## Who can see your notes — the honest part

Per-user isolation means **other users can never reach your data**: every request is authenticated and routed only to your own database.

It does **not** mean we can't. Your notes are not end-to-end encrypted — the service has to read them to sync, search, and render them. So the truthful claim is: **we can technically access your data, and we don't**, except when:

- you explicitly ask us to (e.g., support or a data-recovery request);
- we're legally required to;
- it's strictly necessary to debug a fault affecting your account, in the narrowest scope that fixes it.

Any privacy policy that tells you the operator of a synced, non-E2E-encrypted notes app "cannot" access your data is lying to you. We won't.

## Third parties we use

We share data with exactly these processors, for exactly these purposes:

- **Cloudflare** — hosts everything: the app, your outline database, account records, and transactional email delivery (e.g., password resets and a welcome email).
- **Stripe** — payment processing and subscription state.
- **Google** — only if you use Google sign-in (we receive your basic profile) or reply to Cam's welcome email (Google hosts his inbox), and one small thing worth disclosing: when a note contains a web link, **your browser** loads that site's icon from Google's favicon service, so Google sees the link's domain (not the full URL, and never your note's content).
- **YouTube, Vimeo, Spotify, and X** — only when an embed is shown: after you turn on **Load external embeds automatically** in Settings, or when you open one in the live demo on dotflowy.com. **Your browser** then loads the player straight from that provider, which sees your IP address and may set its own cookies or track you under its own privacy policy. To find the player for a YouTube, Vimeo, or Spotify link, our server asks that provider about the link's URL; X posts load entirely in your browser. Turning the setting off stops embeds from loading.
- **Sentry** — error reporting. When something crashes, we send Sentry the technical details of the error so we can fix it; we scrub personal data and request contents first, so **your note text never rides an error report**.

Two more behaviors in the spirit of full disclosure:

- **Link previews.** When you paste a URL, our server fetches that page once to grab its title. Fetched titles are cached for up to 24 hours and that cache is shared across users — it holds only the public page title, keyed by the URL.
- **AI agents (MCP).** No agent can touch your outline unless **you** authorize it via OAuth or give it a personal API key. OAuth gives full-outline read and write access; API keys can limit access to read-only. Revoke OAuth access in Settings → Connections → Authorized apps, or revoke a personal key under API keys. Revocation blocks new requests, not work already authorized or data already sent to the connected provider. Text you mark as a spoiler (`||like this||`) is redacted from what agents read — that's context hygiene to keep flagged text out of an AI's view, **not** a security boundary (an agent you've authorized acts with your keys).

We never sell your data, share it for advertising, or use it to train AI models. There are no other recipients.

## Cookies

We set one cookie: your login session. We set no tracking cookies. Mode and view settings are stored locally in your browser. Your color theme is an account preference synced across devices, with a local copy to avoid a flash on page load. Free theme previews stay in memory and are not saved.

Embedded media is the exception we don't control: when a YouTube, Vimeo, Spotify, or X embed loads, that provider may set its own cookies. You only get them if you turn on external embeds, or if you open an embed in the live demo.

## The live demo

The live demo on dotflowy.com runs the real app entirely in your browser. You don't sign in, nothing you type is sent to us or saved, and it's gone when you leave or reset it. The demo's sample outline includes embeds, so opening them loads those providers as described above.

## Data durability

Your outline database has an automatic **30-day point-in-time recovery window** — if something is accidentally lost, we can restore it to any point in the last 30 days. We also keep daily outline backups on a 30-day expiration policy. We do our best, but no system is loss-proof, so export is always one click away: your full outline in OPML or Markdown, free, on every plan.

## Deletion and retention

**Version history.** We keep changes to bullets, including deleted text, for 30 days in your outline database. After that, they expire and are scheduled for removal. You can compare and restore earlier text on eligible plain bullets. Restoring creates a new edit. History is separate from your outline exports and daily backups.

After we detect that the last reference to an image is gone, we keep the stored image for recovery for 30 days, then delete it during the next successful daily cleanup. This also covers uploads interrupted before the note was saved. You can restore a removed image to Home or delete it permanently in Settings → Data. Permanent deletion leaves a missing image if you later restore an old note. Deleting your account removes all your images, including those awaiting cleanup.

You can **delete your account yourself, in the app**. Deletion removes your account record, your entire outline, and its daily backups. Deleted outline data can persist in the point-in-time recovery window for up to 30 days. To be removed from the waitlist, email us and we'll delete your address.

**Reward history.** We retain reward history indefinitely to keep a record of thank-you gifts and their delivery; code expiry or revocation does not automatically delete it. Deleting your account removes reward records linked to that account from our application database. Reward records linked to an in-app feedback report are also removed if that report is deleted. Unclaimed standalone codes and their internal reasons are not linked to a recipient account and remain in our history, including after they expire or are revoked. Contact us about personal information in these records or to exercise the rights described below. Stripe retains records under its own retention requirements.

## Your rights

Regardless of where you live, you can: **access** your data (it's your outline — plus email us for anything else we hold), **export** it (in-app, anytime), **correct** it (edit your notes and account), and **delete** it (in-app). Email us for anything this list doesn't cover and we'll honor any request we reasonably can.

## Children

Dotflowy isn't for children under 13, and we don't knowingly collect their data. If you believe a child under 13 has an account, email us and we'll delete it.

## Changes to this policy

If this policy changes, we'll update this page and, for material changes, notify you by email or in the app before they take effect. The current version always lives at this page.

## Contact

**FAITH TOOLS SOFTWARE SOLUTIONS, LLC** — Edmond, Oklahoma, USA
[support@dotflowy.com](mailto:support@dotflowy.com)
