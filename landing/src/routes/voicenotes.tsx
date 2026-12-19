import { createFileRoute } from "@tanstack/react-router";
import { ArrowUpRight, AudioLines } from "lucide-react";

import { AppPage, Row } from "@/components/home/app-parts";
import { APP_URL, Footer, LinkButton, Nav } from "@/components/SiteChrome";

const title = "Voicenotes and Dotflowy: Main Points and summaries in Today";
const description =
  "Bring Voicenotes Main Points or summaries into your Daily note as expandable bullets. Find them again by source, even after you move them.";
const url = "https://dotflowy.com/voicenotes";

export const Route = createFileRoute("/voicenotes")({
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
  component: VoicenotesGuide,
});

function VoicenotesGuide() {
  return (
    <>
      <Nav />
      <main className="mx-auto max-w-3xl px-5 pt-10 pb-20 sm:px-8 sm:pt-16 [&_h2]:mb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_section]:mt-10 [&_section>p]:leading-relaxed [&_section>p]:text-muted-foreground">
        <header className="text-center">
          <p className="flex items-center justify-center gap-2 text-sm font-medium text-pretty">
            <AudioLines aria-hidden className="size-5" />
            Voicenotes for Dotflowy · Experiment
          </p>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
            A voice note you can skim.
          </h1>
          <p className="mx-auto mt-5 max-w-lg text-lg text-balance text-muted-foreground">
            You talked through Saturday’s plans on the walk home. Now you just
            need to know where to meet and who’s bringing the cooler.
          </p>
        </header>
        <figure className="mt-8 rounded-3xl bg-muted p-3 sm:p-8">
          <AppPage
            crumbs={["Daily", "Today"]}
            className="mx-auto max-w-lg bg-card shadow-sm"
          >
            <Row>Charge the camera</Row>
            <Row>
              <AudioLines
                aria-label="Voicenotes"
                className="size-4 text-muted-foreground"
              />
              <strong className="font-medium">Saturday at the lake</strong>
            </Row>
            <Row depth={1}>Meet at the north dock at nine.</Row>
            <Row depth={1}>Bring lunch for four.</Row>
            <Row depth={1}>Maya has the cooler.</Row>
            <Row>Pick up the prints</Row>
          </AppPage>
          <figcaption className="mt-4 text-center text-sm text-muted-foreground">
            Main Points from Voicenotes in a Daily note.
          </figcaption>
        </figure>
        <section>
          <h2 className="text-balance">A list or a recap</h2>
          <p className="text-pretty">
            Choose Main Points for a separate bullet you can move or edit for
            each idea. Choose Summary for a recap. Both appear under the
            recording title on the day they arrive. Select the waveform or
            search for <strong>from:voicenotes</strong> to find them again.
          </p>
        </section>
        <section>
          <h2 className="text-balance">Connect with one private URL</h2>
          <p className="text-pretty">
            With Pro or Founding, open Settings → Experiments → Voicenotes and
            create a connection. Copy the private URL into Voicenotes → Settings
            → Integrations → Webhooks. Select one event,{" "}
            <strong>Main Points Creation</strong> or{" "}
            <strong>Summary Creation</strong>, and save. Leave recording events
            off to avoid sending transcripts.
          </p>
          <p className="mt-3 text-pretty">
            Voicenotes sends every new result of that type, even without a tag.
            Selecting both events or regenerating a result can add a second
            bullet. There’s no backfill or two-way sync. Replace the URL before
            it expires or disconnect anytime. Keep it private: anyone with it
            can add notes.
          </p>
          <LinkButton
            href={`${APP_URL}/settings#voicenotes`}
            className="mt-5 min-h-11 px-5"
          >
            Set up in Dotflowy <ArrowUpRight aria-hidden />
          </LinkButton>
        </section>
        <section>
          <h2 className="text-balance">Prefer to choose one at a time?</h2>
          <p className="text-pretty">
            In Voicenotes, open a recording and choose{" "}
            <a
              className="underline underline-offset-3"
              href="https://help.voicenotes.com/en/articles/15391489-how-to-share-and-export-a-note-in-voicenotes"
            >
              Share → Copy summary
            </a>
            . Paste it under a title in your Daily note. Avoid Copy link for
            private recordings: it creates a public link.
          </p>
        </section>
        <p className="mt-10 text-xs text-pretty text-muted-foreground">
          Independent experiment by Dotflowy. Not affiliated with, sponsored by,
          or endorsed by Voicenotes.
        </p>
      </main>
      <Footer />
    </>
  );
}
