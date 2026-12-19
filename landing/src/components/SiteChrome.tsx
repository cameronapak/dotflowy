import type { VariantProps } from "class-variance-authority";

import { Download, Star } from "lucide-react";
import { createElement, useEffect, useState, type ReactNode } from "react";

import { Logo } from "@/components/Logo";
import { buttonVariants } from "@/components/ui/button-variants";
import { cn } from "@/lib/utils";

// Single source of truth for the outbound links. Handle is `cameronapak`.
export const APP_URL = "https://app.dotflowy.com";
export const MCP_URL = `${APP_URL}/mcp`;
export const MCP_PROMPT = `Add Dotflowy as a remote MCP server at ${MCP_URL} using Streamable HTTP and OAuth. Let me sign in and approve access in my browser. Then confirm you can list Dotflowy’s tools without changing my outline.`;
export const GITHUB_URL = "https://github.com/cameronapak/dotflowy";
const GITHUB_API = "https://api.github.com/repos/cameronapak/dotflowy";
const X_URL = "https://x.com/cameronpak";

const installHelp = `${APP_URL}/#install`;

export function InstallDotflowy() {
  // The browser-owned control skips the extra cross-origin permission prompt.
  // Older browsers render its link on the page that owns the manifest.
  return createElement(
    "install",
    { manifest: `${APP_URL}/manifest.webmanifest` },
    <a
      href={installHelp}
      className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium underline-offset-4 hover:underline"
    >
      <Download aria-hidden className="size-4" />
      Install Dotflowy
    </a>,
  );
}

function useGithubStars() {
  const [stars, setStars] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(GITHUB_API)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { stargazers_count?: number } | null) => {
        // GitHub's JSON is unchecked: keep only a real, non-negative count.
        const count = Number(data?.stargazers_count ?? Number.NaN);
        if (!cancelled && Number.isSafeInteger(count) && count >= 0) {
          setStars(count);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return stars;
}

/** A link styled as a button. Links are `<a>` elements (correct semantics),
 * not Base UI Buttons rendering an anchor. */
export function LinkButton({
  href,
  external,
  variant,
  size,
  className,
  children,
}: {
  href: string;
  external?: boolean;
  variant?: VariantProps<typeof buttonVariants>["variant"];
  size?: VariantProps<typeof buttonVariants>["size"];
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
      className={cn(buttonVariants({ variant, size }), className)}
    >
      {children}
    </a>
  );
}

export function Nav() {
  const stars = useGithubStars();
  return (
    <header className="site-header">
      <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-6">
        <a
          href="/"
          className="flex min-h-11 items-center rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <Logo className="h-5 w-auto" />
        </a>
        <nav className="flex items-center gap-1 sm:gap-2">
          <LinkButton
            href="/changelog"
            variant="ghost"
            size="sm"
            className="min-h-11 px-2.5"
          >
            What&apos;s new
          </LinkButton>
          {/* The narrowest phones can't fit all three; GitHub is in the footer. */}
          <LinkButton
            href={GITHUB_URL}
            external
            variant="ghost"
            size="sm"
            className="min-h-11 min-w-11 gap-1.5 px-2.5 max-[360px]:hidden sm:min-w-0 sm:ps-2 sm:pe-2.5"
          >
            <Star className="size-4" />
            <span className="sr-only sm:not-sr-only">Star on GitHub</span>
            <span className="hidden min-w-[3ch] text-muted-foreground tabular-nums sm:inline">
              {stars?.toLocaleString()}
            </span>
          </LinkButton>
          <LinkButton
            href={APP_URL}
            variant="outline"
            size="sm"
            className="min-h-11 px-3"
          >
            Sign in
          </LinkButton>
        </nav>
      </div>
    </header>
  );
}

const copyrightYear = new Date().getFullYear();

export function Footer() {
  return (
    <footer className="border-t border-border/60">
      <div className="mx-auto max-w-5xl px-6 py-10 text-sm text-muted-foreground [&_a:hover]:text-foreground">
        <div className="grid gap-8 md:grid-cols-[1fr_1.3fr_auto] md:gap-6">
          <div>
            <a href="/" className="inline-block text-foreground">
              <Logo className="h-5 w-auto" />
            </a>
            <a
              href="mailto:support@dotflowy.com"
              className="mt-3 block w-fit underline-offset-4 hover:underline"
            >
              support@dotflowy.com
            </a>
          </div>
          <nav
            aria-label="Footer"
            className="grid grid-cols-2 gap-x-5 [&_a]:flex [&_a]:min-h-10 [&_a]:items-center"
          >
            <div>
              <h2 className="mb-1 font-semibold text-foreground">Product</h2>
              <a
                href={APP_URL}
                className="transition-colors hover:text-foreground"
              >
                Open app
              </a>
              <a href={installHelp}>Install Dotflowy</a>
              <a
                href="/changelog"
                className="transition-colors hover:text-foreground"
              >
                What&apos;s new
              </a>
              <a href="/try">Live demo</a>
              <a href="/brand-guide">Brand guide</a>
            </div>
            <div>
              <h2 className="mb-1 font-semibold text-foreground">Resources</h2>
              <a
                href="/mcp"
                className="transition-colors hover:text-foreground"
              >
                MCP guide
              </a>
              <a
                href="/cli"
                className="transition-colors hover:text-foreground"
              >
                CLI guide
              </a>
              <a href="/sandbar">Sandbar Stream</a>
              <a href="/voicenotes">Voicenotes</a>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="transition-colors hover:text-foreground"
              >
                GitHub
              </a>
            </div>
          </nav>
          <a
            href="https://alternativeto.net/software/dotflowy/about/?utm_source=badge&utm_medium=referral"
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex w-fit flex-col items-center gap-2 self-start rounded-md text-xs hover:underline"
          >
            {/* Unmodified official SVGs, self-hosted per https://alternativeto.net/badges/?app=dotflowy. */}
            <picture className="shrink-0">
              <source
                media="(prefers-color-scheme: dark)"
                srcSet="/alternativeto-compact-dark.svg"
              />
              <img
                src="/alternativeto-compact-light.svg"
                alt="Dotflowy | AlternativeTo"
                width={244}
                height={83}
                loading="lazy"
                className="h-auto w-45.75"
              />
            </picture>
            <span>
              Review or follow Dotflowy
              <span className="sr-only"> (opens in a new tab)</span>
            </span>
          </a>
        </div>
        <div className="mt-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t pt-6">
          <a
            href={X_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="group inline-flex items-center gap-2.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <img
              src="/cameron-pak.png"
              alt=""
              width={28}
              height={28}
              className="size-7 rounded-full"
            />
            <span>
              Made by{" "}
              <span className="text-foreground/80 underline-offset-4 group-hover:underline">
                Cameron Pak
              </span>
            </span>
          </a>
          <div className="flex gap-5 py-2">
            <a href={`${APP_URL}/terms`}>Terms</a>
            <a href={`${APP_URL}/privacy`}>Privacy</a>
          </div>
        </div>
        <p className="mt-5 text-xs text-pretty">
          © {copyrightYear} Faith Tools Software Solutions, LLC
        </p>
        <p className="mt-2 text-xs leading-relaxed text-pretty">
          All product names and logos are trademarks of their respective owners.
          Dotflowy is an independent, open-source project and is not affiliated
          with, sponsored by, or endorsed by them.
        </p>
      </div>
    </footer>
  );
}
