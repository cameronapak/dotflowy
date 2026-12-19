import { Check, Copy } from "lucide-react";
import { useState } from "react";

export function CopyText({
  children,
  label = "command",
}: {
  children: string;
  label?: string;
}) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(children);
      setMessage("Copied");
    } catch {
      setMessage("Select the text and copy it manually.");
    }
  }
  return (
    <div className="mt-3 rounded-xl border bg-card px-3 py-2 text-start">
      <div className="flex items-center gap-2">
        {label === "command" && (
          <span aria-hidden className="text-brand-blue">
            $
          </span>
        )}
        <span className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere] whitespace-pre-wrap select-all">
          {children}
        </span>
        <button
          type="button"
          onClick={copy}
          onBlur={() => setMessage("")}
          aria-label={
            label === "command" ? `Copy ${children}` : `Copy ${label}`
          }
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-sm hover:bg-muted"
        >
          {message === "Copied" ? (
            <Check size={16} aria-hidden />
          ) : (
            <Copy size={16} aria-hidden />
          )}
          <span className="hidden min-w-12 sm:inline">
            {message === "Copied" ? "Copied" : "Copy"}
          </span>
        </button>
      </div>
      <p role="status" className={message === "Copied" ? "sr-only" : "text-sm"}>
        {message}
      </p>
    </div>
  );
}
