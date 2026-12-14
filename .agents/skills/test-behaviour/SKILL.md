---
name: test-behaviour
description: "Reproduces intermittent failures and chooses how to prove Dotflowy behavior when adding, reviewing, or pruning tests. Covers independent expectations, generated histories, failure injection, and mutation checks."
---

# Prove a behavior

Name a change that would break something a user relies on while still compiling. State the observable difference between correct and broken behavior before writing the assertion. Follow [Dotflowy's testing rules](../../../CONTRIBUTING.md#testing) for the lightest test lane and what belongs in the suite.

## When a failure is intermittent

Record the failing command, revision, runtime and first incorrect observation. Compare a failing run with a passing control on the same build. Isolate one variable at a time: for example, hold a reply with a fixture rather than increasing a timeout. Check whether the app-only fixture or real Worker served the request. If a run stalls under load, check the [orb budget](../../../CONTRIBUTING.md#test-within-a-medium-orbs-budget) before changing product deadlines.

Leave a short reproducer with the evidence that ruled out the closest alternative. If the failure never reproduced, report the attempts and what remains unknown. A green retry alone does not establish a fix.

## Choose the evidence

- **One boundary or transformation:** Extend the nearest Bun workflow with an input that distinguishes the two outcomes. In `src/data/opml-export.test.ts`, a plain title survives removal of XML escaping. `R&D <plan>` must produce `R&amp;D &lt;plan&gt;` inside the title. Use a literal expectation independent of the serializer. A round trip alone can hide matching mistakes.
- **A rule across many inputs:** Enumerate a small finite domain. Otherwise generate valid inputs and assert a property, such as every child appearing exactly once under its parent. Include an asymmetric case: a reversed list still has the right count and members. Keep the smallest failing input or the seed and replay path.
- **History changes the answer:** Generate commands and compare observations after each step against a smaller model that does not call the production planner. Follow `src/data/api-model.test.ts` for Effect `Arbitrary.checkEffect` with Bun. Control which sends complete or fail instead of sleeping.
- **A contract between programs:** Exercise both real ends in `contract/`. Keep malformed transport cases in `cli/test/process.test.ts`. See [add-a-capability](../add-a-capability/SKILL.md) for the distinction between a sent command and a committed change.
- **Timing or persistence:** Hold one event while another proceeds. For example, delay the HTTP acknowledgement while socket echoes continue. Check what the user can actually see and undo, then introduce a peer edit as a control. A cursor advance alone proves neither visibility nor persistence. Use `e2e/worker-browser/workflow.spec.ts` when the real Worker matters and [durability](../durability/SKILL.md) to choose the interruption. Verify persisted state after reload without reseeding.

## Show that the check can fail

For a bug fix, run the reproducer before and after the fix. For a coverage gap, temporarily introduce one plausible fault locally. Run the existing check, then the stronger check against the same fault. Confirm the failure identifies the wrong outcome rather than a broken fixture, compilation error, or unrelated timeout. Restore only your fault, verify the production diff, and rerun the same check.

Keep the smallest input or assertion that catches the missed regression. If another check already catches it, report the evidence without duplicating coverage. Separate what the test observed from what it cannot prove.

Adapted from Ratstack's [test-behaviour](https://ratstack.sh/skills/test-behaviour) and [investigate-a-failure](https://ratstack.sh/skills/investigate-a-failure).
