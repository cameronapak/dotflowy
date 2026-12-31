# Dotflowy Blood experiment

For Blood work, including reviews, read [Blood’s official skill](https://github.com/anomalyco/blood/blob/dev/skills/blood/SKILL.md) first. Include this link and the same requirement in every Blood subagent brief and child thread, including Opus 5.6 critiques. Separate checkouts do not inherit this directory.

Compare `blood --version` and `workspace.blood` with the guide’s snapshot. Verify differences with the pinned compiler before adopting newer syntax. Before adding a reusable Blood helper, run `blood pkg search <keyword>` and `blood map --sig 'std.*<keyword>*'`. For Blood changes run `blood test`, `blood check`, `blood lint` and build the affected targets. Tests alone can skip an entry point.

Use synthetic outlines. Keep the shared rules in Blood and verify the affected hosts separately. A simulator result is not a device result.
