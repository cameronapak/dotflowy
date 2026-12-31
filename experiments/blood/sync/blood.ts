// Edit a Worker snapshot using the compiled Blood account ABI.
import { Schema } from "effect";
import assert from "node:assert/strict";

import { buildTreeIndex, childrenOf } from "../../../src/data/tree";
import { NodeSchema, type Node } from "../../../src/data/wire-schema";

const compiled = await WebAssembly.compile(
  await Bun.file(`${import.meta.dir}/../web/editor.wasm`).arrayBuffer(),
);
const decode = Schema.decodeUnknownSync(Schema.Array(NodeSchema));

export function editor() {
  // SAFETY: the combined editor exports the account ABI (wasm32 size_t and i64 book).
  const w = new WebAssembly.Instance(compiled).exports as {
    memory: WebAssembly.Memory;
    __wasm_call_ctors(): void;
    blood_alloc(n: number, align: number): number;
    blood_free(p: number, n: number): void;
    blood_ios_from_json(p: number, n: number): bigint;
    blood_ios_drop_book(h: bigint): number;
    blood_ios_index(h: bigint, p: number, words: number): number;
    blood_ios_row_policy(h: bigint, key: number): number;
    blood_ios_typing(
      h: bigint,
      key: number,
      kind: number,
      now: number,
      p: number,
      n: number,
      pos: number,
      words: number,
    ): number;
    blood_ios_to_json(h: bigint, p: number, n: number): number;
  };
  w.__wasm_call_ctors();
  return (nodes: readonly Node[], id: string, suffix: string) => {
    const tree = buildTreeIndex([...nodes]);
    // The account ABI indexes physical preorder, not JSON order or integer IDs.
    const walk = (parent: string | null): string[] =>
      childrenOf(tree, parent).flatMap((n) => [n.id, ...walk(n.id)]);
    const row = walk(null).indexOf(id);
    const before = tree.byId.get(id);
    assert(row >= 0 && before);
    const value = before.text + suffix;
    const input = Buffer.from(JSON.stringify(nodes));
    const cap = Math.max(
      input.length + suffix.length * 6,
      value.length * 2,
      nodes.length * 16,
    );
    const size = Math.ceil(cap / 16) * 16 + 16;
    const p = w.blood_alloc(size, 16);
    const pos = p + size - 16;
    const bytes = () => Buffer.from(w.memory.buffer, p, cap);
    bytes().set(input);
    const h = w.blood_ios_from_json(p, input.length);
    try {
      assert(h, "Blood rejected the Worker snapshot");
      assert.equal(w.blood_ios_index(h, p, nodes.length * 4), nodes.length);
      const key = bytes().readUInt32LE(row * 16);
      assert(key);
      // The task checkbox bit doesn't affect text-write permissions.
      const policy = w.blood_ios_row_policy(h, key) & 7;
      bytes().set(Buffer.from(value, "utf16le"));
      new Uint32Array(w.memory.buffer, pos, 4).set([
        before.text.length,
        before.text.length,
        value.length,
        value.length,
      ]);
      const changed = w.blood_ios_typing(h, key, 1, 1, p, value.length, pos, 4);
      const n = w.blood_ios_to_json(h, p, cap);
      assert(n > 0 && n <= cap);
      const edited = decode(JSON.parse(bytes().toString("utf8", 0, n)));
      if (!changed) {
        assert.deepEqual(edited, nodes);
        assert.notEqual(policy, 1, "typing rejected on writable node");
        return null;
      }
      assert.equal(policy, 1);
      assert.equal(changed, key);
      assert.deepEqual(
        edited,
        nodes.map((n) => (n.id === id ? { ...n, text: value } : n)),
      );
      return edited;
    } finally {
      if (h) w.blood_ios_drop_book(h);
      w.blood_free(p, size);
    }
  };
}
