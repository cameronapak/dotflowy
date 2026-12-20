# Read Effect source from the installed release

`bun run effect:src` prints the installed package root. Effect v4 ships its agent guide (`AGENTS.md`), worked examples (`ai-docs/src/`) and TypeScript implementations (`src/`) together. A frozen install makes all three available offline and updates them together when the dependency changes. Read them directly and import only from the public package exports.

For upstream tests missing from the package, use `packages/effect/test/` in the matching `effect@<version>` tag of [Effect-TS/effect](https://github.com/Effect-TS/effect). Get the version with `bun -p 'require("effect/package.json").version'`. If the tag is unavailable, use the installed source rather than assuming main matches.

This replaces the machine-global opensrc cache. The old `effect-smol` checkout tracked a branch, and even a versioned npm lookup can fall back to the default branch when opensrc misses the release tag. Keep the source out of git: the earlier 154 MB subtree mixed roughly 2,000 upstream files into Dotflowy searches.
