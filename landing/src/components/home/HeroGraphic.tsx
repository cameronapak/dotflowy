import {
  CalendarDays,
  ChevronRight,
  CopyPlus,
  ListTree,
  X,
} from "lucide-react";
import { useRef, useState } from "react";

import {
  AppPage,
  ExampleTask,
  Row,
  TagChip,
} from "@/components/home/app-parts";

const places = [
  {
    name: "Trip plan",
    icon: ListTree,
    path: "Trips › Lake weekend",
    kind: "Source",
  },
  {
    name: "Today",
    icon: CalendarDays,
    path: "Daily › Friday, June 12",
    kind: "Mirror",
  },
];

export function HeroGraphic() {
  const [today, setToday] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const example = useRef<HTMLDivElement>(null);
  const [booked, setBooked] = useState(false);
  const [task, setTask] = useState("Reserve a campsite");
  const booking = (
    <ExampleTask
      checked={booked}
      onChange={setBooked}
      onEdit={setTask}
      mirror={{ source: !today, open: () => dialog.current?.showModal() }}
    >
      {task}
    </ExampleTask>
  );
  return (
    <div className="relative mx-auto max-w-[1600px] px-4 pt-[25vw] md:pt-12">
      <img
        src="/lake.webp"
        width={2172}
        height={724}
        alt=""
        fetchPriority="high"
        className="pointer-events-none absolute inset-x-0 top-0 w-full mix-blend-multiply md:top-auto md:bottom-[27%] dark:mix-blend-screen dark:hue-rotate-180 dark:invert"
      />
      <div ref={example} className="relative mx-auto max-w-xl lg:max-w-2xl">
        <div className="rounded-3xl bg-card p-1.5 shadow-[0_2px_6px_#17345612,0_18px_55px_-14px_#17345638] ring-1 ring-border">
          <div
            role="group"
            aria-label="Example outline views"
            className="flex justify-center gap-1 py-1.5"
          >
            {places.map(({ name, icon: Icon, kind }) => (
              <button
                key={name}
                type="button"
                aria-pressed={today === (kind === "Mirror")}
                onClick={() => setToday(kind === "Mirror")}
                className="flex h-10 items-center gap-2 rounded-full px-4 text-sm font-medium text-muted-foreground hover:bg-muted aria-pressed:bg-foreground aria-pressed:text-background"
              >
                <Icon className="size-4" aria-hidden />
                {name}
              </button>
            ))}
          </div>
          <AppPage
            crumbs={today ? ["Daily", "June"] : ["Trips", "Lake weekend"]}
            title={today ? "Friday, June 12" : "Lake weekend"}
            className="bg-white text-[15px] sm:text-lg dark:bg-background"
          >
            {today ? (
              <>
                <Row>Team meeting at 10</Row>
                {booking}
                <Row>
                  Lunch with Ava <TagChip color="green">friends</TagChip>
                </Row>
                <Row>Notes from the trail guide</Row>
                <Row depth={1}>Look for herons at dusk</Row>
              </>
            ) : (
              <>
                {booking}
                <Row>
                  Saturday hike <TagChip color="green">outdoors</TagChip>
                </Row>
                <Row depth={1}>Meet Ava at the trailhead at 8</Row>
                <Row depth={1}>Picnic by the waterfall</Row>
                <Row>Packing list</Row>
              </>
            )}
          </AppPage>
        </div>
        <p
          aria-live="polite"
          className="mt-5 text-center text-sm text-muted-foreground"
        >
          {booked
            ? `Checked off in both places. Tap the 2 to jump to ${today ? "the source" : "its mirror"}.`
            : "One task, two places. Edit the text or check the box, then tap the 2 to see the change."}
        </p>
        <dialog
          ref={dialog}
          aria-labelledby="places-title"
          className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border bg-popover p-2 text-foreground shadow-xl backdrop:bg-black/40"
          onClick={(event) => {
            if (event.target === event.currentTarget) dialog.current?.close();
          }}
        >
          <div className="px-2 pt-1 pb-2">
            <div className="flex items-center justify-between">
              <h3
                id="places-title"
                className="flex items-center gap-1.5 font-semibold"
              >
                <CopyPlus size={16} aria-hidden />
                Appears in 2 places
              </h3>
              <button
                type="button"
                aria-label="Close"
                className="rounded-md p-2 hover:bg-muted"
                onClick={() => dialog.current?.close()}
              >
                <X size={16} />
              </button>
            </div>
            <p className="truncate text-sm text-muted-foreground">
              {task.trim() || "Untitled task"}
            </p>
          </div>
          {places.map(({ kind, path }) => (
            <button
              key={kind}
              type="button"
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-3 text-left text-sm hover:bg-accent focus-visible:bg-accent"
              onClick={() => {
                dialog.current?.close();
                setToday(kind === "Mirror");
                requestAnimationFrame(() =>
                  example.current
                    ?.querySelector<HTMLInputElement>("input")
                    ?.focus(),
                );
              }}
            >
              <span
                className={`w-16 shrink-0 rounded-full border py-0.5 text-center text-xs font-medium ${kind === "Mirror" ? "bg-secondary" : ""}`}
              >
                {kind}
              </span>
              {path}
              <ChevronRight className="ml-auto size-4 shrink-0" aria-hidden />
            </button>
          ))}
        </dialog>
      </div>
    </div>
  );
}
