import { Schema } from "effect";

import type { DemoSeed } from "../demo/outline";

import { createId, createNode, type Node } from "../data/tree";
import { installMemoryBackend } from "../demo/backend";
import { EditorPage, type SaveRequest, type PageRequest } from "./contract";
import "../styles.css";
import "./editor.css";

interface Draft {
  text: string;
  isTask?: boolean | null;
  kind?: Node["kind"];
  children?: Draft[] | null;
}
interface View {
  presentation?: "node" | "outline" | "editor";
  nodeId?: string;
  draft?: Draft[];
  rows?: { id: string; text: string }[];
  day?: string;
  proposedText?: string;
  query?: string;
  root?: string;
}
interface Reply {
  isError?: boolean;
  content?: { text: string }[];
  _meta?: View & { page?: typeof EditorPage.Type; seq?: number };
  structuredContent?: { nodes: { id: string; text: string; path: string[] }[] };
  hostContext?: { theme?: string };
}
interface Envelope {
  jsonrpc: string;
  id?: number;
  method?: string;
  params?: Reply;
  result?: Reply;
  error?: { message: string };
}
let counter = 0;
let origin: string | undefined;
const pending = new Map<number, (message: Envelope) => void>();
type ToolArguments =
  | (typeof SaveRequest.Type & { sourceApp: string })
  | typeof PageRequest.Type
  | { sourceApp: string; nodeId: string; timeZone: string }
  | { query: string; limit: number }
  | {
      sourceApp: string;
      nodes: readonly Draft[];
      parentId?: string;
      date?: string;
    };
type Params =
  | { name: string; arguments: ToolArguments }
  | { mode: string }
  | { url: string }
  | { height: number }
  | {
      appInfo: { name: string; version: string };
      appCapabilities: Record<string, never>;
      protocolVersion: string;
    }
  | Record<string, never>;
interface Outgoing {
  jsonrpc: string;
  method: string;
  params: Params;
  id?: number;
}
const send = (method: string, params: Params, id?: number) => {
  const message: Outgoing = { jsonrpc: "2.0", method, params };
  if (id !== undefined) message.id = id;
  parent.postMessage(message, origin && origin !== "null" ? origin : "*");
};
export function request(method: string, params: Params): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const id = ++counter;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(Error("No response. Check Dotflowy before retrying."));
    }, 60000);
    pending.set(id, (m) => {
      clearTimeout(timeout);
      if (m.error || m.result?.isError)
        reject(
          Error(
            m.error?.message ??
              m.result?.content?.[0]?.text ??
              "Request declined.",
          ),
        );
      else resolve(m.result ?? {});
    });
    send(method, params, id);
  });
}
export const call = (name: string, args: ToolArguments) =>
  request("tools/call", { name, arguments: args });
function draftNodes(draft: Draft[], parentId: string | null = null): Node[] {
  let prev: string | null = null;
  const nodes: Node[] = [];
  for (const item of draft) {
    const id = createId();
    nodes.push(
      createNode({
        id,
        parentId,
        prevSiblingId: prev,
        text: item.text,
        isTask: item.isTask ?? false,
        kind: item.kind ?? null,
      }),
      ...draftNodes(item.children ?? [], id),
    );
    prev = id;
  }
  return nodes;
}
export interface Session {
  view: View;
  seq: number;
  seed: DemoSeed;
}
async function snapshot(view: View): Promise<Session> {
  const seed: DemoSeed = { nodes: [], kv: {} };
  if (view.draft)
    return { seed: { ...seed, nodes: draftNodes(view.draft) }, view, seq: 0 };
  let seq: number | undefined,
    offset: number | null = 0;
  do {
    const result: Reply = await call("editor_page", { offset, seq });
    const page = Schema.decodeUnknownSync(EditorPage)(result._meta?.page);
    if (seq !== undefined && seq !== page.seq)
      throw Error("Outline changed. Open the view again.");
    if (!offset) {
      seed.kv["tag-colors"] = page.tags.map((value) => ({
        key: value.tag,
        value,
      }));
      seed.kv["account-prefs"] = page.prefs.map((value) => ({
        key: value.key,
        value,
      }));
      seed.kv["daily-index"] = page.days.map((value) => ({
        key: value.key,
        value,
      }));
    }
    seq = page.seq;
    seed.nodes.push(...page.nodes);
    offset = page.next;
  } while (offset !== null);
  return { view, seq, seed };
}
let started = false;
const host = document.getElementById("editor");
function fail(error: Error) {
  if (host) host.textContent = "Could not open Dotflowy. " + error.message;
}
let theme: string | undefined;
async function boot(view: View) {
  if (view.presentation === "node")
    send("ui/notifications/size-changed", { height: 260 });
  if (view.day && !view.nodeId) view.draft = [{ text: "" }];
  const session = await snapshot(view);
  installMemoryBackend(session.seed, true);
  const { mount } = await import("./editor");
  if (host) mount(host, session, theme);
  if (view.presentation === "editor")
    void request("ui/request-display-mode", { mode: "fullscreen" }).catch(
      () => {
        /* Host may require a user gesture. Keep the editor open inline. */
      },
    );
}
window.addEventListener("message", (event: MessageEvent<Envelope>) => {
  const msg = event.data;
  if (
    event.source !== parent ||
    msg?.jsonrpc !== "2.0" ||
    (origin && event.origin !== origin)
  )
    return;
  if (msg.id && !msg.method && pending.has(msg.id)) {
    origin = event.origin;
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  }
  if (
    origin &&
    !started &&
    msg.method === "ui/notifications/tool-result" &&
    msg.params?._meta
  ) {
    started = true;
    void boot(msg.params._meta).catch(fail);
  }
});
request("ui/initialize", {
  appInfo: { name: "Dotflowy", version: "0.3.0" },
  appCapabilities: {},
  protocolVersion: "2026-01-26",
})
  .then((result) => {
    theme = result.hostContext?.theme;
    send("ui/notifications/initialized", {});
    send("ui/notifications/size-changed", { height: 480 });
  })
  .catch(fail);
