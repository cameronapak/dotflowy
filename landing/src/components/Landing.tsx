import { ArrowRight, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { CopyText } from "@/components/CopyText";
import { AppPage, ExampleTask } from "@/components/home/app-parts";
import {
  FaqList,
  H2,
  Lede,
  PricingCompact,
  Section,
  StartFree,
  recentReleaseCount,
  type Faq,
} from "@/components/home/blocks";
import { ChatGPTMark, ClientRow } from "@/components/home/clients";
import { FeatureRows } from "@/components/home/features";
import { HeroGraphic } from "@/components/home/HeroGraphic";
import { LiveDemo } from "@/components/home/LiveDemo";
import { Logo } from "@/components/Logo";
import {
  MCP_URL,
  MCP_PROMPT,
  Footer,
  GITHUB_URL,
  InstallDotflowy,
  LinkButton,
  Nav,
} from "@/components/SiteChrome";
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
    q: "Where does the live ChatGPT editor work?",
    a: "We’ve tested the editor in ChatGPT for Mac. In Safari on iPhone, the card timed out after sign-in. If the editor won’t load, ask for your tasks as text or open Dotflowy directly. API keys return text only.",
  },
  {
    q: "What can AI agents see?",
    a: "You approve each connection. The editor inside ChatGPT syncs your full outline, but the model receives tool results with spoiler text redacted. Spoilers aren’t access controls. Dotflowy labels bullets created by agents, and you can revoke access in Settings.",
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
        <div className="mt-2 flex justify-center">
          <InstallDotflowy />
        </div>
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

const gear = [
  "Tent and stakes",
  "Sleeping bags",
  "Headlamps",
  "Trail map",
] as const;

function ChatGPTExample() {
  const [packed, setPacked] = useState<string[]>([gear[0]]);
  const [names, setNames] = useState<Record<string, string>>({});
  return (
    <figure className="bg-brand-blue/5 mx-auto mt-10 max-w-3xl rounded-3xl p-3 text-left sm:p-8">
      <div className="flex items-center gap-2 px-2 pt-2 font-semibold sm:pt-0">
        <ChatGPTMark /> ChatGPT
        <span className="ml-auto text-xs font-normal text-muted-foreground">
          Interactive example
        </span>
      </div>
      <p className="bg-brand-blue/10 mt-6 ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm px-4 py-3 text-[15px]">
        Show me my packing list for the lake weekend.
      </p>
      <div className="relative mt-6 rounded-2xl border bg-card p-2 shadow-lg shadow-black/5">
        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
          <Logo className="h-4 w-auto" />
          <span aria-live="polite" className="text-brand-blue text-sm">
            {packed.length === gear.length
              ? "All packed!"
              : `${packed.length} of ${gear.length} packed`}
          </span>
        </div>
        <AppPage
          crumbs={["Trips", "Lake weekend"]}
          title="Packing list"
          className="bg-background text-[17px]"
        >
          <img
            src="/trail-kit.webp"
            loading="lazy"
            alt=""
            width={160}
            height={160}
            className="pointer-events-none absolute right-4 bottom-6 hidden w-[23%] min-[380px]:block sm:right-12 sm:bottom-10"
          />
          <div className="min-[380px]:pr-[26%]">
            {gear.map((item) => (
              <ExampleTask
                key={item}
                onEdit={(text) =>
                  setNames((current) => ({ ...current, [item]: text }))
                }
                checked={packed.includes(item)}
                onChange={(done) =>
                  setPacked((current) =>
                    done
                      ? [...current, item]
                      : current.filter((value) => value !== item),
                  )
                }
              >
                {names[item] ?? item}
              </ExampleTask>
            ))}
          </div>
        </AppPage>
      </div>
      <figcaption className="mt-4 px-2 text-center text-sm text-muted-foreground">
        Rename an item or check it off. Changes stay on this page.
      </figcaption>
    </figure>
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

        <Section id="chatgpt" className="max-w-5xl text-center">
          <p className="text-brand-blue mb-4 text-sm font-medium">
            MCP Apps · Pro, Founding, or an active Pro trial
          </p>
          <H2>
            Your live outline{" "}
            <span className="text-brand-blue">inside ChatGPT.</span>
          </H2>
          <Lede>
            Ask for your packing list and check things off right in the
            conversation. You’re editing the same list you’ll open on your phone
            at the trailhead.
          </Lede>
          <ChatGPTExample />
          <div className="mx-auto mt-9 max-w-xl text-left">
            <h3 className="text-xl font-semibold tracking-tight">
              Connect ChatGPT once
            </h3>
            <p className="mt-2 leading-relaxed text-muted-foreground">
              Dotflowy works in ChatGPT for Mac, but it isn’t an approved
              ChatGPT plugin yet. Add it in Settings first. A chat message can’t
              install it.
            </p>
            <ol className="marker:text-brand-blue mt-4 list-decimal space-y-3 pl-5 leading-relaxed">
              <li>
                In ChatGPT on the web, open{" "}
                <strong>Settings → Apps &amp; Connectors</strong> and turn on
                Developer mode. Availability depends on your plan and workspace.
              </li>
              <li>
                Create a connector named Dotflowy, choose OAuth, and paste this
                server URL:<CopyText label="MCP URL">{MCP_URL}</CopyText>
              </li>
              <li>
                Sign in to Dotflowy and approve access. In a new chat, select
                Dotflowy and ask: “Show me my unfinished tasks.”
              </li>
            </ol>
          </div>
          <div className="mt-16 border-t pt-14">
            <h3 className="text-2xl font-semibold tracking-tight">
              Bring your own agent.
            </h3>
            <Lede>
              Ask an agent to group your trip notes by day or move unfinished
              tasks to Today. Dotflowy shows which app created each bullet.
            </Lede>
            <ClientRow />
            <div className="mx-auto my-10 grid max-w-xl gap-8 text-left leading-relaxed md:max-w-none md:grid-cols-2 md:gap-12">
              <div>
                <h4 className="text-xl font-semibold tracking-tight">
                  In your browser with WebMCP
                </h4>
                <p className="mt-2 text-muted-foreground">
                  If your browser and agent support experimental WebMCP, sign in
                  to Dotflowy and open your packing list. No API key or separate
                  server setup needed. Ask your agent:
                </p>
                <CopyText label="WebMCP prompt">
                  Filter the list in my open Dotflowy tab to show only
                  unfinished tasks. Leave the tasks themselves unchanged.
                </CopyText>
              </div>
              <div>
                <h4 className="text-xl font-semibold tracking-tight">
                  In your AI app with MCP
                </h4>
                <p className="mt-2 text-muted-foreground">
                  Connect Claude Code, VS Code, Grok Bot, or another compatible
                  app, even when Dotflowy is closed. If your agent can install
                  MCP servers, paste this into chat:
                </p>
                <CopyText label="agent setup prompt">{MCP_PROMPT}</CopyText>
              </div>
            </div>
            <Lede>
              Prefer the terminal?{" "}
              <a
                className="text-foreground underline underline-offset-4"
                href="/cli"
              >
                Try the Dotflowy CLI.
              </a>
            </Lede>
            <LinkButton
              href="/mcp"
              variant="outline"
              className="mt-6 h-11 px-5"
            >
              Read the MCP guide <ArrowRight aria-hidden />
            </LinkButton>
          </div>
        </Section>

        <Section className="grid max-w-5xl gap-8 md:grid-cols-2 md:items-center">
          <div>
            <img
              src="/cameron-pak.png"
              alt="Cameron Pak"
              width={48}
              height={48}
              className="mb-5 size-12 rounded-full"
            />
            <H2>Built in the open.</H2>
            <p className="mt-4 leading-relaxed text-pretty text-muted-foreground">
              Cameron Pak and contributors build Dotflowy in public. Read the
              source, suggest a change, or run your own copy on Cloudflare.
            </p>
          </div>
          <div className="flex flex-col gap-5 border-l pl-6 md:pl-12">
            <a
              href="/changelog"
              className="flex items-center justify-between gap-3 font-medium hover:underline"
            >
              {shipped} releases in the last 30 days{" "}
              <ArrowRight aria-hidden className="size-5 shrink-0" />
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="flex items-center justify-between gap-3 font-medium hover:underline"
            >
              Explore the code on GitHub{" "}
              <ArrowRight aria-hidden className="size-5 shrink-0" />
            </a>
          </div>
        </Section>

        <Section className="max-w-5xl text-center">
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

        <Section className="grid max-w-5xl gap-8 md:grid-cols-[1fr_2fr]">
          <H2>Questions</H2>
          <FaqList items={FAQ} />
        </Section>

        <Section className="max-w-5xl pb-8 text-center sm:pb-8">
          <H2>Start with one bullet.</H2>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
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
          <img
            src="/canoe.webp"
            alt=""
            loading="lazy"
            width="1600"
            height="533"
            className="mt-8 w-full mix-blend-multiply dark:mix-blend-screen dark:hue-rotate-180 dark:invert"
          />
        </Section>
      </main>
      <Footer />
    </div>
  );
}
