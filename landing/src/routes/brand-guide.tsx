import { createFileRoute } from "@tanstack/react-router";
import { Download } from "lucide-react";

import { CopyText } from "@/components/CopyText";
import { Footer, Nav } from "@/components/SiteChrome";

import white from "../../../public/dotflowy-flat-dark.svg?no-inline";
import ink from "../../../public/dotflowy-flat-light.svg?no-inline";
import dark from "../../../public/logo-dark.svg?no-inline";
import light from "../../../public/logo-light.svg?no-inline";

const title = "Dotflowy brand guide and logo downloads";
const description =
  "Download Dotflowy logos, one-color icons and the social image. Find the colors, type and words we use to introduce Dotflowy.";
const url = "https://dotflowy.com/brand-guide";

export const Route = createFileRoute("/brand-guide")({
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
  component: BrandGuide,
});

const marks = [
  [
    "Logo",
    "Use the full logo when you introduce Dotflowy. Leave at least one center dot of space on every side. Keep the dot and lettering together.",
    light,
    dark,
  ],
  [
    "Icon",
    "Use the soft halo where space is tight and the name is already visible, like a browser tab or a list of apps.",
    "/favicon-light.svg",
    "/favicon-dark.svg",
  ],
  [
    "One-color icon",
    "For toolbars, stamps and single-color printing, the ring takes the place of the halo. Let the background show through.",
    ink,
    white,
  ],
] as const;

function BrandGuide() {
  return (
    <>
      <Nav />
      <main className="mx-auto max-w-4xl px-5 pb-24 sm:px-8 [&_h2]:mb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_section]:mt-14 [&_section>p]:max-w-2xl [&_section>p]:leading-relaxed [&_section>p]:text-muted-foreground">
        <header className="relative isolate mb-6 bg-background py-14 text-center sm:py-24">
          <img
            src="/lake.webp"
            alt=""
            className="absolute inset-0 -z-10 size-full object-fill opacity-50 mix-blend-multiply sm:opacity-100 dark:mix-blend-screen dark:hue-rotate-180 dark:invert"
          />
          <p className="text-brand-blue text-sm font-medium">Dotflowy</p>
          <h1 className="mt-2 text-4xl font-semibold tracking-tight sm:text-6xl">
            Brand guide
          </h1>
        </header>
        <p className="text-sm font-medium">Dotflowy in one sentence</p>
        <CopyText label="description">
          Dotflowy is an outliner for notes, tasks, and ideas where every bullet
          can become its own page.
        </CopyText>
        {marks.map(([name, guidance, onLight, onDark]) => (
          <section key={name}>
            <h2>{name}</h2>
            <p>{guidance}</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              {[onLight, onDark].map((src, i) => {
                const variant = i ? "dark" : "light";
                return (
                  <a
                    key={src}
                    href={src}
                    download={`dotflowy-${name.toLowerCase().replaceAll(" ", "-")}-${variant}.svg`}
                    aria-label={`Download ${name} for ${variant} backgrounds as SVG`}
                    className={`rounded-2xl border p-4 ${i ? "bg-[#171717] text-white" : "bg-white text-[#171717]"}`}
                  >
                    <div className="grid h-32 place-items-center">
                      <img
                        src={src}
                        alt=""
                        className={
                          name === "Logo"
                            ? "w-3/4"
                            : name === "Icon"
                              ? "size-16"
                              : "size-[85px]"
                        }
                      />
                    </div>
                    <span className="flex items-center justify-between text-sm">
                      On {variant}
                      <span className="flex items-center gap-2">
                        <Download size={16} aria-hidden />
                        SVG
                      </span>
                    </span>
                  </a>
                );
              })}
            </div>
            {name === "One-color icon" && (
              <p className="mt-4 text-sm">
                Building an interface? Inline the{" "}
                <a
                  className="text-foreground underline underline-offset-4"
                  href="/dotflowy-flat.svg"
                  download
                >
                  adaptive SVG
                </a>{" "}
                to match the surrounding text color.
              </p>
            )}
          </section>
        ))}
        <section>
          <h2>Color</h2>
          <p>
            Start with ink and paper. Use mirror blue for links and a few words
            that deserve attention. Save the warm yellow for details in
            illustrations.
          </p>
          <ul className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              ["Ink", "#171717"],
              ["Paper", "#FAFAFA"],
              ["Mirror blue", "oklch(58% 0.13 250)"],
              ["Blue on dark", "oklch(72% 0.13 250)"],
            ].map(([name, color]) => (
              <li key={name}>
                <div
                  className="mb-3 h-20 rounded-xl border"
                  style={{ backgroundColor: color }}
                />
                {name}
                <div className="text-sm text-muted-foreground select-all">
                  {color}
                </div>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2>Type and voice</h2>
          <p>
            Use{" "}
            <a
              href="https://vercel.com/font"
              className="text-foreground underline underline-offset-4"
            >
              Geist Sans
            </a>{" "}
            in regular for body text and semibold for headings. Write Dotflowy
            with a capital D. Show what someone can do in a few plain words.
          </p>
          <div className="mt-5 rounded-2xl border bg-card p-6 sm:p-10">
            <p className="text-3xl font-semibold tracking-tight sm:text-5xl">
              Clear your mind.
              <br />
              <span className="text-brand-blue">One bullet at a time.</span>
            </p>
            <p className="mt-5">
              Make a packing list. Check it off from your phone.
            </p>
          </div>
        </section>
        <section id="illustrations" className="scroll-mt-6">
          <h2>Illustrations</h2>
          <p>
            Download the artwork without a logo or text. The mountain lake
            leaves room for a headline, and the smaller drawings work well
            beside a tip or between sections.
          </p>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(
              [
                ["lake", "Mountain lake", 2172, 724],
                ["canoe", "Yellow canoe", 1600, 533],
                ["gear-0", "Camp mug", 290, 300],
                ["gear-1", "Backpack", 291, 300],
                ["gear-2", "Tent", 290, 300],
                ["trail-kit", "Trail kit", 400, 400],
                ["field-notebook", "Field notebook", 580, 580],
                ["compass", "Compass", 580, 580],
                ["focus-timer", "Focus timer", 580, 580],
                ["lantern", "Lantern", 580, 580],
              ] as const
            ).map(([file, name, width, height]) => (
              <a
                key={file}
                href={`/${file}.webp`}
                download={`${name.toLowerCase().replaceAll(" ", "-")}.webp`}
                className={`overflow-hidden rounded-2xl border bg-white text-[#171717] ${width > height ? "col-span-2" : ""}`}
              >
                <img
                  src={`/${file}.webp`}
                  alt=""
                  width={width}
                  height={height}
                  className={
                    width > height
                      ? "w-full"
                      : "aspect-square w-full object-contain p-3"
                  }
                />
                <span className="flex items-center justify-between gap-1 px-3 text-sm font-medium">
                  {name}
                  <Download size={16} aria-hidden />
                </span>
                <span className="block px-3 pt-1 pb-3 text-xs text-neutral-600">
                  WebP · {width} × {height}
                </span>
              </a>
            ))}
          </div>
        </section>
        <section>
          <h2>Social image</h2>
          <p>
            Use the lake illustration when you share Dotflowy in an article,
            newsletter, or post.
          </p>
          <a href="/og.png" download="dotflowy.png" className="mt-5 block">
            <img
              src="/og.png"
              alt="Dotflowy above a yellow canoe on a mountain lake"
              width={1200}
              height={630}
              className="rounded-2xl border"
            />
            <span className="mt-3 flex items-center gap-2 text-sm">
              <Download size={16} aria-hidden />
              Download PNG · 1200 × 630
            </span>
          </a>
        </section>
      </main>
      <Footer />
    </>
  );
}
