import { createFileRoute } from "@tanstack/react-router";
import { Terminal } from "lucide-react";

import { CopyText as Command } from "@/components/CopyText";
import { APP_URL, Footer, GITHUB_URL, Nav } from "@/components/SiteChrome";

import { version } from "../../../cli/package.json";

const title = "Dotflowy CLI guide: capture tasks and search your outline";
const description =
  "Install the Dotflowy CLI, sign in, add a task to Today, and find unfinished tasks from your terminal.";
const url = "https://dotflowy.com/cli";
const release = `${GITHUB_URL}/releases/download/dotflowy@${version}`;

export const Route = createFileRoute("/cli")({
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
  component: CliGuide,
});

function CliGuide() {
  return (
    <>
      <Nav />
      <main className="mx-auto max-w-3xl px-5 pt-10 pb-20 sm:px-8 sm:pt-16 [&_a]:underline [&_a]:underline-offset-4 [&_h2]:mb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_section]:mt-10 [&_section>p]:leading-relaxed [&_section>p]:text-muted-foreground">
        <header className="text-center">
          <p className="text-brand-blue flex items-center justify-center gap-2 text-sm font-medium">
            <Terminal size={17} aria-hidden />
            Dotflowy CLI
          </p>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight text-balance wrap-anywhere sm:text-6xl">
            Your outline in the terminal.
          </h1>
          <p className="mx-auto mt-5 max-w-lg text-lg text-balance text-muted-foreground">
            Capture a task while you work, then find it on your phone. Try it
            with a reminder for the lake weekend.
          </p>
          <img
            src="/canoe.webp"
            width={1600}
            height={533}
            alt=""
            className="mt-6 mix-blend-multiply dark:mix-blend-screen dark:hue-rotate-180 dark:invert"
          />
        </header>
        <section>
          <h2 className="text-balance">1. Install the CLI</h2>
          <p className="text-pretty">
            Choose npm or a standalone download. Both use the same saved login.
          </p>
          <h3 className="mt-6 mb-1 text-lg font-semibold">With npm</h3>
          <p className="text-pretty">
            On macOS, Windows, or Linux with{" "}
            <a href="https://nodejs.org/">Node.js</a> 22.19.0 or newer, run:
          </p>
          <Command>npm install --global dotflowy</Command>
          <h3 className="mt-7 mb-1 text-lg font-semibold">Without Node.js</h3>
          <p className="text-pretty">
            Download both files for your computer into an empty folder. Keep the
            archive compressed until you verify it.
          </p>
          <ul className="my-4 divide-y rounded-xl border bg-card px-4">
            {[
              ["macOS · Apple silicon", "darwin-arm64"],
              ["Linux · x64 (glibc)", "linux-x64-gnu"],
            ].map(([platform, target]) => {
              const archive = `${release}/dotflowy-${version}-${target}.tar.gz`;
              return (
                <li
                  key={target}
                  className="flex flex-wrap items-center justify-between gap-x-4 py-2"
                >
                  <span className="font-medium">{platform}</span>
                  <span className="text-brand-blue flex flex-wrap gap-x-5 text-sm">
                    <a
                      className="py-3"
                      href={archive}
                      aria-label={`${platform} archive ${version}`}
                    >
                      Archive {version}
                    </a>
                    <a
                      className="py-3"
                      href={`${archive}.sha256`}
                      aria-label={`${platform} SHA-256 checksum`}
                    >
                      SHA-256
                    </a>
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mb-4 text-sm text-pretty">
            The Mac build has an ad hoc signature, not Apple notarization. If
            macOS blocks it, use npm. Keychain may ask for access when you
            switch builds.
          </p>
          <p className="text-pretty">
            In that folder, verify the checksum and install the CLI:
          </p>
          <Command>{`shasum -a 256 -c *.sha256 &&
tar -xzf dotflowy-*.tar.gz &&
mkdir -p ~/.local/bin &&
install -m 755 dotflowy ~/.local/bin/`}</Command>
          <p className="mt-4 text-pretty">
            Add the install folder to your path for this terminal:
          </p>
          <Command>export PATH=~/.local/bin:$PATH</Command>
          <p className="mt-6 text-pretty">
            After either install, list the available commands:
          </p>
          <Command>dotflowy --help</Command>
        </section>
        <section>
          <h2 className="text-balance">2. Sign in through your browser</h2>
          <p className="text-pretty">
            Run login and approve the connection in the browser on the same
            computer. Return to the terminal and check your sign-in status.
          </p>
          <Command>dotflowy login</Command>
          <Command>dotflowy status</Command>
          <p className="mt-4 text-sm text-pretty">
            On Free, you can sign in and check your feedback with{" "}
            <strong>dotflowy feedback-history</strong>. Reading and editing your
            outline requires Pro, Founding, or an active Pro trial.
          </p>
        </section>
        <section>
          <h2 className="text-balance">3. Add a task to Today</h2>
          <p className="text-pretty">
            This writes one real task to your daily note each time you run it.
            Change the reminder inside the quotes or use the example below.
          </p>
          <Command>{"dotflowy today “Pack headlamps #lake” --task"}</Command>
          <p className="mt-4 text-pretty">
            Open Today in <a href={APP_URL}>Dotflowy</a>. Look for a checkbox
            beside “Pack headlamps” and the #lake tag. Leave it unchecked for
            the next step.
          </p>
        </section>
        <section>
          <h2 className="text-balance">4. Find what’s left to pack</h2>
          <p className="text-pretty">
            Search your whole outline for unfinished tasks tagged #lake. Check
            off the headlamps in Dotflowy, then run the search again. The task
            drops out of the results.
          </p>
          <Command>{"dotflowy search “is:todo -is:complete #lake”"}</Command>
        </section>
        <section className="border-t pt-8">
          <h2 className="text-balance">Use the results in a script</h2>
          <p className="text-pretty">
            Add <strong>--all</strong> to fetch every page and{" "}
            <strong>--json</strong> for structured results. The CLI uses the
            same permissions as <a href="/mcp">MCP</a>. Spoiler text stays
            redacted, even in exports.
          </p>
          <Command>{"dotflowy search “#lake” --all --json"}</Command>
          <p className="mt-5 text-pretty">
            See the{" "}
            <a href={`${GITHUB_URL}/tree/main/cli#commands`}>
              command reference
            </a>{" "}
            for moving, mirroring, and importing bullets. For help with
            installation, see the{" "}
            <a href="https://www.npmjs.com/package/dotflowy">npm package</a>.
          </p>
        </section>
      </main>
      <Footer />
    </>
  );
}
