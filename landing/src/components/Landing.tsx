import { ArrowRight, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ProvenanceTip, Spoiler } from "@/components/home/app-parts";
import {
  Dot,
  FaqList,
  H2,
  Lede,
  OutlineMock,
  PricingCompact,
  Section,
  StartFree,
  recentReleaseCount,
  type Faq,
} from "@/components/home/blocks";
import { ClientRow } from "@/components/home/clients";
import { FeatureRows } from "@/components/home/features";
import { HeroGraphic } from "@/components/home/HeroGraphic";
import { LiveDemo } from "@/components/home/LiveDemo";
import { Footer, GITHUB_URL, LinkButton, Nav } from "@/components/SiteChrome";
import { buttonVariants } from "@/components/ui/button-variants";
import { cn } from "@/lib/utils";

export const FAQ: Faq[] = [
  {
    q: "How do I move from Workflowy?",
    a: "Export your outline as OPML and import the file in Dotflowy. Your nesting comes with it. Enter, Tab, and Shift+Tab work the way you expect.",
  },
  {
    q: "What counts as a bullet?",
    a: "Every line in your outline: bullets, tasks, and paragraphs. Free includes 10,000.",
  },
  {
    q: "Can I export my outline?",
    a: "Yes. Export as OPML or Markdown on every plan, even after you reach the free limit.",
  },
  {
    q: "What can AI agents see?",
    a: "Only your outline, and only after you approve the connection. Text in a spoiler reaches them redacted. Their edits are labeled as theirs. AI agents need Pro or Founding.",
  },
  {
    q: "Is Dotflowy open source?",
    a: "Yes. The code is on GitHub under the O'Saasy license: read it, change it, and self-host it on Cloudflare. The one limit is selling it as a competing hosted service.",
  },
  {
    q: "Is there a phone app?",
    a: "Dotflowy runs in any modern browser on desktop and phone, and syncs live between them. There's no App Store app; you can add it to your home screen.",
  },
  {
    q: "Can I share an outline or collaborate?",
    a: "Not yet. Each outline belongs to one person.",
  },
];

function Hero() {
  // The live demo loads the whole app, so it waits for a visitor to ask. It
  // opens below the hero, which stays put, so nothing above it shifts.
  const [demo, setDemo] = useState(false);
  const demoRef = useRef<HTMLDivElement>(null);
  const tryRef = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const showDemo = () => demoRef.current?.scrollIntoView({ block: "center" });
  useEffect(() => {
    if (demo) {
      opened.current = true;
      showDemo();
    } else if (opened.current) {
      // Closing returns focus to the button that opened it.
      tryRef.current?.focus();
    }
  }, [demo]);
  return (
    <section className="overflow-hidden pt-8 pb-16 sm:pt-14 sm:pb-24">
      <div className="relative z-10 px-4 text-center">
        <a
          href="#chatgpt"
          className="hover:border-brand-blue inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-sm font-medium"
        >
          <span className="bg-brand-blue size-2 rounded-full" />
          Now inside ChatGPT <ArrowRight aria-hidden className="size-4" />
        </a>
        <h1 className="mt-6 text-[clamp(2rem,10.4vw,5rem)] leading-[1.04] font-semibold tracking-[-0.06em]">
          Clear your mind.
          <br />
          <span className="text-brand-blue">One bullet at a time.</span>
        </h1>
        <p className="mx-auto mt-5 max-w-lg text-base leading-relaxed text-balance text-muted-foreground sm:text-xl">
          Dotflowy keeps your notes, tasks, and ideas in one outline. Zoom into
          any bullet to give it a page of its own.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <StartFree />
          <button
            ref={tryRef}
            type="button"
            onClick={() => (demo ? showDemo() : setDemo(true))}
            className={cn(
              buttonVariants({ variant: "outline", size: "lg" }),
              "hidden h-11 px-5 text-[15px] md:inline-flex",
            )}
          >
            <Play aria-hidden />
            Try the live demo
          </button>
          {/* Framed inline, an outliner traps a phone's scroll; the demo
                gets the whole screen instead. */}
          <LinkButton
            href="/try"
            variant="outline"
            size="lg"
            className="h-11 px-5 text-[15px] md:hidden"
          >
            <Play aria-hidden />
            Try the live demo
          </LinkButton>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          10,000 bullets free. No credit card required.
        </p>
      </div>
      <HeroGraphic />
      {demo && (
        <div ref={demoRef} className="mx-auto mt-16 w-full max-w-5xl px-6">
          <LiveDemo onClose={() => setDemo(false)} />
        </div>
      )}
    </section>
  );
}

export function Landing() {
  const shipped = recentReleaseCount();
  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main-content"
        className="sr-only rounded-md bg-background text-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-3 focus:outline-2 focus:outline-offset-2 focus:outline-foreground"
      >
        Skip to content
      </a>
      <Nav />
      <main id="main-content" tabIndex={-1} className="flex-1">
        <Hero />

        <Section className="max-w-5xl">
          <H2>From a passing thought to a plan.</H2>
          <FeatureRows />
        </Section>

        <Section
          id="chatgpt"
          className="grid max-w-5xl items-center gap-x-12 md:grid-cols-2"
        >
          <div>
            <p className="text-brand-blue mb-3 text-sm font-medium">
              Pro and Founding
            </p>
            <H2>Work on your outline inside ChatGPT.</H2>
            <Lede>
              Ask ChatGPT to turn your trip notes into a packing list. On
              supported clients, open Dotflowy beside the conversation and check
              things off as you pack. Your changes sync back to the same
              outline.
            </Lede>
            <Lede>
              Connect Claude, Cursor, or another agent over MCP with your
              approval. You can see which app created each bullet.
            </Lede>
            <ClientRow className="mt-8" />
          </div>
          <div>
            <p className="mt-8 ml-auto w-fit rounded-2xl bg-muted px-4 py-2 text-sm md:mt-0">
              What should I pack for the lake?
            </p>
            <OutlineMock
              className="mt-4 text-[15px]"
              crumbs={["Trips", "Lake weekend"]}
              rows={[
                { text: "Packing list", agent: true },
                { text: "Tent and stakes", task: "done", depth: 1 },
                { text: "Sleeping bags", task: "open", depth: 1 },
                { text: "Headlamps", task: "open", depth: 1 },
                {
                  text: (
                    <>
                      Gate code <Spoiler>||4417||</Spoiler>
                    </>
                  ),
                },
              ]}
              footer={
                <div className="mt-[0.9em] flex flex-wrap items-center gap-[0.6em] border-t border-border pt-[0.8em] text-[0.8em] text-muted-foreground">
                  <ProvenanceTip className="text-[1em]" />
                  <span>What your agent reads: “Gate code [spoiler]”</span>
                </div>
              }
            />
          </div>
          <ul className="mt-8 grid gap-3 text-[15px] text-muted-foreground md:col-span-2">
            <li className="flex items-start gap-2.5">
              <Dot className="mt-2" />
              Text in a spoiler reaches agents redacted. You can still search
              it. Spoilers are not access control.
            </li>
            <li className="flex items-start gap-2.5">
              <Dot className="mt-2" />
              Prefer the terminal? The same tools come as the dotflowy CLI on
              npm.
            </li>
            <li className="flex items-start gap-2.5">
              <Dot className="mt-2" />
              <span>
                Setup, tools, and security:{" "}
                <a
                  href="/mcp"
                  className="text-foreground underline underline-offset-2"
                >
                  read the MCP guide
                </a>
                .
              </span>
            </li>
          </ul>
        </Section>

        <Section>
          <H2>Dotflowy is open source.</H2>
          <div className="mt-8 flex items-start gap-4">
            <img
              src="/cameron-pak.png"
              alt="Cameron Pak"
              width={48}
              height={48}
              className="size-12 rounded-full"
            />
            <p className="text-[15px] leading-relaxed text-pretty text-muted-foreground">
              Built in the open by Cameron Pak and contributors. {shipped}{" "}
              releases in the last 30 days:{" "}
              <a
                href="/changelog"
                className="text-foreground underline underline-offset-2"
              >
                read the changelog
              </a>{" "}
              or the{" "}
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="text-foreground underline underline-offset-2"
              >
                code on GitHub
              </a>
              .
            </p>
          </div>
        </Section>

        <Section>
          <H2>Pricing</H2>
          <Lede>
            Every plan includes the full editor, OPML import from Workflowy, and
            export to OPML or Markdown. Try Pro for 14 days without a credit
            card.
          </Lede>
          <PricingCompact className="mt-10" />
          <div className="mt-8">
            <StartFree />
          </div>
        </Section>

        <Section>
          <H2>Questions</H2>
          <div className="mt-10">
            <FaqList items={FAQ} />
          </div>
        </Section>

        <Section>
          <H2>Start with one bullet.</H2>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <StartFree />
            <LinkButton
              href="/try"
              variant="outline"
              size="lg"
              className="h-11 px-5 text-[15px]"
            >
              <Play aria-hidden />
              Try the live demo
            </LinkButton>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            10,000 bullets free. No credit card required.
          </p>
        </Section>
      </main>
      <Footer />
    </div>
  );
}
