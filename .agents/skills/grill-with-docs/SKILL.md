---
name: grill-with-docs
description: Interviews the user about a plan or design in rounds and records agreed terminology and architectural decisions.
disable-model-invocation: true
---

Use `/domain-modeling` to record agreed terms in `CONTEXT.md` and architectural decisions in `docs/adr/` as they settle.

1. Trace the proposed change through the code and existing decisions. Look up facts yourself and own technical choices under `AGENTS.md`.
2. Group the decisions that need the user's input by dependency. In each round, number all questions that can be answered independently now. Recommend an answer to each and explain the tradeoff. Wait for the answers.
3. Revisit the remaining questions after each round. Drop branches the answers ruled out and ask newly unblocked questions together. If the user prefers one question at a time, keep the same dependency order.
4. When no open decisions remain, summarize the agreed scope and ask for confirmation before implementing.
