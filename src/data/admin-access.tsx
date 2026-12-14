import { Effect, Schema } from "effect";
import { createContext, useContext, useState, type ReactNode } from "react";

import { useAccountRefresh } from "./use-account-refresh";

/**
 * Whether the server says this session is an admin (ADR 0090). A display hint
 * for menus, Find, and the admin pages; every admin API checks the session
 * itself. Not persisted: an account switch reloads the page (AuthGate), and
 * focus revalidates so a removed admin loses the entry on the next return.
 */
export type AdminAccess = "loading" | "error" | "admin" | "denied";

const Capabilities = Schema.Struct({ admin: Schema.Boolean });

const loadCapabilities = Effect.tryPromise(async (signal) => {
  const response = await fetch("/api/account-capabilities", {
    signal,
    cache: "no-store",
  });
  if (response.status === 401) return { admin: false };
  if (!response.ok) throw new Error("Capabilities unavailable");
  return response.json();
}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Capabilities)));

const Context = createContext<{ access: AdminAccess; reload: () => void }>({
  access: "loading",
  reload: () => {},
});

export function AdminAccessProvider({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<AdminAccess>("loading");
  const reload = useAccountRefresh(loadCapabilities, (data) => {
    // Keep open admin pages and drafts through failed revalidation.
    if (data) setAccess(data.admin ? "admin" : "denied");
    else setAccess((current) => (current === "loading" ? "error" : current));
  });
  return (
    <Context.Provider value={{ access, reload }}>{children}</Context.Provider>
  );
}

export const useAdminAccess = () => useContext(Context);
