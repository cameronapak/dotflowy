import { createFileRoute } from "@tanstack/react-router";
import { ArrowUpRight, Play } from "lucide-react";

import { AppPage, Row } from "@/components/home/app-parts";
import { APP_URL, Footer, LinkButton, Nav } from "@/components/SiteChrome";

import sandbarMark from "../../../public/integrations/sandbar.svg?url";

const title = "Sandbar Stream and Dotflowy: voice notes in Today";
const description =
  "Connect your Stream Ring to Dotflowy. Save a thought in Sandbar Stream and find it as a bullet in your daily note.";
const url = "https://dotflowy.com/sandbar";
const post = "https://x.com/minafahmi/status/2126851712812015782";

export const Route = createFileRoute("/sandbar")({
  head: () => ({
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:url", content: url },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: description },
    ],
    links: [{ rel: "canonical", href: url }],
  }),
  component: StreamGuide,
});

function StreamGuide() {
  return (
    <>
      <Nav />
      <main className="mx-auto max-w-3xl px-5 pt-10 pb-20 wrap-anywhere sm:px-8 sm:pt-16 [&_h2]:mb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_section]:mt-10 [&_section>p]:leading-relaxed [&_section>p]:text-muted-foreground [&_strong]:font-medium [&_strong]:text-foreground">
        <header className="text-center">
          <p className="flex items-center justify-center gap-2 text-sm font-medium text-pretty">
            <span
              aria-hidden
              className="h-4 w-8.75 bg-current"
              style={{
                mask: `url("${sandbarMark}") center / contain no-repeat`,
              }}
            />
            Sandbar Stream for Dotflowy
          </p>
          <p className="mt-2 text-xs text-balance text-muted-foreground">
            Independent integration by Dotflowy. Not affiliated with, sponsored
            by, or endorsed by Sandbar.
          </p>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
            Speak a thought. Find it in Today.
          </h1>
          <p className="mx-auto mt-5 max-w-lg text-lg text-balance text-muted-foreground">
            Out for a walk, you remember who has a spare tent for the lake
            weekend. Save a note with your Stream Ring and keep walking.
          </p>
          <div className="mt-7">
            {/* Stream Ring product photo from sandbar.com (1_FULL copy.jpg). */}
            <img
              src="/stream-ring.webp"
              width={1220}
              height={640}
              alt="Sandbar’s silver Stream Ring with a black inner band"
              className="aspect-[2/1] w-full rounded-3xl object-cover sm:aspect-[5/2]"
            />
            <div className="relative mx-auto -mt-6 w-[94%] max-w-sm rounded-2xl bg-card p-1.5 text-start text-sm shadow-lg ring-1 shadow-black/10 ring-border sm:-mt-10">
              <AppPage crumbs={["Daily", "Today"]} className="bg-card">
                <Row>Ask Ava about borrowing a tent.</Row>
              </AppPage>
            </div>
          </div>
        </header>
        <figure className="mt-10 rounded-2xl border bg-card p-3 sm:p-6">
          <figcaption>
            <a href={post} className="flex items-center gap-3">
              <img
                src="/mina-fahmi.webp"
                alt=""
                width={44}
                height={44}
                className="shrink-0 rounded-full"
              />
              <span>
                <span className="block font-semibold">Mina Fahmi</span>
                <span className="block text-sm text-muted-foreground">
                  @minafahmi<span className="hidden sm:inline"> · </span>
                  <span className="block sm:inline">Sandbar co-founder</span>
                </span>
              </span>
              <ArrowUpRight className="ms-auto size-4 shrink-0" aria-hidden />
              <span className="sr-only">View Mina’s post on X</span>
            </a>
          </figcaption>
          <blockquote
            cite={post}
            className="mt-4 text-xl font-medium tracking-tight text-balance"
          >
            “Stream (with your own apps!)”
          </blockquote>
          <a
            href="https://x.com/CameronPak/status/2126847405194961380"
            className="mt-4 flex items-center gap-3 rounded-xl border bg-background p-3"
          >
            <img
              src="/cameron-pak.png"
              alt=""
              width={36}
              height={36}
              className="shrink-0 rounded-full"
            />
            <span>
              <span className="block text-sm font-semibold">Cameron Pak</span>
              <span className="block text-sm text-balance text-muted-foreground">
                Watch the demo on X
              </span>
            </span>
            <Play
              className="text-brand-blue ms-auto size-5 shrink-0 fill-current"
              aria-hidden
            />
          </a>
        </figure>
        <section>
          <h2 className="text-balance">What goes into your outline?</h2>
          <p className="text-pretty">
            Stream sends <strong>every interaction you save</strong> on your
            iPhone, including typed notes, questions, reminders, and lists.
            Dotflowy adds the text to your daily note. Audio, dictation, and
            Stream’s generated replies stay out of your outline.
          </p>
          <p className="mt-3 text-pretty">
            It’s a one-way connection. Editing or deleting something in Stream
            won’t change the bullet you saved in Dotflowy.
          </p>
        </section>
        <section>
          <h2 className="text-balance">1. Create your connection</h2>
          <p className="text-pretty">
            You’ll need Stream with Upstream on iPhone and Dotflowy Pro or
            Founding. In Dotflowy, open <strong>Settings → Experiments</strong>,
            turn on <strong>Sandbar Stream</strong>, and choose{" "}
            <strong>Set up</strong>.
          </p>
          <p className="mt-3 text-pretty">
            Check your time zone and choose 30 or 90 days for the key. Tap{" "}
            <strong>Create connection</strong> and keep the window open.
            Dotflowy shows the private authorization header only once.
          </p>
          <LinkButton
            href={`${APP_URL}/settings#sandbar-stream`}
            className="mt-5 h-auto min-h-11 max-w-full px-5 py-2 text-center whitespace-normal"
          >
            Set up Sandbar Stream <ArrowUpRight aria-hidden />
          </LinkButton>
        </section>
        <section>
          <h2 className="text-balance">2. Paste two things into Stream</h2>
          <p className="text-pretty">
            On your iPhone, open Stream and go to{" "}
            <strong>Settings → Other Tools → Developer (Webhook)</strong>.
          </p>
          <ol className="marker:text-brand-blue mt-4 list-decimal space-y-3 ps-5 leading-relaxed text-muted-foreground">
            <li>
              Copy the <strong>webhook URL</strong> from Dotflowy and paste it
              into the URL field in Stream.
            </li>
            <li>
              Turn on <strong>Send extra headers</strong>. Copy the entire{" "}
              <strong>Authorization header</strong> from Dotflowy and paste it
              there. Keep it private.
            </li>
          </ol>
          <p className="mt-4 text-pretty">
            Turn on <strong>Send interactions</strong>. The connection can add
            to Daily notes, but it can’t read, edit, or delete your existing
            notes.
          </p>
        </section>
        <section>
          <h2 className="text-balance">3. Save a thought</h2>
          <p className="text-pretty">
            Try saying “Ask Ava about borrowing a tent.” Save it in Stream, then
            open Today in Dotflowy. Look for the Sandbar mark beside your new
            bullet.
          </p>
          <p className="mt-3 text-pretty">
            Dotflowy picks the day when it receives the note, using the time
            zone you chose during setup. That time zone stays the same when you
            travel.
          </p>
        </section>
        <section className="border-t pt-8">
          <h2 className="text-balance">If a note doesn’t arrive</h2>
          <p className="text-pretty">
            Check the last capture and expiration date in Dotflowy’s Sandbar
            Stream settings. If you replace the key, paste the new header into
            Stream. The URL stays the same. Stream doesn’t retry missed sends,
            so save a new test note. See{" "}
            <a
              className="underline underline-offset-4"
              href="https://support.sandbar.com/hc/en-us/articles/55372315664404-Set-up-Stream-Webhook"
            >
              Sandbar’s webhook guide
            </a>{" "}
            for help.
          </p>
          <p className="mt-4 text-pretty">
            To stop captures, choose <strong>Disconnect</strong> in Dotflowy and
            turn off <strong>Send interactions</strong> in Stream. Turning off
            the experiment alone won’t stop delivery. Your saved notes stay in
            Dotflowy.
          </p>
        </section>
      </main>
      <Footer />
    </>
  );
}
