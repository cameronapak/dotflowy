---
status: accepted
---

# Stream capture connection

Settings → Experiments → Sandbar Stream offers an independent integration for
Dotflowy Pro and Founding. Stream's iPhone webhook, not an MCP orchestrator or a
third-party bridge, is the smallest supported path from saved interactions to
Daily notes. It requires Stream's Upstream subscription. Cam approved the first
version with the existing personal-key lifecycle in [ADR 0086](./0086-scoped-expiring-api-keys.md).

## Boundary and ownership

`worker/stream.ts` owns Stream's JSON contract, opaque interaction ID mapping,
and receipt-day selection. `worker/capture.ts` owns bounded JSON intake and the
shared authenticated capture operation; `worker/capture-keys.ts` owns personal
key issuance, hashing, live authentication, rotation and revocation. No Stream
payload rules belong in the outline engine. There is no generic webhook framework,
queue, provider registry, or parallel mutation path.

Migration 0024 adds nullable `captureSource`, `captureTimeZone`, and `lastCaptureAt`
metadata to `capture_key`. The canonical key-creation API optionally accepts
`captureConnection: { source: "sandbar-stream", timeZone: <IANA timezone> }`,
requires Capture only access, and validates the timezone. Only this source is
supported today. Ordinary API keys remain unconfigured. Source is not a new
permission and this metadata does not change generic key authentication.

The connection's URL is `/api/integrations/sandbar-stream/<key ID>`. It contains
no bearer, email or user ID. The receiver requires the dedicated, unexpired,
capture-only bearer that matches that URL and source. Ownership comes only from
live authenticated key data; body fields cannot select an account. Writes use
`resolveUserId` and the owner's existing Durable Object, quota and per-user rate
limit. A guessed or leaked URL without the bearer cannot write. A leaked bearer
can forge captures; this version does not verify Stream's optional HMAC signatures.

## Subscription access

Cam limited this integration to subscribers. Creation, replacement and every
incoming Stream request require a non-Free entitlement from the existing
`getPlan` resolver, including active/trialing Pro or Founding and existing
eligible grants. A valid bearer alone does not bypass this gate. Failed or
missing billing lookups never grant access. Ordinary capture/Apple Shortcut
keys are unchanged and remain available on Free.

Downgrade pauses receipt without erasing keys or existing captures. Metadata
listing and revocation remain available on Free, including through the setup
deep link. The UI marks an existing connection paused, disables replacement,
and offers plans rather than issuing a new connection. Re-subscribing can use
the same still-valid key; expired keys require replacement. Stream does not
replay captures missed during a subscription lapse.

## Experiment opt-in

Stream lives under Settings → Experiments, off by default. The switch is the
synced account preference `experiment:sandbar-stream` in `account-prefs`, so
opting in on desktop also reveals setup on the iPhone where the paste happens.
It is a discovery gate only, like the original External Quick-add rollout in
[ADR 0065](./0065-external-quick-add-with-capture-keys.md): it is not
authorization, the server still enforces the plan, and turning it off neither
revokes the key nor stops receipt. Connections → Access can still revoke the
key, and the `/settings#sandbar-stream` deep link used by reminder emails opens
the dialog regardless of the switch. Once opted in, the row shows the last
receipt, waiting, expired or paused status with Set up or Manage.

## Setup and credential lifetime

Setup reads as two copies. Before creation it shows one sentence, two facts
(every saved interaction is sent, including questions; each capture is sent once
and missed sends don't come back) and Create connection. Timezone, the 30/90-day
choice and the account sit behind a one-line summary with safe defaults. After
creation each copy button carries its own paste instruction, and focus starts on
the first copy. The one-time warning is a visible sentence beside the header,
and the first close attempt without copying the header keeps the dialog open and
says why. Delivery limits, key scope and the guide link live in a closed "How it
works" disclosure. The UI says "key" and "header", not "bearer".

The dialog suggests the device timezone and makes the fixed Daily note destination
explicit. The saved timezone does not change when the phone travels. The first
successful acceptance determines the calendar day; Stream supplies no timestamp.
Changing the destination/timezone after creation is not supported in this version.

The setup uses the existing centered, scrollable Dialog on desktop and narrow
screens, not a bottom Sheet. Its height is bounded by the dynamic viewport.
WebKit with an iPhone touch profile verifies setup, masked-header copy, scrolling,
the paid upsell and Free-account disconnect. This is not a real-iPhone test and
does not establish native keyboard behavior. The two-copies layout was later
verified in Chromium e2e, not re-run on the WebKit profile.

Users copy their URL and a complete `Authorization: Bearer …` extra-header line
into Stream Settings → Other Tools → Developer (Webhook), then enable Send
interactions. Secrets are shown only in the issuance/rotation response, masked in
the field, kept only in component memory, and cleared on close. Clipboard copying
is deliberate. The server stores only the existing SHA-256 secret hash. The UI
warns that the header can only add text and must be kept private.

Default expiration is 30 days, optionally 90. There is no automatic renewal.
Replace immediately invalidates the old bearer and preserves key ID, URL, source,
timezone, and deduplication identity. Copy the replacement header into Stream.
The existing seven-day email reminder links capture connections to their setup
and tells users to update the sending app; missing email configuration or an
unverified email does not provide a reminder. Inbox delivery has not been verified.

Disconnect revokes the key, retains existing captures, and tells the user to turn
off sending on the phone. API-key management can also rotate/revoke the same key.
Password changes/resets and account deletion invalidate it; signing out does not.

## Source attribution

Stream captures are stamped write-once with `origin: "Sandbar Stream"` from the
authenticated connection, never from the body, and show "Sent from Sandbar
Stream" with the Sandbar mark. They are not AI-created: they stay out of
`is:agent` and keep their mark when AI app icons are off
([ADR 0081](./0081-source-app-attribution.md)). Captures saved before this
change keep `origin: null`.

Apple Shortcut setup mints its key with `captureSource: "apple-shortcut"`, so
captures through that key show "Sent from Apple Shortcut". The Shortcut's
request is identical to any capture-key client's, so the key's server-owned
source, not the request, is the only reliable signal. Keys created under API
keys stay unattributed, and Shortcuts installed with an earlier key stay
unlabeled until set up again; replacing a key preserves its source. Pasting a
Shortcut key into another client would also be labeled Apple Shortcut, which
reflects the key's declared purpose, not proof of the sender. The installed
Shortcut is unchanged. Shortcut keys have no plan gate or timezone and use the
ordinary API-key reminder.

## Payload, duplicates and privacy

The [official webhook contract](https://support.sandbar.com/hc/en-us/articles/55372315664404-Set-up-Stream-Webhook)
is HTTPS POST JSON `{ "text": "…", "interaction_id": "…" }`. Ignore unknown
fields as the contract requires. Enforce the existing 64 KiB streamed request and
10,000-character capture bounds and a nonblank interaction ID of at most 1,024
characters. These are Dotflowy limits; Stream documents no maximum ID length.

SHA-256 of source, stable connection ID and opaque interaction ID supplies the
existing UUID-shaped attempt ID. The adapter supplies a text-only fingerprint
because receipt day may differ on a later delivery. The DO atomically commits the
receipt and captured Markdown nodes. A duplicate returns the original receipt,
including after midnight or bearer replacement. The same ID with different text
returns 409; it does not edit prior captures. Replays never overwrite an edited
node or resurrect a deleted one. A new connection has a new deduplication scope;
this is not global history matching or exactly-once network delivery.

Stream sends every saved spoken/typed interaction, including questions, reminders
and lists. It does not send dictation, generated replies/Notes, audio, account
identity, a date or a timezone. Contents go directly from phone to Dotflowy and
remain in the existing private outline storage/backups, not an extra log table or
third-party bridge. Only non-content connection metadata lives in D1. Do not log
payloads, authorization headers or interaction IDs. Existing capture link-enrichment
rules still apply.

`lastCaptureAt` advances only after a successful saved/replayed receipt. Waiting,
last receipt, expiring and expired are not health checks or delivery guarantees.
The metadata write is best effort after the outline commit. Stream attempts once,
times out after five seconds, and does not retry. Offline or failed deliveries may
be lost. No automatic backfill, filtering, edit or delete sync is implemented or
documented by Stream. Turning Chat off can suppress Stream replies, not filtering.
The app's settings remain device-local and must be re-entered after reinstall or
account switching. Never promise a backup or two-way sync.

## Branding and public release

The original mark in `public/integrations/sandbar.svg` comes from the inline
`svg.nav_logo` in [Sandbar's website header](https://www.sandbar.com/), with
`viewBox="0 0 35 16"`. The paths and proportions are unchanged. A CSS mask lets
the original current-color mark follow the app's text color in light and dark
themes, without a background tile or a redrawn logo.
Nearby text states that this is independent and not affiliated with, sponsored by,
or endorsed by Sandbar. The name and artwork remain Sandbar's property.

No public brand kit or reusable logo license was found. Sandbar's
[press page](https://www.sandbar.com/press) names `media@sandbar.com` for media and
partnership inquiries. Its [terms §3.1(h)](https://www.sandbar.com/terms-of-service)
require written authorization for software integrations, while the webhook guide
expressly invites custom receivers. Cam decided on 2026-11-29 to ship the name
and mark as an independent integration, on one condition: Dotflowy never presents
it as an official partnership. Keep the non-affiliation line next to the mark, and
never call it a partner, official, endorsed, or "powered by" integration. Remove
the mark if Sandbar asks.
