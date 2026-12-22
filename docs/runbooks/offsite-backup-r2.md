# Runbook: off-site outline backups (DO → R2) + snapshot restore

Daily off-platform backups of every user's outline to R2, plus the operator
restore path that reads them back. This is the belt-and-suspenders tier above
the free 30-day Point-in-Time Recovery ([restore-user-pitr.md](./restore-user-pitr.md)):
it provides a separate daily recovery copy if the outline database or its PITR
history is unavailable, not a longer retention window.
Ticket [#221](https://github.com/cameronapak/dotflowy/issues/221), research in
[#155](https://github.com/cameronapak/dotflowy/issues/155).

## Private images

Provision `dotflowy-private-images` for the `IMAGES` binding before deployment. Keep public access disabled and do not apply an age-based expiration rule. Local Wrangler simulates this bucket. The outline snapshots and SQLite recovery contain relative Markdown references only. Neither is a second copy of the image bytes.

The outline serializes image operations with backup, restore and account deletion. Image keys start with the outline DO ID. R2 contains only the uploaded version, which the browser may have optimized. `state/<DO ID>` holds the last minute of upload activity and first observed removal times outside the SQLite rollback boundary. Never rewind this ledger. The daily sweep checks current references after writing the snapshot and expires unreferenced images after 30 days. A newly uploaded file counts as live for one minute while the browser saves the reference. After a restore, open Settings → Data → Manage images to reconcile immediately. Permanently deleted images stay unavailable. ZIP exports list missing files in `unavailable-images.txt`.

Preserve each object's custom metadata when moving the bucket. It binds an upload attempt to its uploaded bytes so a lost response can be retried without using storage twice. SQLite `image:` markers record references committed since the last successful ledger update, including snapshot replacements. If an image returns and disappears between sweeps, its next observed removal starts a fresh 30 days. Restoring to Home checks the stored image under the same queue as permanent deletion, then commits a normal gated insert.

## How it works

- The Worker refuses the entire snapshot if it contains a permanently removed
  node ID. Never bypass this check by replacing the database directly. For
  enrolled outlines, `recovery-timelines/<DO id>` holds a random replay ID,
  separate from `backups/`. Never restore it with the snapshot or apply backup
  expiry rules to it. The Worker invalidates it before replacing the outline.
- A **cron trigger** (`0 9 * * *` UTC, `wrangler.jsonc`) runs `runBackupSweep`
  (`worker/index.ts`): `SELECT id FROM "user"` in D1 (the authoritative id set —
  deliberately not the eventually-consistent DO enumeration API), owner mapped to
  the `'default'` DO, then per DO: `writeBackup()` RPC → one JSON object in R2.
  The DO serializes its R2 writes with account deletion. Deletion purges that
  DO's normal backup prefix before removing the identity; even a sweep with a
  stale user list skips an erased outline.
- **Key layout:** `backups/<doName>/<YYYY-MM-DD>.json` (UTC date). One object per
  DO per day; a same-day re-run overwrites, never duplicates. `<doName>` is the
  DO name (`user.id`, or `default` for the owner-bridge account).
- **Snapshot shape** (`worker/backup.ts`, version-stamped): `{ version,
  exportedAt, seq, nodes, kv }`. kv `value`s stay the raw stored JSON TEXT, so a
  restore round-trips the kv table byte-for-byte.
- Per-user failures are contained (try/catch + Sentry + `console.error`); the
  sweep always finishes the list and logs `ok/total` to Workers Logs.
- **Subrequest note:** the cron makes one DO RPC per outline; each DO writes
  its own R2 object. Monitor sweep duration as the user count grows.

## Bucket setup and 30-day retention rollout

```sh
# For a new environment only, create the bucket the binding points at.
bunx wrangler r2 bucket create dotflowy-backups

# Inspect existing rules, then add and verify expiry before removing the old rule.
bunx wrangler r2 bucket lifecycle list dotflowy-backups
bunx wrangler r2 bucket lifecycle add dotflowy-backups backups-expire-30d backups/ --expire-days 30
bunx wrangler r2 bucket lifecycle list dotflowy-backups

# If the old 90-day rule is present under this name:
bunx wrangler r2 bucket lifecycle remove dotflowy-backups --name backups-expire-90d
bunx wrangler r2 bucket lifecycle list dotflowy-backups
```

Verify the enabled expiry applies to `backups/` at 30 days, the old rule is
gone, and no rule was changed for the retired archives or recovery manifests
outside that prefix.
R2 applies expiration asynchronously based on object upload time. After it
has processed the rule, spot-check that normal snapshots uploaded more than
30 days ago are gone. Keep expiration in the bucket: it works even when cron
is paused or failing, without a daily bucket-wide list and delete pass.

Deploy when no previous-version backup sweep is running: older Workers could
write to R2 outside the DO's deletion guard. Confirm the scheduled trigger
under **Settings → Triggers** and watch the first run in Workers Logs
(`backup sweep: N/N DOs exported`).

## Retired storage

The [October 3 cutover](https://ampcode.com/threads/T-01a0fca6-b7b4-7578-9fb4-8743603b08de) accounted for 233 accounts (14 resolved or moved, 219 already on Classic). That authorized retiring the runtime only. Obtain separate approval before deleting retained data, audit tables, archives or recovery manifests. Keep retired objects outside the `backups/` expiry prefix.

- Keep `ShardDO`, `SHARD` and the Wrangler migration tags. Only authenticated account deletion wipes this storage, using the original user ID rather than the owner alias.
- Keep D1 migrations 0010, 0011 and 0013 byte-for-byte with their original names. Wrangler tracks applied filenames and the tables retain audit history.
- Preserve write fences, the snapshot resume floor, cutover receipts and the historical retired-marker key. A renamed key can make recovered content look safe to overwrite. Recovery tooling in Git history requires a separate operator review before reuse.

## Listing a user's backups

Admin-gated (`ADMIN_USER_IDS`, else `ADMIN_EMAILS`; fail-closed, 404 for non-admins — same gate as the
PITR restore). Signed in as an admin:

```sh
curl -s -b "$COOKIES" "https://app.dotflowy.com/api/admin/backups?email=user@example.com"
# → { "doName": "...", "backups": [{ "key": "backups/<id>/2026-07-17.json", "size": ..., "uploaded": "..." }] }
```

Or straight from R2: `bunx wrangler r2 object get dotflowy-backups backups/<doName>/<date>.json --pipe`.

## Restoring a user from a snapshot

**Destructive**: replaces the user's entire outline (nodes + side-collections)
with the snapshot's contents, in one transaction. The response includes
`previousBookmark` — the pre-restore PITR handle. **Save it**: the undo path is
the existing PITR route with that bookmark
(`POST /api/admin/restore {"userId": ..., "bookmark": ...}`).

```sh
curl -s -b "$COOKIES" -X POST "https://app.dotflowy.com/api/admin/restore-snapshot" \
  -H 'content-type: application/json' \
  -d '{"email": "user@example.com", "date": "2026-07-17"}'
# → { "key": "...", "previousBookmark": "...", "nodes": 4896, "kv": 152 }
```

Exactly one of `userId` / `email`, like the PITR route. Live tabs are kicked
(~1s deferred `ctx.abort`) and reconnect straight into a fresh snapshot — the
seq is bumped and the changelog emptied, so no client can "resume" a stale view.

Prefer the PITR restore whenever the loss is inside the 30-day window (finer
granularity — any minute, not one snapshot per day); use this path when PITR
is unavailable and a daily snapshot still exists.

### Known limits (accepted for beta)

- **Coordinate with the user before restoring.** The restored data is live at
  commit, but stale tabs stay connected for ~1s until the deferred abort — an
  edit the user makes in that window lands ON TOP of the restored outline and
  persists (unlike the PITR path, where the restart wipes it). Restore while
  the user isn't actively editing.
- **The restore bypasses the free-tier node cap** (like the PITR restore — an
  operator escape hatch). Restoring a large snapshot into a free account can
  leave it over the cap: nothing locks (edits/deletes still work, per #170),
  but net-growth writes 403 until the user prunes or upgrades. Say so when you
  hand the account back.
- **Snapshot writes serialize the outline in memory.** Watch for a recurring
  `backup sweep: export failed for DO …` in Logs and Sentry. A snapshot that
  outgrows the DO's memory budget would need a streaming export path.
- **Old snapshots must keep decoding.** The restore path validates against the
  shared `NodeSchema`; when a new required `Node` field lands, the snapshot
  boundary needs a backfill (or a `SNAPSHOT_VERSION` bump) or every pre-change
  snapshot in the 30-day window becomes unrestorable — this is on the
  new-`Node`-field checklist in `docs/architecture.md`.

## Local dev / verification

Everything except PITR bookmarks works locally (miniflare simulates R2 on disk,
`previousBookmark` may come back `null`):

```sh
bunx wrangler dev --test-scheduled   # serves :8787 + the manual cron hook
curl "http://localhost:8787/__scheduled?cron=0+9+*+*+*"   # fire the sweep
```

Then list what landed: `bunx wrangler r2 object get` against the local
simulator, or just watch the `backup sweep: N/N DOs exported` log line. The
restore route is fully drivable locally (seed a user with `bun run seed:user`,
edit, back up, edit again, restore, reload).
