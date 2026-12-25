interface ForestNode {
  readonly children?: readonly ForestNode[] | null;
}

/** Import limits count roots and descendants. Avoid recursion and spreading
 * children into push: deep or wide input must reach the limit check intact. */
export function countForest(roots: readonly ForestNode[]): number {
  const stack = [...roots];
  let count = 0;
  while (stack.length) {
    const node = stack.pop()!;
    count++;
    if (node.children) for (const child of node.children) stack.push(child);
  }
  return count;
}
