import type { RefObject } from "react";

import { requireNativeModule } from "expo";
import * as z from "zod/mini";

import type { Write } from "./boot";
import type { EditorHandle } from "./EditorDOM";

export type ServiceRequest = {
  method: string;
  path: string;
  body?: string;
  type?: string;
  upload?: string;
  filename?: string;
};
export const services = requireNativeModule<{
  origin: string;
  bindAccount: (account: string) => Promise<void>;
  cancelUpload: (account: string, id: string) => Promise<void>;
  service: (
    account: string,
    request: ServiceRequest,
  ) => Promise<{
    status: number;
    type: string;
    binary: boolean;
    body: string;
  }>;
}>("Lab");
export const origin = services.origin;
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
  if (!response.ok)
    throw new Error(
      response.status === 401
        ? "Check your email and password."
        : `Dotflowy returned ${response.status}. Please try again.`,
    );
  const user = (await response.json())?.user;
  const current = user == null ? null : userSchema.parse(user);
  await services.bindAccount(current?.id ?? "");
  return current;
}

export async function nodes(
  account: string,
  { method, body, timeline }: Write,
) {
  if (!["PATCH", "POST"].includes(method)) throw new Error("Unsupported write");
  const host =
    origin === "http://localhost:8787" && process.env.EXPO_PUBLIC_GATE === "1"
      ? "http://localhost:8788"
      : origin;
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
  editor: RefObject<Pick<EditorHandle, "frame"> | null>,
  id: string,
) {
  const ws = new WebSocket(
    `${origin.replace(/^http/, "ws")}/api/sync?expectedAccount=${encodeURIComponent(account)}`,
  );
  ws.onopen = () => editor.current?.frame(id, "open");
  ws.onmessage = (event) => editor.current?.frame(id, "message", event.data);
  ws.onclose = () => editor.current?.frame(id, "close");
  return ws;
}
