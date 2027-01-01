# Dotflowy in Blood

This experiment runs the same Blood outline editor in a browser, on an Apple silicon Mac, and in iPhone and iPad simulators. Use synthetic notes only. None of these apps signs in to Dotflowy. The sync tests create disposable accounts in a local Worker. Opening an external link or loading a media player contacts its provider.

Run the commands below from the repository root. Install [Blood 0.0.29](https://github.com/anomalyco/blood/releases/tag/v0.0.29), Clang 16 or later, Bun 1.5.0 and Node 22.12 or later. The first build fetches pinned packages.

## Run the browser editor

```sh
bun install --frozen-lockfile
node experiments/blood/build.mjs
python3 -m http.server 4666 --bind 127.0.0.1 --directory experiments/blood/web
```

Open [Home](http://127.0.0.1:4666/) to start with an empty saved outline. Press Return to add a bullet, Tab to indent, or select text to format it. [The pilot](http://127.0.0.1:4666/?pilot) and [the single-note demo](http://127.0.0.1:4666/?note) reset on reload. [Expedition](http://127.0.0.1:4666/?pilot&local&expedition) saves a separate example. In Expedition, edit Field notes through its mirror, move a child, undo the move and reload. The source and mirror should agree. Try **More → Recovery Center** to inspect older local copies.

For a bullet's actions, right-click it, use the row's ⋯ button or press Ctrl/⌘ + Shift + . On a touch screen, hold the bullet dot. A tap still zooms in.

`local` enables IndexedDB saves. Preferences can persist without it. Switching copies clears Undo. A `.dfo` backup includes Trash but omits file bytes. Use `.dfpack` to include available attachments. Keep the original files. Spoilers and Scribble change what you see, not who can read the underlying text.

### Install an offline copy

Serve the same directory on port **4768** instead of 4666. Open [offline setup](http://127.0.0.1:4768/?offline&pilot&local&home) in Chromium and wait for **Offline copy ready** before installing from the browser menu. The installed app opens Home. This port has its own browser storage, so edits on 4666 stay there. Close all windows on 4768 before reopening to use an updated build. Only the Home shell is available offline. External media, linked pages and the sync lab still need their servers.

## Run the native editor

On an Apple silicon Mac with Xcode, build the browser dependencies first. The native targets use the same sound definitions. To run the sandboxed Mac Catalyst app locally:

```sh
bash experiments/blood/ios/build.sh mac
open 'experiments/blood/dist/Dotflowy Blood.app'
```

For iPhone or iPad, boot one disposable simulator before installing. Installing replaces any app with this experiment's bundle ID on that simulator.

```sh
bash experiments/blood/ios/build.sh
xcrun simctl install booted experiments/blood/dist/Note.app
xcrun simctl launch --terminate-running-process booted dev.dotflowy.bloodnote
```

The native app opens a saved Home outline with one empty bullet on first launch. Each installation has its own SQLite store. Press Command-N for Quick add or Command-K for Find when no text is selected. To open the separate sample outline instead:

```sh
xcrun simctl launch --terminate-running-process booted dev.dotflowy.bloodnote -Pilot YES -Local YES -Scale 5 -Messy NO
```

Use **More → Import & export → Open backup** to open `web/Expedition.dfo` from Files. For a large multilingual sample, launch with `-Scale 10000 -Messy YES`. These samples use separate SQLite stores. A local copy can survive a relaunch, but a simulator reset can erase it. This build doesn't target physical devices.

## Replace a missing file

1. In the simulator's local pilot, tap **Missing file · Map.pdf**. Choose **Replace file** and select a nonempty test document up to 10 MB in Files.
2. Check that the new name appears in the same position. Tap **Undo** to restore the original reference.
3. Replace the file again and relaunch the same local pilot. Tap the new name, then **Open file** to check the contents of a text file or PDF.

Replacing a file changes that note and its mirrors. Other notes that reference the old file keep their original references. To transfer the replacement bytes, export a `.dfpack` backup.

## Check the shared rules and hosts

`model/` parses text and defines rows. `desktop/` owns the editing operations, identity, history and validation for both hosts. The browser loads that package as WebAssembly. The simulator build adds `ios/surface.blood` and Blood UI to a temporary copy, then links the same editing operations into UIKit. UIKit owns the text view, keyboard, menus and accessibility. The browser uses the DOM. Rebuild both after changing a shared rule.

```sh
(
  cd experiments/blood
  if [ "$(uname)" = Darwin ]; then export SDKROOT=$(xcrun --sdk macosx --show-sdk-path); fi
  blood --frozen check desktop/ model/
  blood --frozen lint desktop/ model/
  blood --frozen test desktop/ model/ --guard --all-reaching
)
bunx playwright install chromium webkit
node experiments/blood/tests/slash.cjs
node experiments/blood/tests/daily.cjs
node experiments/blood/tests/actions.cjs --range
node experiments/blood/tests/actions.cjs --files
node experiments/blood/tests/actions.cjs --home
node experiments/blood/tests/actions.cjs --format
node experiments/blood/tests/selection-format.cjs
node experiments/blood/tests/offline.cjs
```

The browser suites use local files in isolated profiles. They don't need the static server. They exercise keyboard editing, mirror protection, Daily routing, failed saves and selection across nested rows. For a different selection case, replace `--range` with `--trash`, `--groups`, `--locks` or `--steps`.

## Reproduce an interrupted sync

The lab runs the repository's Worker fixture in Miniflare. It binds to loopback and rejects external Worker requests. Keep it private. The lab covers selected edits, moves, mirrors, Quick add, sibling splits and completion. Imported outlines never become linked accounts. A group of operations can commit a prefix before a failure.

In a fresh test outline, select Check the weather and press Tab or choose Indent. The bullet moves under Pack the telescope. Undo and redo the move, then sync it. Shift+Tab moves the bullet back immediately after its former parent. The editor skips folded destinations and keeps moves inside the current page. Sync pending structural edits before another move.

To try a linked split, use Quick add to write `Bring lantern`. Put the caret after `Bring` and press Return. The new sibling keeps the leading space. Press Tab immediately or after typing to nest it under `Bring` without syncing first. Undo returns it to the same level and keeps what you typed.

Press Return at the end of an expanded parent to add a blank first child. A paragraph creates a paragraph, and an open task creates an unchecked task. Press Backspace immediately to remove the blank and return to the parent. Mid-line splits in the lab still require a plain, editable bullet. The lab refuses selections, cuts that rewrite Markdown and insertions above the source. Local Home keeps the full Return behavior.

```sh
bun scripts/heavy-lane.ts sh experiments/blood/sync/run.sh
lab="$PWD/experiments/blood/tests"
bun scripts/heavy-lane.ts env TMPDIR="$lab" bun "$lab/check.ts" --peer-deletion chromium webkit
bun scripts/heavy-lane.ts env TMPDIR="$lab" bun "$lab/check.ts" --split chromium webkit
```

`--split` checks Undo, Redo and interrupted sync after splitting a bullet with a following sibling. `--peer-deletion` drops the first successful edit reply, keeps a newer local draft, and deletes the original through a second session. After a restart, retry sends only the earlier edit. **Keep deleted** leaves the shared copy at revision 4 and the draft in the previous local copy. Replace `--peer-deletion` with `--peer-removal` to test a removed mirror instead. Add `--capture` for screenshots under `tests/screens/`.

For the simulator, start `bun experiments/blood/sync/fault.mjs --peer-deletion --lose-choice` in a separate terminal. Launch the pilot with `-SyncLab YES` and open the shared test outline. Replace Check the weather with `Published wording`, sync once and dismiss the interrupted reply. Change it to `Private wording ||north gate||`, relaunch and retry. Copy the earlier edit before choosing **Keep deleted**. The lab drops that reply too. Relaunch, choose **Check again**, then compare the copies. Stop the lab with Ctrl+C. The next run creates a different account.

## Sources and licenses

The browser build bundles the repository's raster validator, Effect predicates and Cuelume. It copies the existing Scribble and Redacted Script fonts and uses the same source icons as the native host. The browser and simulator share the Geist and Geist Mono fonts and map illustration. The missing Map.pdf is intentional sample data.

See [Blood](LICENSE-blood), [grab-bcv](LICENSE-grab-bcv) for the Bible reference table, [Cuelume](ios/Cuelume-LICENSE) for timer cues, [Geist](web/Geist-LICENSE), [Geist Mono](web/GeistMono-LICENSE), [Redacted Script](web/Redacted-LICENSE) and the repository's [third-party notices](../../THIRD_PARTY_NOTICES.md).
