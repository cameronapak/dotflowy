# Source app attribution: a required `sourceApp` on node-creating MCP tools

Status: accepted.

Every MCP tool that creates nodes (`add_node`, `add_subtree`, `add_to_today`,
`mirror_node`, `mirror_to_today`, `import_opml`) requires a `sourceApp`
argument: the app the agent is running in, not the model. The tool publishes it
as "one of a fixed list, or any trimmed name up to 64 characters". The Worker
stamps it into the write-once `Node.origin`. A listed app is stored in its
canonical spelling whatever the casing; an unlisted app is stored as given. The
fixed list lives in `src/data/source-apps.ts`, shared by the Worker and the
editor.

The provenance plugin shows the source app's logo in one fixed 20px-wide slot,
so the text of every marked row starts on the same vertical line. Every square
mark draws at 18px. Logos center on the text's cap height, not the x-height the
bullet dot uses, because an x-height-centered logo reads low and dips under the
baseline. A zoomed title shows the same mark scaled with its 1.4x type: slot,
logo, and gap are sized in `em` of the title font, so the title looks like a
larger copy of its row at every reading size. Unlisted apps, and
nodes stamped before this change with an unmatched name, show a bot icon.
The floated tooltip trigger uses flex layout so an inline baseline cannot add
extra height and indent a second text line. Continuation lines still wrap
underneath the checkbox and source mark.

## Why the app, not the model

The app is what the user connected and recognizes, and it does not change from
call to call. Inside Cursor, VS Code, or Poke an agent may not know which model
it runs on, so a model answer would be unstable.

## Why a required argument, not the OAuth client name

Origin used to be the OAuth client's self-registered name, read with one D1
lookup per MCP request. Those names are unverified free text, so mapping them to
logos meant guessing at strings we had not seen. An explicit enum gives agents
the exact spellings the logo table keys on. The field is required, not optional:
agents are trusted to name their app, and an optional field would leave most
writes unattributed. The bearer-token lookup is removed.

Breaking change: a client with a cached tool list, or an older published CLI,
gets `INVALID_PARAMS` ("Missing key at sourceApp") on node-creating calls until
it refreshes. Reads and edits are unaffected. The CLI's friendly write commands
send `sourceApp: "Dotflowy CLI"` unless `--source-app` is given; raw `call`
passes arguments unchanged, as ADR 0061 requires.

## Logos and brand rules

Most logos come from Simple Icons, already a dependency. Simple Icons has no
OpenAI mark (removed in v16 for lack of permission), so ChatGPT and Codex use
OpenAI's published Blossom, and Amp, Grok, Devin, Poke, and Muse use their own
published files (`src/plugins/provenance/brand-marks.ts`, with sources).
Dots uses a monochrome face based on the supplied Dot reference, with transparent
eyes for contrast at row size. Goose, Hermes Agent, Kody, OpenClaw and Pi use local SVG masks from
Kody's collection (see [third-party notices](../../THIRD_PARTY_NOTICES.md)).

Marks are muted. OpenAI and xAI require their logos "exactly as provided", and
both ship only black or white, so ChatGPT, Codex and all three Grok apps use the text color.
Dots also uses the text color to keep its eyes legible.
Wide marks, Amp's wordmark and Sandbar's mark, fill the slot's width and scale
down in height instead of widening the row. The sparkle is
not the fallback because at row size it reads as Gemini's star.

The app's connect-to-AI dialog and the landing footer carry a one-line notice
that these names and logos belong to their owners and Dotflowy is not affiliated
with them, as OpenAI's terms ask. Per-node tooltips stay notice-free.

A listed app without a logo is a type error in the plugin's table, so the list
and the logos cannot drift.

## Optional source logos

Settings → Appearance offers **Show AI app icons**, on by default. The account
preference `appearance:ai-app-icons` lives in `account-prefs`; a missing row
means on. Like other account preferences, saves are optimistic with rollback
on failure, and other tabs and devices refresh on focus.

Turning it off replaces every source mark, including the unlisted-app bot,
with one muted Hugeicons multi-sparkle in both outline rows and zoomed titles.
Unlike the old single sparkle, this glyph is distinct from Gemini's star.
This is an appearance choice, not a provenance switch: `Node.origin`, the
source-and-time tooltip, and `is:agent` filtering remain unchanged.

## Externally sourced is not AI-created

`Node.origin` names where a node came from; it does not by itself mean an AI
wrote it. `src/data/source-apps.ts` owns the one boundary,
`externalSource(origin)` and `isAgentOrigin(origin)`:

- **Capture sources** (Sandbar Stream, Apple Shortcut and Voicenotes) are
  stamped by the Worker only from an authenticated key's
  server-owned `captureSource` ([ADR 0097](./0097-stream-capture-connection.md)).
  MCP rejects these names as `sourceApp`, so an agent cannot make its writes
  look human-sent.
- **Tool source apps** (Dotflowy CLI) are listed apps a person runs. The CLI
  sends "Dotflowy CLI" by default, and an agent driving it names its own app
  with `--source-app`, which keeps AI attribution. The server cannot tell a
  person from an agent that omits the flag, so CLI writes without it read as
  non-AI rather than inventing authorship.

Non-AI origins show "Sent from …" instead of "Created by …", keep their own
mark when **Show AI app icons** is off, and are excluded from `is:agent`. Every
other origin, listed or not, stays AI-attributed as before. A new external
source needs a name, a short search value and a mark. Voicenotes delivers AI-generated
Main Points or summaries through a capture connection. Its waveform stays visible and its title matches
`is:agent` as well as `from:voicenotes` (ADR 0105).

## Find by source

Hovering the row or zoomed title highlights the source button. Touch screens
keep the highlight visible. Pausing over the icon for 350 ms shows the source,
creation time and actions without moving focus. The card stays open while the
pointer moves into it and dismisses on exit. Click,
tap, Enter or Space on a mark with just one action opens Find with `from:` and
the source value. Escape returns focus to the mark. Only **Show in outline**
applies the query to the current view. No tags, inherited origins or grouping.
Suggestions use the same marks and appearance preference as the outline.
Quoted `from:` terms match the exact creator name ignoring case, even after
registration. This keeps saved searches like `from:"Grok Bot"` working without
conflating the literal name `Grok-Bot` with the registered `from:grok-bot`.

`list_sources` and `dotflowy sources` use Find's creator list, including custom
names. The read requires the same agent access as search and returns only names
and exact queries. It walks the reachable outline once without loading the
private link collection or keeping a second index.

### Original items and source links

Keep one icon for the creating app. When the original service differs, put two chips inside the card: **By Muse** (`from:muse`) finds notes Muse created and **From Gmail** (`source:gmail`) finds mail saved by any app, including notes without a link. A direct item link adds **Open email in Gmail** above the chips. Without a separate service, keep a single Find action. For example:

> Created by Amp · 5 minutes ago
>
> **Open original conversation** ↗
>
> **Find all notes from Amp**

Keyboard activation focuses the first action. Tab reaches each action; Escape dismisses and returns
focus to the icon. Find closes the popover before opening `from:amp`. The link
opens in a new tab without a referrer only on activation. Never fetch a preview, infer a URL, generate a
public share link or change permissions. The original service controls access.

MCP content creation tools accept optional, write-once `sourceUrl` and `sourceService` in a server-owned
side-collection keyed by node ID ([ADR 0001](./0001-plugin-architecture.md)),
separate from `origin` and editable text. Accept direct Gmail mailbox threads and, from Amp, canonical HTTPS `ampcode.com/threads/T-<uuid>` URLs. Infer the service from a valid URL, including legacy Amp rows. Reject conflicts and unsupported URLs before claiming Daily nodes. Store an empty URL for service-only items so older clients can still decode frames.

`add_subtree` inherits the nearest item in this call only. Either field replaces the pair; explicit null alone clears it. This lets one summary group several emails without copying the wrong link. Mirrors always expose the original note's item. They never store a second link. The node transaction writes `source-links` only for new content, excluding Daily scaffolding.
The owner's app receives the full mapping on snapshot and resume and new entries on live creates.
Backups include the mapping. Embedded sessions, public KV routes, agent reads and OPML do not.
Deleting a node drops the link. Undo restores the bullet without the private URL.
Search reads just the service and whether a link exists. The URL itself never becomes searchable text or affects AI attribution.

## Rejected

- **Named chip after the text**: always readable, but it adds width in the
  trailing badge zone on every agent row.
- **One mark per agent run**: quieter, but child rows look user-written, and the
  row slot does not receive the parent node.
- **Brand colors**: many marks are black, white, or near-black, so the colored
  ones would dominate; muted keeps the mark quiet.
- **A model field**: see above.
