import type { ReactNode } from "react";

import { Star } from "lucide-react";

import { APP_URL, LinkButton } from "@/components/SiteChrome";
import { releases } from "@/lib/changelog-data";
import { cn } from "@/lib/utils";

/** Releases shipped in the 30 days before the newest one: a countable proof
 * of momentum, computed at build time from the changelog archive. */
export function recentReleaseCount(days = 30) {
  const newest = releases[0]?.date;
  if (!newest) return 0;
  const cutoff = new Date(newest).getTime() - days * 86_400_000;
  return releases.filter((r) => new Date(r.date).getTime() >= cutoff).length;
}

export type Faq = { q: string; a: string };

/** Real <details>: every answer is in the prerendered HTML, works without JS,
 * and mirrors the FAQPage JSON-LD exactly. */
export function FaqList({ items }: { items: Faq[] }) {
  return (
    <div className="divide-y divide-border border-y border-border">
      {items.map((f) => (
        <details key={f.q} className="group py-4">
          <summary className="flex cursor-pointer list-none items-start justify-between gap-6 text-[15px] font-medium [&::-webkit-details-marker]:hidden">
            {f.q}
            <span
              aria-hidden
              className="mt-0.5 text-muted-foreground transition-transform group-open:rotate-45"
            >
              +
            </span>
          </summary>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-pretty text-muted-foreground">
            {f.a}
          </p>
        </details>
      ))}
    </div>
  );
}

export function faqJsonLd(items: Faq[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}

export const APP_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Dotflowy",
  url: "https://dotflowy.com",
  applicationCategory: "ProductivityApplication",
  operatingSystem: "Web",
  description:
    "An outliner for notes, tasks, and ideas. Zoom into any bullet, jump anywhere with Cmd+K, import from Workflowy, export OPML or Markdown, and connect AI agents over MCP.",
  offers: [
    { "@type": "Offer", name: "Free", price: "0", priceCurrency: "USD" },
    { "@type": "Offer", name: "Pro", price: "5", priceCurrency: "USD" },
    { "@type": "Offer", name: "Founding", price: "99", priceCurrency: "USD" },
  ],
  author: { "@type": "Person", name: "Cameron Pak" },
  publisher: {
    "@type": "Organization",
    "@id": "https://dotflowy.com/#publisher",
    name: "FAITH TOOLS SOFTWARE SOLUTIONS, LLC",
    url: "https://dotflowy.com",
    email: "support@dotflowy.com",
  },
};

/** The three plans as one compact, scannable block. */
export function PricingCompact({ className }: { className?: string }) {
  const plans = [
    {
      name: "Free",
      image: "/gear-0.webp",
      price: "$0",
      per: "",
      line: "10,000 bullets. At the limit nothing locks: you can still read, edit, and export.",
    },
    {
      name: "Pro",
      image: "/gear-1.webp",
      price: "$5",
      per: "/mo or $48/yr",
      line: "Unlimited bullets, every theme, ChatGPT, MCP agents, and the CLI. Send ideas and questions directly to Cam.",
      accent: true,
    },
    {
      name: "Founding",
      image: "/gear-2.webp",
      price: "$99",
      per: "for 3 years",
      line: "Back Dotflowy early. Get all of Pro for $45 less than three annual payments. Renews after 3 years unless you cancel.",
    },
  ];
  return (
    <div className={cn("grid gap-4 text-left md:grid-cols-3", className)}>
      {plans.map((p) => (
        <div
          key={p.name}
          className={cn(
            "relative rounded-2xl border p-6",
            p.name === "Founding"
              ? "mt-3 border-[var(--tag-yellow-fg)]/50 bg-[var(--tag-yellow)]/35 md:mt-0"
              : p.accent
                ? "border-brand-blue/40 bg-brand-blue/5"
                : "bg-card",
          )}
        >
          {p.name === "Founding" && (
            <span className="absolute top-0 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-full border border-[var(--tag-yellow-fg)]/30 bg-[var(--tag-yellow)] px-3 py-1 text-xs font-semibold whitespace-nowrap text-[var(--tag-yellow-fg)]">
              <Star className="size-3 fill-current" aria-hidden />
              Limited to 50 seats
            </span>
          )}
          <div className="flex items-center justify-between md:flex-col-reverse md:items-start md:gap-5">
            <h3
              className={cn(
                "text-xl font-semibold tracking-tight",
                p.accent && "text-brand-blue",
                p.name === "Founding" && "text-[var(--tag-yellow-fg)]",
              )}
            >
              {p.name}
            </h3>
            <img
              loading="lazy"
              alt=""
              width="112"
              height="112"
              src={p.image}
              className="size-20 object-contain mix-blend-multiply md:mx-auto md:size-28 dark:mix-blend-screen dark:hue-rotate-180 dark:invert"
            />
          </div>
          <p className="mt-0.5">
            <span className="text-3xl font-semibold tracking-tight tabular-nums">
              {p.price}
            </span>
            {p.per && (
              <span className="ml-1 text-sm text-muted-foreground">
                {p.per}
              </span>
            )}
          </p>
          <p className="mt-3 text-[15px] leading-relaxed text-pretty text-muted-foreground">
            {p.line}
          </p>
        </div>
      ))}
    </div>
  );
}

export function StartFree({ label = "Start free" }: { label?: string }) {
  return (
    <LinkButton href={APP_URL} size="lg" className="h-11 px-5 text-[15px]">
      {label}
    </LinkButton>
  );
}

export function Section({
  id,
  children,
  className,
}: {
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className="border-t border-border/60">
      <div
        className={cn(
          "mx-auto w-full max-w-2xl px-6 py-20 sm:py-24",
          className,
        )}
      >
        {children}
      </div>
    </section>
  );
}

export function H2({ children }: { children: ReactNode }) {
  return (
    <h2 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
      {children}
    </h2>
  );
}

export function Lede({ children }: { children: ReactNode }) {
  return (
    <p className="mx-auto mt-4 max-w-xl leading-relaxed text-balance text-muted-foreground">
      {children}
    </p>
  );
}
