import { expect, test, type Page } from "@playwright/test";

import {
  openSeededOutline,
  placeCaret,
  seedOutline,
  text,
  type SeedNode,
} from "./fixtures";

// Node mirrors (ADR 0022), slice 2c: full editing parity INSIDE a mirror. Stage 1
// shipped render + the field split; 2a/2b made focus + caret nav path-addressed.
// 2c makes STRUCTURAL edits behave per the field split -- position ops target the
// INSTANCE, content + child inserts target the SOURCE -- and lands focus in the
// instance the user was editing (never teleporting to the source's far copy).
//
// Tree (display order, nothing collapsed):
//   A  "alphasource"
//     a1 "childone"
//     a2 "childtwo"
//   P  "project"
//     M  (mirrorOf=A)  -> windows a1, a2
//
// So a1/a2 each render TWICE: once under the real source A (document order first =
// nth(0)) and once windowed under the mirror M (nth(1)). Text is space-free so
// `toHaveText` (which normalizes whitespace) compares exactly.
const MIRROR_TREE: SeedNode[] = [
  { id: "A", parentId: null, prevSiblingId: null, text: "alphasource" },
  { id: "P", parentId: null, prevSiblingId: "A", text: "project" },
  { id: "a1", parentId: "A", prevSiblingId: null, text: "childone" },
  { id: "a2", parentId: "A", prevSiblingId: "a1", text: "childtwo" },
  {
    id: "M",
    parentId: "P",
    prevSiblingId: null,
    text: "placeholder",
    mirrorOf: "A",
  },
];

const focused = (page: Page) => page.locator(".node-text:focus");

for (const mirrored of [false, true]) {
  test(`menu navigation preserves the ${mirrored ? "mirror" : "source"} subtree selection and deletion skips it`, async ({
    page,
  }) => {
    const target = mirrored ? "M" : "A";
    await seedOutline(page, [
      ...(mirrored
        ? [
            {
              id: "M",
              parentId: null,
              prevSiblingId: null,
              text: "",
              mirrorOf: "A",
            },
          ]
        : []),
      {
        id: "A",
        parentId: null,
        prevSiblingId: mirrored ? "B" : null,
        text: "Source",
      },
      { id: "child", parentId: "A", prevSiblingId: null, text: "Child" },
      { id: "deep", parentId: "child", prevSiblingId: null, text: "Deep" },
      { id: "B", parentId: null, prevSiblingId: target, text: "After" },
    ]);
    await openSeededOutline(page, { anchorId: target });
    await placeCaret(text(page, target), "end");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(
      page.getByRole("menuitem", { name: /^Copy link/ }),
    ).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(
      page.getByRole("menuitem", { name: /^Move(?! up| down| to)/ }),
    ).toBeFocused();
    await expect(page.locator(`li[data-node-id="${target}"]`)).toHaveAttribute(
      "data-selected",
      "top",
    );

    // No row exists above this selection. Deletion must use the below fallback,
    // not a windowed child whose render path disappears with its mirror.
    await page.keyboard.press("Backspace");
    await expect(text(page, target)).toHaveCount(0);
    await expect(text(page, "B")).toBeFocused();
    if (mirrored) {
      await expect(text(page, "A")).toHaveText("Source");
      await expect(text(page, "deep")).toHaveCount(1);
    }

    await page.keyboard.press("ControlOrMeta+z");
    await expect(text(page, target)).toBeVisible();
    await expect(text(page, "deep")).toHaveCount(mirrored ? 2 : 1);
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const path = "/src/data/history.ts";
          return (await import(path)).getHistoryState().canRedo;
        }),
      )
      .toBe(true);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(text(page, target)).toHaveCount(0);
    await expect
      .poll(async () => {
        const nodes: SeedNode[] = await page.evaluate(async () =>
          (await fetch("/api/nodes")).json(),
        );
        return nodes.map((node) => node.id).sort();
      })
      .toEqual(mirrored ? ["A", "B", "child", "deep"] : ["B"]);
    await page.reload();
    await text(page, "B").waitFor({ state: "visible" });
    await expect(text(page, "B")).toBeVisible();
    await expect(text(page, target)).toHaveCount(0);
  });
}

// The flat-list order of node ids as rendered (document order === visible order).
// A windowed source child appears twice, so the same id repeats -- exactly what
// lets us prove a reorder lands in BOTH the source and the mirror.
const nodeOrder = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll("li[data-node-id]")).map((li) =>
      li.getAttribute("data-node-id"),
    ),
  );

async function load(page: Page, tree: SeedNode[]) {
  await seedOutline(page, tree);
  await openSeededOutline(page, { anchorId: "A" });
}

// The DEV structural-write tripwire only console.errors "sibling-chain invariant
// broken"; collect those so a test can assert it stayed silent.
function watchChainErrors(page: Page): string[] {
  const chainErrors: string[] = [];
  page.on("console", (msg) => {
    if (
      msg.type() === "error" &&
      msg.text().includes("sibling-chain invariant broken")
    )
      chainErrors.push(msg.text());
  });
  return chainErrors;
}

test("Enter-split inside a mirror splits the source and lands focus under the mirror", async ({
  page,
}) => {
  await seedOutline(page, MIRROR_TREE);
  await openSeededOutline(page, { anchorId: "A" });
  await expect(text(page, "a1")).toHaveCount(2);

  // Split the WINDOWED copy of a1 (under M) at "child|one". The split edits the
  // real node a1, so it shows in BOTH instances; the tail seeds a new sibling.
  await text(page, "a1").nth(1).click();
  await placeCaret(text(page, "a1").nth(1), 5);
  await page.keyboard.press("Enter");

  // a1 truncated to "child" in every instance.
  await expect(text(page, "a1").nth(0)).toHaveText("child");
  await expect(text(page, "a1").nth(1)).toHaveText("child");
  // The new "one" node windows into both instances (real under A + under M).
  const ones = page.locator(".node-text").filter({ hasText: /^one$/ });
  await expect(ones).toHaveCount(2);
  // Focus landed on the WINDOWED copy (doc order: nth(0)=under source, nth(1)=
  // under the mirror), NOT the source's row -- no cross-instance focus bleed.
  await expect(ones.nth(1)).toBeFocused();

  // Paste reuses its post-write index for seam and focus. A transport failure
  // must not send the caret to the source or duplicate nodes on retry.
  await page.waitForLoadState("networkidle");
  let attempts = 0;
  await page.route("**/api/nodes", async (route) => {
    if (route.request().method() === "POST" && ++attempts === 1) {
      await route.abort("internetdisconnected");
      return;
    }
    await route.fallback();
  });
  await placeCaret(ones.nth(1), "end");
  await ones.nth(1).evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "part\nlast");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const last = page.locator(".node-text").filter({ hasText: /^last$/ });
  await expect(last).toHaveCount(2);
  await expect(last.nth(1)).toBeFocused();
  await expect.poll(() => attempts).toBe(2);
  await page.waitForLoadState("networkidle");
  await page.reload();
  await text(page, "A").waitFor({ state: "visible" });
  await expect(last).toHaveCount(2);
  expect(
    await page.evaluate(
      async () => (await (await fetch("/api/nodes")).json()).length,
    ),
  ).toBe(7);
});

test("Enter at the end of a mirror's own row adds a child to the source", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);

  // The mirror row shows the SOURCE's text; pressing Enter at its end dives in,
  // adding a child to the source (windows into every instance), not a local
  // sibling next to the mirror.
  await expect(text(page, "M")).toHaveText("alphasource");
  await text(page, "M").click();
  await placeCaret(text(page, "M"), "end");
  await page.keyboard.press("Enter");
  await page.keyboard.type("newkid");

  // "newkid" now exists under the real source A AND windowed under M.
  const kids = page.locator(".node-text").filter({ hasText: /^newkid$/ });
  await expect(kids).toHaveCount(2);
  await expect(kids.nth(1)).toBeFocused(); // editing instance keeps focus
});

test("Enter at the START of a mirror's own row makes room beside the INSTANCE", async ({
  page,
}) => {
  // The mirror redirect (`caretAtEnd = isMirrorRow || ...`) exists to stop a
  // SPLIT from stranding the source's tail on a local node. The insert-above
  // arm is checked BEFORE it, and rightly so: it writes nothing to the source
  // and positions the new empty node beside the INSTANCE -- position is the
  // instance's side of the field split (ADR 0022). M is P's head child, so
  // this also runs the null-afterId head insert; guard the DEV chain tripwire.
  const chainErrors = watchChainErrors(page);
  await load(page, MIRROR_TREE);
  await expect(text(page, "a1")).toHaveCount(2);

  await text(page, "M").click();
  await placeCaret(text(page, "M"), "start");
  await page.keyboard.press("Enter");

  // The source is untouched -- its own row and the mirror's window on it both
  // still read the full text (a split here would have moved it).
  await expect(text(page, "A")).toHaveText("alphasource");
  await expect(text(page, "M")).toHaveText("alphasource");
  // Focus never left the row the user was editing.
  await expect(text(page, "M")).toBeFocused();

  // Exactly ONE blank appeared, directly above the mirror under P. A write
  // aimed at the CONTENT id would instead have put one above the source (or
  // both), so the full ordered read is the assertion that catches it.
  await expect
    .poll(() => page.locator(".outline-row .node-text").allTextContents())
    .toEqual([
      "alphasource", // source A
      "childone",
      "childtwo",
      "project", // P
      "", // the new blank, beside the instance
      "alphasource", // mirror M, windowing A
      "childone",
      "childtwo",
    ]);
  await expect(page.locator("li[data-node-id]").nth(4)).toHaveAttribute(
    "data-parent-id",
    "P",
  );
  expect(chainErrors).toEqual([]);
});

test("indent + outdent inside a mirror restructures the source in every instance", async ({
  page,
}) => {
  // Gate the structural-write invariant: indent/outdent must never produce a
  // self-referencing sibling chain (the DEV tripwire in structural.ts). This is
  // the regression guard for the indent fix -- the tripwire only logs, so we
  // assert it stayed silent.
  const chainErrors = watchChainErrors(page);
  await load(page, MIRROR_TREE);

  // Tab on the windowed a2 indents it under a1. a2 is a real node, so its parent
  // changes everywhere -- both copies now hang under a1.
  await text(page, "a2").nth(1).click();
  await expect(text(page, "a2").nth(1)).toBeFocused();
  await page.keyboard.press("Tab");

  await expect(page.locator('li[data-node-id="a2"]').nth(0)).toHaveAttribute(
    "data-parent-id",
    "a1",
  );
  await expect(page.locator('li[data-node-id="a2"]').nth(1)).toHaveAttribute(
    "data-parent-id",
    "a1",
  );
  // Focus stayed on the windowed a2 (the editing instance), not the source copy.
  await expect(text(page, "a2").nth(1)).toBeFocused();

  // Shift+Tab outdents it back to a child of A, again in both instances.
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator('li[data-node-id="a2"]').nth(0)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  await expect(page.locator('li[data-node-id="a2"]').nth(1)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  await expect(text(page, "a2").nth(1)).toBeFocused();

  expect(chainErrors).toEqual([]);
});

test("Tab on a node whose PREV SIBLING is a mirror parents it into the SOURCE, not the vanishing instance", async ({
  page,
}) => {
  // The reported bug: indenting under a mirror sent the node under the INSTANCE
  // id, whose row windows the SOURCE's children and never the node -> it
  // disappeared. The drag path resolved the mirror boundary; keyboard indent
  // did not. Fix: `indent(index, id, resolveMirror)` parents into the source,
  // so the node windows into every instance (matching drag). Guard the chain
  // tripwire too -- a bad reparent could tear the sibling chain.
  const chainErrors = watchChainErrors(page);

  // X sits directly after the mirror M under P, so X's prev sibling IS the
  // mirror instance -- the exact trigger.
  const tree: SeedNode[] = [
    { id: "A", parentId: null, prevSiblingId: null, text: "alphasource" },
    { id: "P", parentId: null, prevSiblingId: "A", text: "project" },
    { id: "a1", parentId: "A", prevSiblingId: null, text: "childone" },
    {
      id: "M",
      parentId: "P",
      prevSiblingId: null,
      text: "ph",
      mirrorOf: "A",
    },
    { id: "X", parentId: "P", prevSiblingId: "M", text: "extranode" },
  ];
  await load(page, tree);
  await expect(page.locator('li[data-node-id="X"]')).toHaveCount(1);

  // Tab X. It must parent into A (M's source), NOT the instance id.
  await text(page, "X").click();
  await expect(text(page, "X")).toBeFocused();
  await page.keyboard.press("Tab");

  // X is still here (not vanished) and now windows into BOTH instances: the
  // real copy under source A and the windowed copy under mirror M -- so it
  // renders twice, both parented to the content node A.
  await expect(page.locator('li[data-node-id="X"]')).toHaveCount(2);
  await expect(page.locator('li[data-node-id="X"]').nth(0)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  await expect(page.locator('li[data-node-id="X"]').nth(1)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  // Focus survived on X (never dropped into the void).
  await expect(focused(page)).toHaveText("extranode");
  expect(chainErrors).toEqual([]);
});

test("edge reparent (Cmd+Shift+Up) into a mirror UNCLE lands in the source, not the vanishing instance", async ({
  page,
}) => {
  // moveUp at the first-child edge reparents into the parent's PREVIOUS sibling
  // (the "uncle"). When that uncle is a mirror, the same boundary applies as Tab:
  // land in the SOURCE so the node windows into every instance, never under the
  // instance id (which would orphan it).
  const chainErrors = watchChainErrors(page);

  // Q's prev sibling is the mirror M; X is Q's FIRST child, so Cmd+Shift+Up on X
  // hits the edge and reparents into the uncle M -> its source A.
  const tree: SeedNode[] = [
    { id: "A", parentId: null, prevSiblingId: null, text: "alphasource" },
    { id: "P", parentId: null, prevSiblingId: "A", text: "project" },
    { id: "a1", parentId: "A", prevSiblingId: null, text: "childone" },
    {
      id: "M",
      parentId: "P",
      prevSiblingId: null,
      text: "ph",
      mirrorOf: "A",
    },
    { id: "Q", parentId: "P", prevSiblingId: "M", text: "queue" },
    { id: "X", parentId: "Q", prevSiblingId: null, text: "extranode" },
  ];
  await load(page, tree);
  await expect(page.locator('li[data-node-id="X"]')).toHaveCount(1);

  await text(page, "X").click();
  await expect(text(page, "X")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+ArrowUp");

  // X windows into both instances now (child of source A, appended after a1).
  await expect(page.locator('li[data-node-id="X"]')).toHaveCount(2);
  await expect(page.locator('li[data-node-id="X"]').nth(0)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  await expect(page.locator('li[data-node-id="X"]').nth(1)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  await expect(focused(page)).toHaveText("extranode");
  expect(chainErrors).toEqual([]);
});

test("multi-select Tab under a mirror indents the whole run into the source (indentManyNodes)", async ({
  page,
}) => {
  // The selection-mode Tab path (indentManyNodes) derives its target the same
  // way single indent does -- the run's prev sibling. A mirror there must
  // redirect the entire run to the source, not strand it under the instance.
  const chainErrors = watchChainErrors(page);

  // X, Y are a contiguous run under P whose prev sibling (the node before the
  // run) is the mirror M.
  const tree: SeedNode[] = [
    { id: "A", parentId: null, prevSiblingId: null, text: "alphasource" },
    { id: "P", parentId: null, prevSiblingId: "A", text: "project" },
    { id: "a1", parentId: "A", prevSiblingId: null, text: "childone" },
    {
      id: "M",
      parentId: "P",
      prevSiblingId: null,
      text: "ph",
      mirrorOf: "A",
    },
    { id: "X", parentId: "P", prevSiblingId: "M", text: "extraone" },
    { id: "Y", parentId: "P", prevSiblingId: "X", text: "extratwo" },
  ];
  await load(page, tree);
  await expect(page.locator('li[data-node-id="X"]')).toHaveCount(1);
  await expect(page.locator('li[data-node-id="Y"]')).toHaveCount(1);

  // Select the run X..Y: focus X, first Shift+Down selects X, second extends to
  // Y. Both roots now carry the selection edge (top/bottom) -- proves the
  // MULTI-node path (indentManyNodes), not single indent.
  await text(page, "X").click();
  await placeCaret(text(page, "X"), "end");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(page.locator('li[data-node-id="X"]')).toHaveAttribute(
    "data-selected",
    "top",
  );
  await expect(page.locator('li[data-node-id="Y"]')).toHaveAttribute(
    "data-selected",
    "bottom",
  );

  await page.keyboard.press("Tab");

  // The whole run landed under the source A and windows into both instances.
  await expect(page.locator('li[data-node-id="X"]')).toHaveCount(2);
  await expect(page.locator('li[data-node-id="Y"]')).toHaveCount(2);
  await expect(page.locator('li[data-node-id="X"]').nth(0)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  await expect(page.locator('li[data-node-id="Y"]').nth(0)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  await expect(page.locator('li[data-node-id="X"]').nth(1)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  await expect(page.locator('li[data-node-id="Y"]').nth(1)).toHaveAttribute(
    "data-parent-id",
    "A",
  );
  expect(chainErrors).toEqual([]);
});

test("Tab on a node whose prev sibling is a mirror OF ITSELF is a safe no-op (cycle guard)", async ({
  page,
}) => {
  // Mirror resolution turns the prev-sibling id into its SOURCE. If that prev
  // sibling is a mirror of the moving node itself (or a descendant), the source
  // resolves back to the node -> parenting it under itself corrupts the tree.
  // `indent` splices raw (not via moveNode), so it must guard the way moveNode
  // does. This proves the guard: Tab is refused, X stays put, chain intact.
  const chainErrors = watchChainErrors(page);

  // M mirrors X and sits directly before it, so X's prev sibling resolves to X.
  const tree: SeedNode[] = [
    { id: "A", parentId: null, prevSiblingId: null, text: "alphasource" },
    { id: "P", parentId: null, prevSiblingId: "A", text: "project" },
    {
      id: "M",
      parentId: "P",
      prevSiblingId: null,
      text: "ph",
      mirrorOf: "X",
    },
    { id: "X", parentId: "P", prevSiblingId: "M", text: "targetnode" },
  ];
  await load(page, tree);
  await expect(page.locator('li[data-node-id="X"]')).toHaveCount(1);

  await text(page, "X").click();
  await expect(text(page, "X")).toBeFocused();
  await page.keyboard.press("Tab");

  // No-op: X is still a single row under P, never self-parented, chain clean.
  await expect(page.locator('li[data-node-id="X"]')).toHaveCount(1);
  await expect(page.locator('li[data-node-id="X"]')).toHaveAttribute(
    "data-parent-id",
    "P",
  );
  await expect(focused(page)).toHaveText("targetnode");
  expect(chainErrors).toEqual([]);
});

test("deleting a mirror instance removes only that instance, not the source", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);
  await expect(text(page, "a1")).toHaveCount(2);

  // Delete the mirror's own row. The keymap hands the command the SOURCE's id,
  // but the delete targets the focused INSTANCE -- so the mirror goes and the
  // source survives (promote-on-source-delete is Stage 3, not this).
  await text(page, "M").click();
  await expect(text(page, "M")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+Backspace");

  await expect(page.locator('li[data-mirror="instance"]')).toHaveCount(0);
  await expect(text(page, "A")).toBeVisible();
  // a1/a2 now render once -- only under the surviving source.
  await expect(text(page, "a1")).toHaveCount(1);
  await expect(text(page, "a2")).toHaveCount(1);
});

test("selecting a mirror selects the INSTANCE, so delete removes only the mirror", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);
  await expect(text(page, "a1")).toHaveCount(2);

  // Enter node selection on the mirror's own row (Shift+Down from line end is
  // the direction-agnostic single-node entry). Pre-2e the keymap selected the
  // SOURCE's id (content), so the SOURCE row lit up and a select+delete removed
  // the source, orphaning every instance ("deletes both"). It must select the
  // INSTANCE: the mirror row carries the edge, the source row does not.
  await text(page, "M").click();
  await placeCaret(text(page, "M"), "end");
  await page.keyboard.press("Shift+ArrowDown");
  // M windows a1/a2, so the windowed-subtree-tint fix (2e-2) covers all three
  // rows -- the slab rounds at M (top) and a2's windowed copy, its last visible
  // descendant (bottom), not just at M alone.
  await expect(page.locator('li[data-node-id="M"]')).toHaveAttribute(
    "data-selected",
    "top",
  );
  await expect(text(page, "a1").nth(1)).toBeVisible(); // sanity: nth(1) is the windowed copy
  await expect(page.locator('li[data-node-id="a1"]').nth(1)).toHaveAttribute(
    "data-selected",
    "middle",
  );
  await expect(page.locator('li[data-node-id="a2"]').nth(1)).toHaveAttribute(
    "data-selected",
    "bottom",
  );
  // No cross-instance bleed: the real source A and its OWN (canonical) a1/a2
  // rows are a totally different branch of the walk, never covered.
  await expect(page.locator('li[data-node-id="A"]')).not.toHaveAttribute(
    "data-selected",
    /.*/,
  );
  await expect(
    page.locator('li[data-node-id="a1"]').nth(0),
  ).not.toHaveAttribute("data-selected", /.*/);
  await expect(
    page.locator('li[data-node-id="a2"]').nth(0),
  ).not.toHaveAttribute("data-selected", /.*/);

  // Menu arrows preserve the instance selection. Escape restores its caret;
  // subsequent editor arrows stay in this instance, never its source copy.
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: /^Copy link/ }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: /^Move(?! up| down| to)/ }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(text(page, "M")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(text(page, "a1").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(text(page, "a2").nth(1)).toBeFocused();
  await placeCaret(text(page, "M"), "end");
  await page.keyboard.press("Shift+ArrowDown");

  // Delete the selection (selection-mode Backspace). Only the mirror goes; the
  // source and its children survive, now rendering once.
  await page.keyboard.press("Backspace");
  await expect(page.locator('li[data-mirror="instance"]')).toHaveCount(0);
  await expect(text(page, "A")).toBeVisible();
  await expect(text(page, "a1")).toHaveCount(1);
  await expect(text(page, "a2")).toHaveCount(1);
});

test("deleting a SOURCE that has a live mirror is blocked (no orphaned instances)", async ({
  page,
}) => {
  await load(page, MIRROR_TREE);
  await expect(text(page, "a1")).toHaveCount(2); // source + windowed under M

  // Try to delete the real source A. Removing it would strand the mirror M
  // (promote-on-delete is Stage 3), so the core blocks it: A and the mirror
  // both survive, and a1/a2 still render twice.
  await text(page, "A").click();
  await placeCaret(text(page, "A"), "start");
  await page.keyboard.press("ControlOrMeta+Shift+Backspace");

  await expect(text(page, "A")).toBeVisible();
  await expect(page.locator('li[data-mirror="instance"]')).toHaveCount(1);
  await expect(text(page, "a1")).toHaveCount(2);
  await expect(text(page, "a2")).toHaveCount(2);
});

test("zoom morph names ONE element when a source and its mirror are both visible (no duplicate view-transition-name)", async ({
  page,
}) => {
  // Dogfood crash repro. pivotId is a node id; the old `content.id === pivotId`
  // tagged the source's OWN row AND every visible mirror row with
  // `view-transition-name: zoom-target`. That name must be unique per document,
  // so the duplicate logged a console error and the next zoom threw "Transition
  // was aborted". Pivot is now keyed by the per-instance rowKey, so only the
  // source's canonical row morphs (key === id); mirror rows never collide.
  const morphErrors: string[] = [];
  page.on("console", (msg) => {
    if (
      msg.type() === "error" &&
      /duplicate view-transition-name|Transition was aborted/.test(msg.text())
    )
      morphErrors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    if (
      /Transition was aborted|duplicate view-transition-name/.test(err.message)
    )
      morphErrors.push(err.message);
  });

  await load(page, MIRROR_TREE);
  await expect(text(page, "a1")).toHaveCount(2); // source + windowed under M

  // Zoom INTO the source A (bullet click -> A becomes the title), then back OUT
  // one level (Mod+,). Zooming out sets the morph pivot to A while rooting at the
  // top, so A's own row AND the mirror M (which windows A) are both visible with
  // pivotId === A -- the exact collision the user hit.
  await page.locator('li[data-node-id="A"] .bullet').first().click();
  await expect(page.locator(".zoomed-title-text")).toHaveText("alphasource");
  await page.keyboard.press("ControlOrMeta+Comma");

  // Back at the top level with both rows visible. The source's row carrying the
  // morph name proves pivotId === A took effect (precondition -- fails loudly if
  // the zoom-out didn't land, so the assertions below can't false-green).
  await expect(text(page, "A")).toBeVisible();
  await expect(page.locator('li[data-mirror="instance"]')).toHaveCount(1);
  await expect(text(page, "A")).toHaveAttribute("style", /zoom-target/);

  // Exactly ONE element carries the morph name, and it is NOT the mirror row.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Array.from(
            document.querySelectorAll<HTMLElement>(".node-text"),
          ).filter((el) => el.style.viewTransitionName === "zoom-target")
            .length,
      ),
    )
    .toBe(1);
  await expect(text(page, "M")).not.toHaveAttribute("style", /zoom-target/);
  expect(morphErrors).toEqual([]);
});

test("dragging a windowed child inside a mirror reorders the SOURCE in every instance (2d)", async ({
  page,
}) => {
  // The structural-write tripwire only console.errors; assert it stayed silent
  // (a reorder that read a stale post-update index would tear the chain).
  const chainErrors = watchChainErrors(page);
  // Three children so the drop lands UNAMBIGUOUSLY off the top: dropping the
  // grabbed a1 past every row puts it after a2/a3 -- no longer first -- which
  // survives the virtualizer's estimate-vs-measured geometry offset (the reason
  // a precise gap can't be aimed from a synthetic-pointer test).
  const tree: SeedNode[] = [
    { id: "A", parentId: null, prevSiblingId: null, text: "alphasource" },
    { id: "P", parentId: null, prevSiblingId: "A", text: "project" },
    { id: "a1", parentId: "A", prevSiblingId: null, text: "childone" },
    { id: "a2", parentId: "A", prevSiblingId: "a1", text: "childtwo" },
    { id: "a3", parentId: "A", prevSiblingId: "a2", text: "childthree" },
    {
      id: "M",
      parentId: "P",
      prevSiblingId: null,
      text: "ph",
      mirrorOf: "A",
    },
  ];
  await load(page, tree);
  await expect(text(page, "a1")).toHaveCount(2);
  await expect
    .poll(() => nodeOrder(page))
    .toEqual(["A", "a1", "a2", "a3", "P", "M", "a1", "a2", "a3"]);

  // Drag the WINDOWED a1 (under M, nth(1)) DOWN past every row so it lands after
  // the last windowed child. a1 is a REAL node, so reordering it restructures
  // the source -> the move shows under BOTH the source and the mirror. Pre-2d
  // the windowed rows had no virtualizer geometry (hit-test keyed by bare id,
  // not row.key) so the drop projected off only the non-mirror rows ("way off").
  // Drop near the viewport bottom (above the 72px auto-scroll edge band): that's
  // below every row's virtualizer position regardless of the estimate offset,
  // so the gap is unambiguously the end of the list.
  {
    const grab = page.locator('li[data-node-id="a1"] .bullet').nth(1);
    const g = await grab.boundingBox();
    if (!g) throw new Error("grab handle not laid out");
    const gx = g.x + g.width / 2;
    const dropY = (page.viewportSize()?.height ?? 720) - 100;
    await page.mouse.move(gx, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(gx, g.y + g.height / 2 + 12, { steps: 5 });
    await page.mouse.move(gx, dropY, { steps: 12 });
    await page.mouse.up();
  }

  // a1 left the top in BOTH instances, and the two blocks stay in lockstep (one
  // real reorder, windowed everywhere). The exact landing slot (after a2 or a3)
  // is left loose -- either proves the source was restructured.
  const childBlocks = async () => {
    const order = await nodeOrder(page);
    const p = order.indexOf("P");
    const m = order.indexOf("M");
    return { source: order.slice(1, p), mirror: order.slice(m + 1) };
  };
  await expect.poll(async () => (await childBlocks()).source[0]).toBe("a2");
  const { source, mirror } = await childBlocks();
  expect(source).not.toEqual(["a1", "a2", "a3"]); // a1 moved off the top
  expect(mirror).toEqual(source); // reflected in the mirror
  expect(source).toContain("a1"); // still present, just relocated
  expect(chainErrors).toEqual([]);
});
