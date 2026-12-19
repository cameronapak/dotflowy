import { useState } from "react";

import { AudioWaveIcon, ChevronDownIcon } from "@/lib/icons";

import type { MdNode } from "../data/markdown-import";
import type { PlanName } from "../data/plans";

import { formatVoicenote } from "../data/voicenotes";
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "./ui/accordion";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { WebhookSetupDialog } from "./webhook-setup-dialog";

function Points({ nodes }: { nodes: MdNode[] }) {
  return (
    <ul className="ms-6 list-disc ps-4 leading-relaxed marker:text-muted-foreground">
      {nodes.map((node, index) => (
        <li key={index}>
          {node.text}
          {node.children.length > 0 && <Points nodes={node.children} />}
        </li>
      ))}
    </ul>
  );
}

function Sample({
  title,
  content,
  expanded,
}: {
  title: string;
  content: string;
  expanded?: boolean;
}) {
  const note = formatVoicenote({
    event: "creation.summary",
    data: { type: "summary", title, content },
  });
  if (!note) return null;
  return (
    <details className="group" open={expanded}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronDownIcon className="size-4 shrink-0 -rotate-90 group-open:rotate-0" />
        <AudioWaveIcon
          className="size-4 shrink-0 text-muted-foreground"
          aria-label="AI summary from Voicenotes"
        />
        {note.text}
      </summary>
      <Points nodes={note.children} />
    </details>
  );
}

export function VoicenotesPreview({ plan }: { plan: PlanName | null }) {
  const [open, setOpen] = useState(false);
  return (
    <AccordionItem value="voicenotes" id="voicenotes" className="scroll-mt-20">
      <AccordionTrigger appearance="panel">
        <AudioWaveIcon className="size-7 shrink-0 text-muted-foreground" />
        <span className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            Voicenotes <Badge variant="secondary">Pro</Badge>
          </span>
          <span className="font-normal text-muted-foreground">
            Save every new AI summary as a bullet in today’s Daily note.
          </span>
        </span>
      </AccordionTrigger>
      <AccordionContent appearance="flush">
        <div className="flex flex-col gap-3 border-t bg-muted/30 p-4">
          <div className="rounded-xl border bg-card px-3 py-2">
            <div className="border-b pb-2 text-xs text-muted-foreground">
              Daily / Today · Example
            </div>
            <Sample
              expanded
              title="Saturday at the lake"
              content={
                "- Meet at the north dock at nine.\n- Bring lunch for four.\n  - Maya has the cooler."
              }
            />
            <div className="flex items-center gap-3 py-2">
              <span className="ms-1 size-1.5 rounded-full bg-foreground" />
              Pick up the prints
            </div>
            <Sample
              title="Photo book idea"
              content="Pair each family photo with a sentence from the person who took it."
            />
          </div>
          <div className="text-muted-foreground">
            Find summaries with <strong>from:voicenotes</strong> or select the
            waveform beside a note.
          </div>
          <Button disabled={plan === null} onClick={() => setOpen(true)}>
            Set up or manage Voicenotes
          </Button>
          <a
            className="w-fit"
            href="https://dotflowy.com/voicenotes"
            target="_blank"
            rel="noreferrer"
          >
            About the Voicenotes experiment
          </a>
        </div>
      </AccordionContent>
      <WebhookSetupDialog
        source="voicenotes"
        open={open}
        onOpenChange={setOpen}
        plan={plan}
      />
    </AccordionItem>
  );
}
