import { CircleCheck, CloudRain, Pause } from "lucide-react";

import {
  AppPage,
  NodeSwitcher,
  Row,
  TagChip,
} from "@/components/home/app-parts";

const features = [
  {
    title: "Save it before you forget.",
    text: "Press Q to drop a thought into today’s note. Share a link with the Apple Shortcut on iPhone or the installed app on Android.",
    note: "On Pro and Founding, turn on Sandbar Stream in Experiments to send captures to Today.",
    example: (
      <AppPage crumbs={["Daily", "Today"]}>
        <Row>Ask Ava about borrowing a tent</Row>
        <Row>
          <span className="text-brand-blue underline">Lakeside trail map</span>{" "}
          <TagChip color="green">outdoors</TagChip>
        </Row>
      </AppPage>
    ),
  },
  {
    title: "Move a whole list at once.",
    text: "Swipe a bullet sideways on your phone, then slide down the circles to select more. On desktop, drag or Shift-click. Move the group or mark it all done.",
    example: (
      <div className="rounded-xl border bg-background p-3">
        <p className="mb-2 px-2 text-sm text-muted-foreground">2 selected</p>
        {["Sleeping bags", "Headlamps"].map((item) => (
          <div
            key={item}
            className="bg-brand-blue/10 flex items-center gap-2 px-2 py-1"
          >
            <CircleCheck className="text-brand-blue size-4" />
            {item}
          </div>
        ))}
        <div className="flex items-center gap-2 px-2 py-1">
          <span className="size-4 rounded-full border border-muted-foreground" />
          Camp stove
        </div>
      </div>
    ),
  },
  {
    title: "Find it with a few letters.",
    text: "Press ⌘K or Ctrl+K to search across your outline. Filter by tag or show only unfinished tasks, then save that filter for next time.",
    example: (
      <NodeSwitcher
        query="trail"
        match="Trail"
        rest=" map"
        path="Trips › Lake weekend"
      />
    ),
  },
  {
    title: "Stay with one task.",
    text: "Start a focus session on any bullet. Pick a timer or Pomodoro rounds, add rain sounds, and keep the task in view with a floating window in desktop Chrome.",
    example: (
      <div className="relative overflow-hidden rounded-xl bg-primary p-5 text-primary-foreground">
        <div className="absolute inset-y-0 left-0 w-2/3 bg-primary-foreground/10" />
        <div className="flex items-center gap-3">
          <span className="mr-auto rounded-full border border-current/30 px-3 py-1 text-sm tabular-nums">
            16:42
          </span>
          <CloudRain size={18} />
          <Pause size={18} />
        </div>
        <p className="mt-5 text-xl font-medium">Plan Saturday’s hike</p>
      </div>
    ),
  },
];

export function FeatureRows() {
  return (
    <ul className="mt-12 grid gap-12 sm:gap-16">
      {features.map(({ title, text, note, example }) => (
        <li
          key={title}
          className="before:bg-brand-blue relative grid items-center gap-5 pl-6 before:absolute before:top-2 before:size-2.5 before:rounded-full md:grid-cols-2 md:gap-14 md:before:top-1/2 md:before:-translate-y-1/2"
        >
          <div>
            <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">
              {title}
            </h3>
            <p className="mt-2 leading-relaxed text-muted-foreground">{text}</p>
            {note && (
              <p className="mt-3 text-sm text-muted-foreground">{note}</p>
            )}
          </div>
          <div
            aria-hidden
            className="bg-brand-blue/5 rounded-2xl p-3 text-sm sm:p-6 sm:text-base"
          >
            {example}
          </div>
        </li>
      ))}
    </ul>
  );
}
