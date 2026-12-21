# dotflowy

## 0.10.0

### Minor Changes

- abcdb64: Use `search --format compact --all` for indented notes without IDs or `search --format count` for the total number of matches.

## 0.9.1

### Patch Changes

- cee84c6: Document how to use `--source-url` with HTTPS links from any site and native Obsidian and Slack links.

## 0.9.0

### Minor Changes

- 1b5e47b: Run `dotflowy sources` to list the creators in your outline and their search queries. Use `--json` for structured results.
- 7fece53: Use `--source-service Gmail` when you know the original service but lack a direct link. Supply individual sources in a subtree and search by creator, service or link presence. Mirrors use the original note’s link instead of accepting `--source-url`.

## 0.8.1

### Patch Changes

- a482740: Update the CLI's Effect runtime and Node adapters to 4.2.1. Commands and JSON output stay the same.

## 0.8.0

### Minor Changes

- cf8b0d7: Pass `--source-url` with `--source-app Amp` when creating notes to link back to the original Amp conversation.

## 0.7.1

### Patch Changes

- 9160e38: The CLI now ships through npm only. If you installed a standalone binary, run `npm install --global dotflowy` and check that `command -v dotflowy` points to the npm install. Your saved login still works.

## 0.7.0

### Minor Changes

- 460eb40: Install the standalone CLI on Apple silicon Macs without Node or Bun. The `darwin-arm64` build uses macOS Keychain and includes a SHA-256 checksum and GitHub build attestation. It is ad hoc signed, not notarized by Apple. See [installation instructions](https://dotflowy.com/cli).

## 0.6.0

### Minor Changes

- 29dba51: Download a standalone Linux x64 (glibc) CLI from the GitHub Release without installing Node or Bun. It shares your existing login with the npm CLI. Verify the archive with its `.sha256` file before extracting it.

## 0.5.2

### Patch Changes

- bcb35b3: Clarify that `dotflowy search` matches whole tag names regardless of capitalization.

## 0.5.1

### Patch Changes

- e36194d: When a write might have succeeded, a server error like "unknown node" no longer hides the CLI's advice about what to check before retrying.

## 0.5.0

### Minor Changes

- ad06292: Add `update --bookmarked` and `update --no-bookmarked` for MCP bookmark support. Repeated pin requests preserve bookmark order, including on mirror instances.
- 3633e92: Show an update notice after a successful terminal command at most once every 24 hours. Redirected output, `--json`, CI, and `DOTFLOWY_NO_UPDATE_NOTIFIER=1` skip the check. `dotflowy upgrade` prints how to update without installing anything.

### Patch Changes

- 468081a: Document `site:` and link-domain matching for `dotflowy search`, which the server's search now supports.
- c3ba82d: Document the new search options: `word:` for whole words, `case:` for exact case, and `/pattern/` for regular expressions. `dotflowy search` gets them through the server's search.

## 0.4.0

### Minor Changes

- 08d46d9: Add feedback submission, private submission history with reference lookup, and admin-only feedback-inbox commands over MCP, with safe retry guidance for uncertain feedback delivery.

## 0.3.2

### Patch Changes

- 43d1bc9: Reduce CLI startup work by loading Node services directly instead of also loading unused platform integrations.

## 0.3.1

### Patch Changes

- 225d29a: Document expiring personal API keys through DOTFLOWY_TOKEN alongside OAuth and explain how to replace invalid or expired credentials.

## 0.3.0

### Minor Changes

- 41b3a5d: Commands that create nodes now send `sourceApp: "Dotflowy CLI"`, which the server requires. Pass `--source-app` to name another app, for example when an agent drives the CLI. Earlier CLI versions cannot create nodes once the server requires `sourceApp`; update to this version.

### Patch Changes

- f7249dc: Report permanent credential-lock filesystem failures immediately instead of waiting as though another process owns the lock.
- a2c5cc2: Support numbered node kinds in paginated search results and document creating and updating automatically numbered items.

## 0.2.0

### Minor Changes

- b143186: Add scoped, cursor-based, and safely aggregated paginated search options.
- 2a66ed4: Accept Embed kind in structured node responses. Create an Embed with `--kind embed` and a single HTTPS URL.
- 937697a: Expose node lock state and reject CLI or MCP mutations that would alter a locked subtree.

### Patch Changes

- 0893622: Report the installed package version in the CLI and MCP client after a release.
- 48fa52b: Document npm installation of the published CLI.
- b9a292b: Upgrade Effect and its Node platform packages to the stable v4 release.

## 0.1.0

### Minor Changes

- Initial release of the Dotflowy CLI with full MCP tool access, browser login,
  OS credential storage, and JSON output for scripts.
