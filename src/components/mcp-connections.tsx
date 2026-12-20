import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "./ui/button";

interface Connection {
  clientId: string;
  name: string;
}

export function McpConnections() {
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void fetch("/api/mcp-connections", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(response.statusText);
        // SAFETY: Browser-session endpoint returns the current user's client names and ids only.
        const body = (await response.json()) as { connections: Connection[] };
        if (current) setConnections(body.connections);
      })
      .catch(() => {
        if (current)
          setError(
            "Couldn’t load authorized apps. Reopen Settings to try again.",
          );
      });
    return () => {
      current = false;
    };
  }, []);

  async function revoke(clientId: string) {
    setBusy(clientId);
    setError("");
    try {
      const response = await fetch("/api/mcp-connections", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId }),
      });
      if (!response.ok) throw new Error(response.statusText);
      setConnections(
        (clients) =>
          clients?.filter((client) => client.clientId !== clientId) ?? [],
      );
      toast.success(
        "App access revoked. Reconnect from the app to restore access.",
      );
    } catch {
      setError("Couldn’t revoke access. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div id="authorized-apps" className="flex scroll-mt-20 flex-col gap-3 p-4">
      <h4 className="text-sm font-medium">Authorized apps</h4>
      <p className="text-sm text-muted-foreground">
        These apps can read and change your entire outline. Revoking access
        disconnects the app from your account. It doesn’t delete data the app
        already received.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {connections === null ? (
        !error && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading authorized apps…
          </p>
        )
      ) : connections.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          No apps have active access here. Open Set up to connect one.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {connections.map((client) => (
            <li
              key={client.clientId}
              className="flex items-center justify-between gap-4"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium break-words">{client.name}</p>
                <p className="text-xs break-all text-muted-foreground">
                  {client.clientId}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy !== null}
                aria-label={`Revoke access for ${client.name}`}
                onClick={() => {
                  if (
                    window.confirm(
                      `Revoke access for ${client.name}? To give it access again, reconnect from the app.`,
                    )
                  )
                    void revoke(client.clientId);
                }}
              >
                {busy === client.clientId
                  ? "Revoking access…"
                  : "Revoke access"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
