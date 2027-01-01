import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion";

import { ChevronDownIcon, ChevronUpIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

function Accordion({
  appearance,
  className,
  ...props
}: AccordionPrimitive.Root.Props & { appearance?: "raised" | "panel" }) {
  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      className={cn(
        "flex w-full flex-col",
        appearance === "raised" &&
          "overflow-hidden rounded-2xl shadow-xs ring-1 ring-foreground/10",
        appearance === "panel" &&
          "overflow-hidden rounded-xl ring-1 ring-foreground/10",
        className,
      )}
      {...props}
    />
  );
}

function AccordionItem({
  appearance,
  className,
  ...props
}: AccordionPrimitive.Item.Props & { appearance?: "panel" }) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      className={cn(
        "not-last:border-b",
        appearance === "panel" &&
          "overflow-hidden rounded-xl border-0 ring-1 ring-foreground/10",
        className,
      )}
      {...props}
    />
  );
}

function AccordionTrigger({
  appearance,
  className,
  children,
  ...props
}: AccordionPrimitive.Trigger.Props & { appearance?: "section" | "panel" }) {
  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "group/accordion-trigger relative flex flex-1 items-start justify-between rounded-lg border border-transparent py-2.5 text-start text-sm font-medium transition-all outline-none hover:underline focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:after:border-ring aria-disabled:pointer-events-none aria-disabled:opacity-50 **:data-[slot=accordion-trigger-icon]:ms-auto **:data-[slot=accordion-trigger-icon]:size-4 **:data-[slot=accordion-trigger-icon]:text-muted-foreground",
          appearance === "section" &&
            "items-center gap-3 rounded-none border-0 py-3 ps-4 hover:no-underline focus-visible:ring-inset",
          appearance === "panel" &&
            "items-center gap-3 rounded-none bg-card px-4 py-3 hover:no-underline focus-visible:ring-inset",
          className,
        )}
        {...props}
      >
        {children}
        <ChevronDownIcon
          data-slot="accordion-trigger-icon"
          className="pointer-events-none shrink-0 group-aria-expanded/accordion-trigger:hidden"
        />
        <ChevronUpIcon
          data-slot="accordion-trigger-icon"
          className="pointer-events-none hidden shrink-0 group-aria-expanded/accordion-trigger:inline"
        />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  );
}

function AccordionContent({
  appearance,
  className,
  children,
  ...props
}: AccordionPrimitive.Panel.Props & {
  appearance?: "flush" | "divided" | "card";
}) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      className={cn(
        "text-sm motion-reduce:transition-none",
        // Focusing a setup button can scroll a partially open panel and
        // move the button out from under the pointer before release.
        appearance === "divided"
          ? "transition-opacity duration-150 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0"
          : "h-(--accordion-panel-height) overflow-hidden transition-[height] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] data-ending-style:h-0 data-starting-style:h-0",
      )}
      render={(panelProps, state) => (
        <div {...panelProps} inert={!state.open} aria-hidden={!state.open} />
      )}
      {...props}
    >
      <div
        className={cn(
          "pt-0 pb-2.5 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4",
          appearance === "flush" && "pb-0",
          appearance === "divided" && "divide-y divide-border border-t pb-0",
          appearance === "card" &&
            "divide-y divide-border border-t bg-card pb-0 [&_p:not(:last-child)]:mb-0",
          className,
        )}
      >
        {children}
      </div>
    </AccordionPrimitive.Panel>
  );
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent };
