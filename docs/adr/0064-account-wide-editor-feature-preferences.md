---
status: accepted
---

# Account-wide editor feature preferences

Bible references and Daily notes are optional editor features, enabled by
default. Their preferences belong to the signed-in user and follow that account
across devices. Turning either feature off changes the app experience, not
stored outline content or the permissions of external tools.

## Agreed boundaries

- Bible references off leaves reference text unchanged and stops Bible-specific
  rendering and panels.
- Daily notes off hides the app's Today and calendar controls and daily commands.
  Existing notes and daily-index mappings remain. Re-enabling uses the same data.
- Daily-specific date chips, badges, pickers, and navigation also stop while the
  feature is off. Source text remains unchanged, and existing daily notes remain
  accessible as ordinary outline nodes.
- Opening `/today` while Daily notes is off redirects to the top-level outline
  with a brief "Daily notes is off" message and creates nothing. Direct links to
  existing note nodes still work.
- Better Auth enables **Start on Today** (`daily:start-on-today`) only when
  creating a new account through email or Google. Sign-in never sets it.
  A missing preference still means Home, including if the initial write fails.
  When both Daily notes and Start on Today are enabled, a fresh browser
  or installed app launch at plain `/` opens `/today` once,
  including its [entry line and focus](./0041-daily-note-entry-point-seeding.md).
  Links, Home navigation, reloads, history traversal and resume keep their
  destination. Home stays usable while preferences load. Interaction cancels
  the launch redirect so a late response cannot interrupt writing.
- Daily scaffold protection remains active while the feature is off, including
  the container, years, months, and weeks. Disabling editor conveniences must not
  make a structural delete cascade through existing notes. This preserves
  [protected-node enforcement](./0015-protected-nodes.md) and the
  [daily hierarchy](./0052-daily-calendar-hierarchy.md).
- Quick-add falls back to the top level when Daily notes is off, using the
  existing [capture-destination contract](./0049-quick-add-capture-surface.md).
- Explicit CLI and MCP daily commands remain available. Editor preferences are
  not access controls; paid entitlements and spoiler redaction stay unchanged
  under the [CLI compatibility contract](./0061-cli-mcp-compatibility.md).
- Apply preference changes immediately in the tab where the user toggles them.
  Other tabs and devices refresh on focus, matching the existing side-collection
  behavior. Applying a change does not reload the page or navigate away from the
  current note.

This is not plugin unloading. Reviewed plugins remain compiled into the bundle
under [ADR 0001](./0001-plugin-architecture.md) and
[ADR 0031](./0031-two-lane-plugin-trust.md). Only Bible references and Daily notes
gain switches in this change, not tasks, spoilers, or every registered plugin.

## Settings surface

Use the approved A layout without a fabricated outline preview. Preserve the
existing MCP setup dialog and account, billing, and import/export functionality.
Add a separate CLI setup dialog under Connections with npm installation,
browser login, and a safe outline read. Keep `cli/README.md` canonical for CLI
instructions rather than creating another guide.

CLI setup targets the deployment currently open in the app. Hosted Dotflowy uses
the short `dotflowy login` and `dotflowy outline` commands. Self-hosted deployments
include `--server <current origin>` in both commands. Login does not change the
CLI's default server, so the first read needs the same explicit server selection.

## Persistence and readiness

Store separate `editor-feature:bible` and `editor-feature:daily` rows in the
existing per-user `account-prefs` namespace. Missing rows mean enabled. Decode
recognized rows with Effect Schema and leave unrelated account preferences
untouched. Save optimistically and roll back a rejected write.

Optional controls wait for the initial account read. `/today` and quick-add also
wait before choosing a write destination. A failed read keeps the switches
unavailable until a successful retry; a failed focus refresh retains the last
known preferences. Focus refresh does not move an already-started capture or
override a destination the user explicitly chose. The next capture uses the
current default.

## October 8 amendment: Embeds and external loading

Embeds adds the optional `editor-feature:embeds` switch, enabled by default.
Turning it off removes provider bodies and embed commands, not stored Kind,
URLs, or children. A separate `external-embeds` account preference defaults off
and controls provider loading across devices. External tools cannot grant it.

Consent is not optimistic: a successful initial read and persisted approval are
required before any embed request. Local revocation unmounts frames immediately;
failed revocation keeps this tab off but cannot claim to revoke other devices.
Focus refresh remains the cross-device contract. Permission requests are
serialized, and a later revoke masks an earlier in-flight approval. Calendar
sync events do not stand in for the initial preference read.

## October 30 amendment: one Plugins section

Settings → Editor features becomes Settings → Plugins. Bible references, Daily
notes, Embeds, and Focus sessions
([ADR 0074](./0074-focus-sessions.md)) each render as one row: name,
description, an "Off." line while off, and the account-wide switch. A plugin
with options opens them in place in an accordion that opens one plugin at a time
and starts closed. `/settings#daily`, `#embeds`, and `#focus` open one directly;
Cmd+K's "Manage external embed permission" uses `#embeds`. Every option autosaves
with the same rollback toast, and plugin settings share one row layout
(`SettingsOptionRow`).

- Focus sessions gains `editor-feature:focus`, enabled by default.
- "Allow external embeds" moves under Embeds and stays switchable while Embeds
  is off, so revocation is always reachable.
- Week start stays available while Daily notes is off (ADR 0068); the other
  Daily options stay disabled while it is off (ADR 0070).
- The per-feature "When off" explanation panels are removed. The "Off." line
  and the section caption carry the same promise: turning a plugin off never
  deletes notes.

## November 2026 amendment: Connections setup and access

Connections separates **Set up** (MCP, CLI, Apple Shortcut) from **Access**
(authorized OAuth apps and personal API keys). Each group has its own
Expand/Collapse control; both start collapsed and may remain open together. This is
page-local disclosure state, not another account preference. Closing a group
never revokes access or changes plan eligibility.

Access lists app and key metadata inline, with revocation available on every
plan. API-key revocation asks for confirmation. Creation, rotation, and one-time
secret display remain in the existing API-key dialog; closing it refreshes the
inline metadata. Successful key issuance also signals the metadata overview,
including issuance through Apple Shortcut setup; the signal contains no secret.
OAuth apps and personal keys remain separate credentials.
`/settings#authorized-apps` and `#capture-keys` retain their destinations and
reopen Access when reached through navigation, even at the current anchor.

Connections and Plugins share measured Base UI panel-height transitions in both
directions, following the feedback disclosure precedent: 200ms with
`cubic-bezier(0.23, 1, 0.32, 1)`. Height reflow is intentional for these occasional
disclosures. Reduced motion changes height immediately. Closed and closing
panels are inert and hidden from assistive navigation. Plugins still opens only
one options panel at a time.

## November 2026 amendment: Color theme

`appearance:color-theme` stores the account's color theme in the same
namespace, so it follows the user across devices; Mode stays per device. The
row decodes as any string, and a missing row or unknown id means the default
theme. See [ADR 0082](./0082-color-themes.md).

## Contextual tips

Email and Google account creation enable `tips:enabled` alongside Start on Today.
Missing preferences, pending reads and failed reads keep tips quiet. Existing
accounts can opt in under Settings → Editor. Empty writing prompts and labels in
menus remain available independently of that switch.

Show at most one unsolicited hint per account per tab session. Retire a basic
hint when shown or when the user performs the action. Retire the slash prompt
after three successful invocations. `tips:progress` holds lesson IDs, up to three
invocation IDs to deduplicate retries, and a reset generation. The outline DO
merges completions within a generation and ignores older generations. Reset
advances the generation without changing the switch, notes or launch preference.
