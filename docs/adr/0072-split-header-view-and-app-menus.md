# Split header overflow into View and App menus

The single More menu mixed outline actions with account and help links. Split
it into a sliders-triggered **View menu** and an avatar-triggered **App menu**.
Their accessible names are **View options** and **Account and help**. Keep
Cmd+K on narrow screens; breadcrumbs
truncate before controls disappear. Both triggers stay ghost-only, following
[ADR 0050](./0050-header-toggle-button-states.md).

On desktop, reserve the left group for Home and the current path. Today is
a shortcut, not an ancestor. Keep its calendar icon with Search, View and
Account on the right, even when zoomed into another page. The two
groups share the phone dock's opaque surface and shadow. Anchor short menus
to their buttons so the pointer stays near the action. Search and Quick add
keep centered dialogs for keyboard input. At Home, omit the whole left group
and keep the action group right-aligned. Desktop typing suggestions (`/`, `#`, `[[`) and bullet actions
share the header menus' rounded surface and row highlights. Typing suggestions
still leave keyboard focus in the editor.

On desktop, View opens a Node actions submenu for the zoomed node (ADR 0094).
Home and dates without a node have no such target. The submenu keeps the long
list of node commands out of the way of the display toggles.

The View menu groups Bookmark this page, Copy as Markdown, Collapse all, and Expand all above a
separator, then Show completed, Spotlight mode, and plugin display toggles.
Bookmark this page replaces the header bookmark star and its trailing separator.
It toggles the current page's bookmark, shows a check mark when bookmarked, and
is hidden at Home, where there is no page node. Losing the header's at-a-glance
bookmark signal is accepted for a lighter narrow-screen header: bookmark state
does not alter the view and is low stakes ([ADR 0050](./0050-header-toggle-button-states.md)).
Actions keep their current zoom-root scope. On a zoomed page, a ghost Play
button beside Search starts Present this page on desktop, so View omits it. Narrow screens keep
it in More to leave room for the breadcrumb. Home and empty date routes have
no page node to present, so they keep the shorter toolbar.
The App menu groups Settings, Membership and Install Dotflowy above What's new
(with unread count) and feedback. On desktop, About Dotflowy groups GitHub,
Terms and Privacy Policy in a submenu. On phones these stay full-size rows in
More so they need no second sheet. Sign out has its own row below a divider.
The unread dot moves to the avatar.
Both menus use anchored desktop menus and sheets below 768px, as specified in
[ADR 0066](./0066-narrow-screen-menu-drawers.md).

Keep installation user-initiated. The homepage's browser-owned `<install>`
targets the app manifest directly to avoid an extra cross-origin permission
prompt. Its fallback and the footer link open `app.dotflowy.com/#install`
before sign-in so Safari saves the app, not the marketing page. In the app,
call `navigator.install()` or a deferred `beforeinstallprompt` during the tap.
Only the instructions wait for the mobile sheet to close. Hide the action in
installed windows, including [the desktop overlay](./0092-integrated-pwa-title-bar.md).

Offer installation once in the signed-in outline after three distinct local
days and at least one undoable edit. Wait for six seconds without typing and
stay out of Focus sessions, Spotlight, and touch editing. Remember the offer
when it appears, so ignoring it works just like choosing Not now. Keep the
visit dates and edit flag per account in this browser, and the seen flag per
browser. An installed window or manual install request also retires the offer.
Browsers don't reliably disclose installations in other tabs or profiles.

Undo and Redo stay in Cmd+K, keyboard shortcuts, and the mobile editing bar,
not either menu. Apple Shortcut setup stays in Settings > Experimental.
A compact single menu and customizable pinning add complexity without this
clear separation, so neither is part of this change.

The avatar uses the session's image, then the email initial, then a user icon.
Missing or broken photos use the same fallback. Requests send no referrer.
Google linking copies the provider's name and image through Better Auth's
`updateUserInfoOnLink`, without changing the local email or verification state.
Previously linked accounts can reconnect Google to populate a missing photo.
There is no backfill or new profile field. Do not enable
`overrideUserInfoOnSignIn`: in Better Auth 1.6.33 it also overwrites the local
email, including after a different-email explicit link. Signup and linking
eligibility remain unchanged; the name update on linking is accepted.

**Mobile navigation amendment ([ADR 0076](./0076-mobile-navigation-dock.md)).**
Below 768px, the View and App menus share one **More** menu in a glass toolbar,
View items first, then an Account and help section. The unread dot moves to the
More trigger. Search opens the command center, Quick-add is the trailing
prominent action, and Search this view (Filter this view before [ADR 0089](./0089-one-search-box.md)) is the View section's first row. Home
and Today are labelled dock destinations. Desktop keeps the two menus and the
controls described above.

**Admin amendment ([ADR 0090](./0090-admin-navigation.md)).** When the server
says the session is an admin, the App menu shows **Admin** below Settings, on
desktop and in the phone More menu. Everyone else sees the list above.
