import { CalendarDays, ListTree } from "lucide-react";
import { useState } from "react";

import { AppPage, Row, TagChip } from "@/components/home/app-parts";

export function HeroGraphic() {
  const [view, setView] = useState("Trip plan");
  const today = view === "Today";
  const [booked, setBooked] = useState(false);
  const booking = (
    <Row accent>
      <label className="-my-1 flex min-h-8 cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={booked}
          onChange={(e) => setBooked(e.target.checked)}
          className="accent-brand-blue size-4"
        />
        <span className={booked ? "line-through opacity-60" : undefined}>
          Reserve a campsite
        </span>
      </label>
      <TagChip color="orange">today</TagChip>
    </Row>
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
      <div className="relative mx-auto max-w-xl lg:max-w-2xl">
        <div className="rounded-3xl bg-card p-1.5 shadow-[0_2px_6px_#17345612,0_18px_55px_-14px_#17345638] ring-1 ring-border">
          <div
            role="group"
            aria-label="Example outline views"
            className="flex justify-center gap-1 py-1.5"
          >
            {[
              { name: "Trip plan", icon: ListTree },
              { name: "Today", icon: CalendarDays },
            ].map(({ name, icon: Icon }) => (
              <button
                key={name}
                type="button"
                aria-pressed={view === name}
                onClick={() => setView(name)}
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
            ? `Checked off in ${today ? "Trip plan" : "Today"} too. That’s a mirror.`
            : "Check off the campsite, then switch views. It’s the same task in both."}
        </p>
      </div>
    </div>
  );
}
