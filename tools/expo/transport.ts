import type { RefObject } from "react";

import * as z from "zod/mini";

import type { Write } from "./boot";
import type { EditorHandle } from "./EditorDOM";

// Only the simulator talks to loopback. Never give WebKit a cookie or a
// general-purpose authenticated fetch primitive.
const origin = "http://localhost:8787";
const userSchema = z.object({ id: z.string(), name: z.string() });
export type User = z.infer<typeof userSchema>;
export type AuthRequest =
  | [action: "get-session"]
  | [action: "sign-out", data: Record<string, never>]
  | [action: "sign-in/email", data: { email: string; password: string }];
export async function auth(
  ...[action, data]: AuthRequest
): Promise<User | null> {
  const response = await fetch(`${origin}/api/auth/${action}`, {
    method: data ? "POST" : "GET",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(data),
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Session: ${response.status}`);
  const user = (await response.json())?.user;
  return user == null ? null : userSchema.parse(user);
}

export async function pluginSession(account: string) {
  const response = await fetch("http://localhost:8788/session", {
    method: "POST",
    credentials: "include",
    headers: { origin, "x-dotflowy-expected-account": account },
  });
  if (!response.ok) throw new Error(`Editor services: ${response.status}`);
  return z.uuid().parse(await response.text());
}

export async function nodes(
  account: string,
  { method, body, timeline }: Write,
) {
  if (!["PATCH", "POST"].includes(method)) throw new Error("Unsupported write");
  const host =
    process.env.EXPO_PUBLIC_GATE === "1" ? "http://localhost:8788" : origin;
  const headers = new Headers({
    origin,
    "content-type": "application/json",
    "x-dotflowy-numbered": "true",
    "x-dotflowy-expected-account": account,
  });
  if (timeline) headers.set("x-dotflowy-timeline", timeline);
  const response = await fetch(`${host}/api/nodes`, {
    method,
    body,
    credentials: "include",
    headers,
  });
  return { status: response.status, text: await response.text() };
}

export function connect(
  account: string,
  editor: RefObject<EditorHandle | null>,
  id: string,
) {
  const ws = new WebSocket(
    `ws://localhost:8787/api/sync?expectedAccount=${encodeURIComponent(account)}`,
  );
  ws.onopen = () => editor.current?.frame(id, "open");
  ws.onmessage = (event) => editor.current?.frame(id, "message", event.data);
  ws.onclose = () => editor.current?.frame(id, "close");
  return ws;
}
