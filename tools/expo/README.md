# Dotflowy iOS lab

The default build (`com.dotflowy.app`) signs in to **production**. Edits,
imports, restores and deletes affect the same outline as the web app. Use
email and password. Google sign-in is not included. All builds bundle the
editor locally, without a hosted page or Expo Go.

## Internal TestFlight build

Unset `EXPO_PUBLIC_LOCAL`, `EXPO_PUBLIC_GATE` and `EXPO_PUBLIC_DEVICE_DEMO`.
With repo dependencies installed, run `npm --prefix tools/expo install` and
`node tools/expo/build.mjs` at the root. From `tools/expo`, run
`npx expo prebuild -p ios --clean` in a disposable checkout. Open the generated
workspace, select the signing team and build Release. Check the simulator
shows “Changes sync with your Dotflowy account.” Verify the archive's bundle
ID and build number before distributing. Never test fixtures against this build.
Verify your first small edit in the browser before relying on the beta. Use
the web app for offline work and keep a separate backup.

## Standalone iPhone demo

With repo dependencies installed, run `npm --prefix tools/expo install` and
`node tools/expo/build.mjs` from the repo root. In `tools/expo`, export
`EXPO_PUBLIC_DEVICE_DEMO=1` before prebuild and keep it set for the Release
build or archive. Use `npx expo prebuild -p ios` to generate the workspace.
Check that the installed app opens the demo outline without a sign-in screen.
Save a bullet, quit and reopen. Do not distribute the simulator account build.

The phone uses the landing demo backend with a small WebKit local storage
snapshot for the outline and plugin data. No account, Worker or network sync.
Server history, attachments and ZIP downloads need the simulator setup below.
Export OPML before uninstalling or changing builds. Storage can be cleared or
fill up, and this is not a backup.

## Share to Dotflowy

The `expo-sharing` config plugin adds an iOS Share Extension and an App Group.
It accepts shared text, one web URL, up to five images and up to five files.
A share opens Quick Add with the draft from `shareToCapture()` and any files
staged as attachments. Nothing is written until Done; dismissing Quick Add
discards the draft. A second share replaces an untouched shared draft, but
keeps a draft where text was typed. Shares that arrive while signed out or
before the editor is ready wait in a queue.

Shared files use the picker bridge’s `{name, type, data}` shape and its 25 MB
per-batch limit. The existing per-file plan limit and supported-type checks
show their errors on the staged attachment, without dropping other files or
text in the draft. The on-device demo cannot store attachments; test image and
file shares with the local simulator account setup below. Photos’ share sheet
hands a HEIC photo to Dotflowy as JPEG on iOS 27.3, while the photo picker
rejects `.heic` with “Choose a JPEG, PNG, WebP or GIF.”; the share path runs
the same check when a HEIC arrives as an image.

For a TestFlight or device build, register the extension bundle identifier
(`com.dotflowy.app.expo-sharing-extension` by default) and App Group
`group.com.dotflowy.app` for both the app and extension targets in the Apple
Developer portal, and give both provisioning profiles the App Groups
capability. The simulator build uses `local.dotflowy.lab`,
`local.dotflowy.lab.expo-sharing-extension` and `group.local.dotflowy.lab`
without registration. No Apple-side registration is needed for the simulator.

## Run the packaged editor with simulator accounts

1. Use a fresh local Worker per CONTRIBUTING.md (`bun run cf:dev`, port 8787)
   with local signup enabled and no outbound mail credentials. Pin
   `BETTER_AUTH_URL=http://localhost:8787` in local `.dev.vars` before starting
   it. Without that exact origin the Worker returns 404 for version history
   in both the browser and the simulator. Create Ada and
   Bo at `ada@expo.test` and `bo@expo.test` via local email signup using the
   public development password from CONTRIBUTING.md. Verify
   only those two fixtures in local D1 (`user.emailVerified = 1`, `--local`).
   Open each in a separate browser profile and give them distinct bullets.
2. From the repo root with dependencies installed run `npm --prefix tools/expo install`,
   `npm --prefix tools/expo run typecheck` and `node tools/expo/build.mjs`.
   Unset the demo and gate flags. Export `EXPO_PUBLIC_LOCAL=1` before prebuild.
   The build generates the real editor, styles and plugins as one JS module. For a
   satellite, forward 8787 and copy `generated/editor.js` separately
   if ignored files don't mirror. Rebuild it after web changes.
3. On the Mac, in `tools/expo`, run `npm install`, `npx expo prebuild -p ios`,
   then `npx expo run:ios --configuration Release --no-bundler`. Alternatively
   build the generated DotflowyLab workspace and scheme with Xcode for a booted
   simulator in Release and install the .app with `xcrun simctl install booted`.
   Use a clean Release build after bundle changes. Tested with Xcode 26.6,
   SDK 58 and the iOS 26.5 iPhone 17 Pro simulator.
4. Launch `local.dotflowy.lab` on iOS 26 or newer for SwiftUI Liquid Glass.
   Confirm “Local simulator accounts only” before entering fixture credentials.
   Compare typing in both directions with the signed-in browser. The floating
   plus opens the shared Quick add editor with its destination picker, rich
   editing, attachments and consecutive captures. It hides while typing;
   the ellipsis menu keeps Quick add available. Sign out is in Settings.
   The header check dismisses the keyboard. The boxed check and More →
   Complete or Reopen toggle the bullet immediately. Try Undo, then open
   Commands after a word and cancel. The caret should return without a slash.
   Select a word to switch the bar to formatting. Try Bold twice, then zoom
   into a bullet and use Back. In Find, switch to Commands to browse actions.

`Bars.swift` hosts the screen in a `UINavigationController`. `index.tsx` lists the
buttons for reading, editing and selecting; iOS places them on top and bottom, or
along the edge of a sideways iPhone Duo, and animates them in place. They and the
SwiftUI keyboard bar send action IDs to the original editor handlers. Keep the DOM layout box for caret scrolling. Try selecting two rows,
opening the overflow menu, then Done. The row circles, editable title, rich
text, inline attachments and caret suggestions stay with the document.

`surface.ts` describes a sheet and its callbacks. `panels.ts` sends only the
display data to Swift and routes taps back to the current snapshot. A new
snapshot invalidates old taps. While typing, a small window of previous field
tokens stays valid within the same form so a results refresh won't drop keys.
This is a typed lab adapter, not yet a public editor API. A web component
publishes each native surface from web source as `<NativeView name model>`
(`src/host/native.ts`). The component of the same name under `views/` registers
its actions and values on commit and unregisters on unmount; a view missing on
either side fails the typecheck. Native controls no longer look up elements or
simulate clicks. `build.mjs` still replaces source snippets for the sign-in base
URL and the on-device demo (`data-bindings.mjs`), and stops when an anchor is
missing. Layout CSS still depends on the web markup and is outside the type
checker, so rebuild and exercise affected controls after web changes.

Use More → Settings for Appearance, Editor, Plugins and Data. Change Show indent
guides, reopen and check the other account. Enable Daily notes to show the
calendar button. The Start on Today preference also applies on cold launch.
Cold launch and Today while reading open at the day heading without creating a
blank bullet. Using Today while editing keeps the last-entry landing. Try a first
capture on an empty day, then reopen Quick Add, search for another destination
and cancel with text in the draft. The keyboard should stay up. Saving here
badges the plus. Saving elsewhere shows a message with a button to go there.
The week stays put while the outline scrolls. It follows your finger sideways to
another week, and a swipe down opens the month; More → Week actions does the same. A phone on its side has
no room for the days, so the bar shows only the month.
Back always goes up to the parent, and ends at Home. After opening a search
result, More → Back to search reopens the search.
Scroll a page's heading away and its name fades into the bar. Flick back before
it finishes: it should reverse from where it is. With Reduce Motion it only fades.
Turn on Spotlight or Scribble in Outline options and tap its named pill to exit.
Search for a word, choose Show in outline, and tap the filter to edit it.

The local Expo module in `modules/lab` requires a native build. Run `pod install`
in `ios` if reusing a prebuild created before this module was added. The module
hosts the live WKWebView in a UIKit sheet for Settings and the shared dialog,
drawer and side-sheet components. UIKit owns navigation items, search fields,
results, switches, steppers, sliders, calendar and action lists. SwiftUI owns the week
strip, filter and Focus controls. `Toast.swift` floats the web's toasts over the
outline or the open sheet. `symbols.ts` picks a row's SF Symbol from its web icon. The document still runs
queries, validation and mutations. It draws rich drafts, slide content, theme
previews and the custom color canvas. New forms need explicit registrations.
Closing a sheet delegates
to the original handler so it can refuse dismissal during a write. Nested panels
reuse the controller: a surface with `back` slides in over a still copy of the page
it came from, so taps and edge swipes use UIKit's own transition. This depends on React Native WebView's view hierarchy,
the editor's markup and the lab having one local document. Recheck focus,
rotation, picker handoffs and accessibility on device before considering a port.

In Data, import a small nested OPML fixture from Files, confirm the count and
open the imported branch. Copy as Markdown uses the iOS pasteboard. Save OPML
and ZIP to Files and inspect both. ZIP downloads the synced outline straight
to native cache and bypasses the JSON bridge. Check removed files in Manage
storage. Restore uses the original Home action. Delete now is permanent and
requires confirmation. Open a PDF attachment to preview it in PDFKit.
Locked or invalid PDFs still have the download action.

Copy link uses the normal `https://app.dotflowy.com/<id>` format. A local
fixture ID only resolves in the lab. Do not open fixture URLs on production.
Test incoming links with `xcrun simctl openurl booted dotflowy-lab://node/<id>`
using a real local ID. Only nodes in the current outline can open. Universal
Links require a signed app and associated domain configuration outside the lab.

## Interrupt one save

Start `node tools/expo/gate.mjs` on loopback port 8788 in the local simulator
setup. To send node writes through this fault injector, set `EXPO_PUBLIC_GATE=1`
**before building Release**. Create `.amp/in/orb-backup/` then touch `before`
or `after` inside it. The gate consumes one marker per phone write and holds
the request before forwarding or after commit. Terminate the app as soon as
the gate logs the hold (`xcrun simctl terminate booted local.dotflowy.lab`),
then `xcrun simctl launch booted local.dotflowy.lab`. Compare body hashes,
sequence numbers and browser rows. Try typing more while held. For a stale Add,
edit in the browser after terminating on `before` and before relaunching.

## Boundaries

Native owns the iOS session cookie, socket and account-checked node transport.
The Swift module checks the session against the signed-in account and pins
that cookie for allowlisted editor services. WebKit never receives the cookie.
Images use temporary blob URLs. Uploads show “Uploading…” and retain receipt
checks. Cancel stops a pending transfer but cannot undo a server commit. Check
Manage storage if the connection drops during cancellation. Signing out blocks
late ZIP exports from opening the share sheet. The paperclip opens
Photos or Files through Expo because WebKit's file menu competed with the
keyboard. Tap a downloaded document to open the iOS share sheet and save a
copy to Files. Picker and share transfers use base64 over Expo's JSON bridge,
limited to 25 MB per selection before encoding. Prefer small files due to
the extra in-memory copies.
The build also exposes just the web Settings sections
used by the editor. Billing, account management and external scripts are
deliberately excluded, so X widgets cannot load. Embed frames load only from
YouTube, Vimeo and Spotify. YouTube's player refuses a `file:` parent page
(Error 153), so the editor frames `https://dotflowy.com/embed/youtube`
(`landing/public/embed`), and that page frames the player. An X embed shows as
its link and stays saved as an embed. Framed pages cannot reach the native
bridge:
`patch-deps.mjs` (run by `npm install`, `node tools/expo/build.mjs` and the
prebuild config plugin in `tools/expo`) makes the WebView drop messages from
every frame except the bundled editor page in both Expo's DOM wrapper and
react-native-webview. Keep its anchors in step with those package versions. A
link preview or embed lookup request can still reach the network through the
Worker.

The DOM owns the tree, editor, sync cursor and mutations. The Vite build fixes
Better Auth's client origin for file URLs. Only the bundled DOM page may load.
The lab uses Expo's react-native-webview option and the existing draft watcher,
without starting the PWA offline worker. A single in-flight receipted write per
account can replay exactly. Stale, locked and node-limit refusals stay local for review.
Later typed words may need manual copying. Other ambiguous failures can block
boot. Seed writes, queued structural actions and unsubmitted native drafts have
no crash guarantee. Local copies survive sign-out, scoped by account.

Use only on a trusted personal device. Local recovery copies in WebKit are
not separately encrypted or cleared on logout. Delete the app to remove them
only after verifying all edits synced. Local fixtures use a separate app ID.
