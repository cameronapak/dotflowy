import { useRef, useState } from "react";

import {
  ChevronDownIcon,
  CircleCheckIcon,
  CloseIcon,
  HighlighterIcon,
  IndentIcon,
  LinkIcon,
  SquareCheckIcon,
  TextIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";

import { hasQuerySyntax, tokenizeQuery } from "../data/filter-query";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

const shortcuts = [
  {
    icon: SquareCheckIcon,
    label: "To-do",
    term: "is:todo",
  },
  {
    icon: CircleCheckIcon,
    label: "Completed",
    term: "is:complete",
  },
  {
    icon: LinkIcon,
    label: "Has link",
    term: "has:link",
  },
  {
    icon: IndentIcon,
    label: "Has children",
    term: "has:children",
  },
  {
    icon: null,
    label: "Tag",
    term: "#",
    prefix: true as const,
    include: "Include tag…",
    exclude: "Exclude tag…",
  },
  {
    icon: HighlighterIcon,
    label: "Highlight",
    term: "highlight:",
    prefix: true as const,
    include: "Highlighted",
    exclude: "Not highlighted",
  },
];

export function filterTermLabel(term: string) {
  const shortcut = shortcuts.find(
    (item) => !item.prefix && item.term === term.replace(/^-/, ""),
  );
  if (shortcut)
    return `${shortcut.label}: ${term.startsWith("-") ? "No" : "Yes"}`;
  return term.replace(/^"(.*)"$/, "$1");
}

type TextMode = "plain" | "phrase" | "word" | "case" | "pattern";

const textModes: { mode: TextMode; label: string; hint: string }[] = [
  { mode: "plain", label: "Any words", hint: "cat food" },
  { mode: "phrase", label: "Exact phrase", hint: '"cat food"' },
  { mode: "word", label: "Whole word", hint: "word:cat" },
  { mode: "case", label: "Match case", hint: "case:Cat" },
  { mode: "pattern", label: "Pattern", hint: "/^cat/" },
];

/** A free-text token's match mode and literal value, or null for a tag, `OR`,
 *  or another operator. Mirrors how `parseFilterQuery` classifies text. */
function readTextToken(
  token: string,
): { negated: boolean; mode: TextMode; value: string } | null {
  if (token === "OR") return null;
  const negated = token.startsWith("-") && token.length > 1;
  const body = negated ? token.slice(1) : token;
  const unquote = (s: string) => s.replace(/"/g, "");
  if (body.startsWith('"'))
    return { negated, mode: "phrase", value: unquote(body) };
  if (/^\/.+\/$/.test(body))
    return {
      negated,
      mode: "pattern",
      value: body.slice(1, -1).replace(/\\x20/g, " "),
    };
  const option = /^(word|case):(.+)$/i.exec(body);
  if (option)
    return {
      negated,
      mode: option[1]!.toLowerCase() === "word" ? "word" : "case",
      value: unquote(option[2]!),
    };
  if (body.startsWith("#") || /^[a-zA-Z]+:/.test(body)) return null;
  return { negated, mode: "plain", value: body };
}

/** Rewrite every free-text term in `query` to `mode`, leaving tags,
 *  operators, and `OR` alone. Exact phrase joins the included words into one
 *  phrase unless `OR` needs them apart; Any words splits phrases back up. */
export function setTextMode(query: string, mode: TextMode): string {
  const tokens = tokenizeQuery(query);
  const join = mode === "phrase" && !tokens.includes("OR");
  const out: string[] = [];
  let phraseAt = -1;
  tokens.forEach((token, i) => {
    const text = readTextToken(token);
    if (!text) {
      out.push(token);
      return;
    }
    const neg = text.negated ? "-" : "";
    const value = text.value;
    const spaced = /\s/.test(value) ? `"${value}"` : value;
    if (mode === "plain") {
      // Split a phrase into words unless it is negated or an OR operand,
      // where splitting would change the grouping. A word that would read as
      // syntax (OR, is:todo, #tag, -x, /x/) stays quoted so it stays text.
      const operand = tokens[i - 1] === "OR" || tokens[i + 1] === "OR";
      const words =
        text.negated || operand ? [value] : value.split(/\s+/).filter(Boolean);
      for (const word of words)
        out.push(
          neg + (/\s/.test(word) || hasQuerySyntax(word) ? `"${word}"` : word),
        );
    } else if (mode === "phrase") {
      if (join && !text.negated) {
        if (phraseAt === -1) {
          phraseAt = out.length;
          out.push(value);
        } else out[phraseAt] = `${out[phraseAt]} ${value}`;
      } else out.push(`${neg}"${value}"`);
    } else if (mode === "pattern")
      // The tokenizer splits on whitespace, so a phrase's spaces become `\x20`.
      out.push(`${neg}/${value.replace(/ /g, "\\x20")}/`);
    else out.push(`${neg}${mode}:${spaced}`);
  });
  if (phraseAt !== -1) out[phraseAt] = `"${out[phraseAt]}"`;
  return out.join(" ");
}

/** The match mode shared by every free-text term, "mixed", or null without text. */
function currentTextMode(query: string): TextMode | "mixed" | null {
  const modes = new Set(
    tokenizeQuery(query).flatMap((token) => readTextToken(token)?.mode ?? []),
  );
  if (modes.size === 0) return null;
  return modes.size === 1 ? [...modes][0]! : "mixed";
}

function matchesShortcut(token: string, shortcut: (typeof shortcuts)[number]) {
  const term = token.replace(/^-/, "");
  return shortcut.prefix
    ? term.startsWith(shortcut.term)
    : term === shortcut.term;
}

export function activeFilterLabels(query: string) {
  const labels = tokenizeQuery(query)
    .filter((token) =>
      shortcuts.some((shortcut) => matchesShortcut(token, shortcut)),
    )
    .map(filterTermLabel);
  const mode = currentTextMode(query);
  if (mode && mode !== "plain") {
    labels.unshift(
      textModes.find((item) => item.mode === mode)?.label ?? "Mixed match",
    );
  }
  return labels;
}

export function QueryFilterChips({
  query,
  onChange,
}: {
  query: string;
  onChange: (query: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Query shortcuts"
      data-query-shortcuts
      className="flex flex-col gap-0.5 pt-1 max-md:p-2"
    >
      {currentTextMode(query) !== null && (
        <TextMatchShortcut query={query} onChange={onChange} />
      )}
      {shortcuts.map((shortcut) => (
        <QueryShortcut
          key={shortcut.term}
          shortcut={shortcut}
          query={query}
          onChange={onChange}
        />
      ))}
    </div>
  );
}

function QueryShortcut({
  shortcut,
  query,
  onChange,
}: {
  shortcut: (typeof shortcuts)[number];
  query: string;
  onChange: (query: string) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const edited = useRef(false);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const tokens = tokenizeQuery(query);
  const active = tokens.filter((token) => matchesShortcut(token, shortcut));
  const terms =
    shortcut.prefix && active.length
      ? [...new Set(active.map((token) => token.replace(/^-/, "")))]
      : [shortcut.term];

  function choose(term: string, next: string) {
    edited.current = true;
    const removing = new Set<number>();
    let replaced = false;
    const updated = tokens
      .map((token, i) => {
        if (token !== term && token !== `-${term}`) return token;
        if (next && !replaced) {
          replaced = true;
          return next;
        }
        removing.add(i);
        // Removing an OR operand also removes one adjoining OR, not its peer.
        if (tokens[i - 1] === "OR" && !removing.has(i - 1)) removing.add(i - 1);
        else if (tokens[i + 1] === "OR") removing.add(i + 1);
        return token;
      })
      .filter((_, i) => !removing.has(i));
    if (next && !replaced) updated.push(next);
    onChange(updated.join(" "));
  }

  const selected = active[0];
  if (!shortcut.prefix) {
    return (
      <div className="flex shrink-0 items-center justify-between gap-1 rounded-full py-0.5 pr-1 pl-3 text-xs max-md:text-sm">
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <shortcut.icon className="size-3.5 text-muted-foreground" />
          {shortcut.label}
        </span>
        <ToggleGroup
          aria-label={shortcut.label}
          spacing={0}
          size="sm"
          value={selected ? [selected] : []}
          onValueChange={([next]) => choose(shortcut.term, next ?? "")}
          onMouseDown={(event) => event.preventDefault()}
          onKeyDown={(event) => event.stopPropagation()}
          className="rounded-full bg-muted/60 p-0.5"
        >
          {["Yes", "No"].map((answer) => (
            <ToggleGroupItem
              key={answer}
              value={answer === "Yes" ? shortcut.term : `-${shortcut.term}`}
              className="h-6 min-w-8 rounded-full px-1 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-foreground aria-pressed:text-background [@media(pointer:coarse)]:size-11"
            >
              {answer}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    );
  }
  const label = !selected
    ? shortcut.label
    : active.length > 1
      ? `${shortcut.label} (${active.length})`
      : `${selected.startsWith("-") ? "Not " : ""}${selected.replace(/^-/, "")}`;

  const clearable = active.length === 1;
  return (
    <div
      className={cn(
        "flex items-center rounded-full",
        selected && "bg-(--chrome-selected)",
        shortcut.term === "#" && "mt-2",
      )}
    >
      <DropdownMenu
        modal={false}
        onOpenChange={(open) => {
          // A body portal is inert while Find's native phone sheet owns the top layer.
          if (open) {
            edited.current = false;
            setContainer(trigger.current?.closest("dialog") ?? null);
          }
        }}
      >
        <DropdownMenuTrigger
          ref={trigger}
          onKeyDown={(event) => event.stopPropagation()}
          render={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="group h-8 min-w-0 flex-1 justify-start gap-2 rounded-full px-3 font-normal max-md:text-sm [@media(pointer:coarse)]:min-h-11"
            />
          }
        >
          {shortcut.icon ? (
            <shortcut.icon className="text-muted-foreground" />
          ) : (
            <span
              aria-hidden
              className="w-4 text-center text-base text-muted-foreground"
            >
              #
            </span>
          )}
          <span className="truncate">{label}</span>
          {!clearable && (
            <ChevronDownIcon
              data-icon="inline-end"
              className="ml-auto opacity-70 group-hover:opacity-70 group-focus-visible:opacity-70 md:opacity-0"
            />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          portalContainer={container ?? undefined}
          data-query-shortcut-menu
          finalFocus={() => (edited.current ? false : trigger.current)}
          onKeyDown={(event) => event.stopPropagation()}
          className="desktop-menu w-auto min-w-44 [&_[role^=menuitem]]:[@media(pointer:coarse)]:min-h-11"
        >
          {terms.map((term) => (
            <DropdownMenuGroup key={term}>
              {active.length > 0 && (
                <DropdownMenuLabel>{term}</DropdownMenuLabel>
              )}
              <DropdownMenuRadioGroup
                value={
                  tokens.includes(`-${term}`)
                    ? `-${term}`
                    : tokens.includes(term)
                      ? term
                      : ""
                }
              >
                {active.length > 0 && (
                  <DropdownMenuRadioItem
                    closeOnClick
                    value=""
                    onClick={() => choose(term, "")}
                  >
                    Remove filter
                  </DropdownMenuRadioItem>
                )}
                <DropdownMenuRadioItem
                  closeOnClick
                  value={term}
                  onClick={() => choose(term, term)}
                >
                  {active.length ? `Include ${term}` : shortcut.include}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem
                  closeOnClick
                  value={`-${term}`}
                  onClick={() => choose(term, `-${term}`)}
                >
                  {active.length ? `Exclude ${term}` : shortcut.exclude}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          ))}
          <DropdownMenuGroup>
            {active.length > 0 && (
              <DropdownMenuItem
                onClick={() => choose(shortcut.term, shortcut.term)}
              >
                {shortcut.term === "#" ? "Add tag…" : "Choose color…"}
              </DropdownMenuItem>
            )}
            {active.length === 0 && shortcut.term === "highlight:" && (
              <DropdownMenuItem
                onClick={() => choose(shortcut.term, shortcut.term)}
              >
                Choose color…
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {clearable && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="rounded-full [@media(pointer:coarse)]:size-11"
          aria-label={`Remove ${label} filter`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(terms[0]!, "")}
        >
          <CloseIcon />
        </Button>
      )}
    </div>
  );
}

/** The Match menu: rewrites the typed words as an exact phrase, whole words,
 *  exact case, or a pattern, so the syntax never has to be remembered. */
function TextMatchShortcut({
  query,
  onChange,
}: {
  query: string;
  onChange: (query: string) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const edited = useRef(false);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const current = currentTextMode(query);
  const active = current !== null && current !== "plain";
  const label =
    current === "mixed"
      ? "Match: mixed"
      : active
        ? textModes.find((m) => m.mode === current)!.label
        : "Match";

  return (
    <DropdownMenu
      modal={false}
      onOpenChange={(open) => {
        if (open) {
          edited.current = false;
          setContainer(trigger.current?.closest("dialog") ?? null);
        }
      }}
    >
      <DropdownMenuTrigger
        ref={trigger}
        onKeyDown={(event) => event.stopPropagation()}
        render={
          <Button
            type="button"
            variant={active ? "secondary" : "ghost"}
            size="xs"
            className={cn(
              "h-8 w-full justify-start gap-2 rounded-full px-3 font-normal max-md:text-sm [@media(pointer:coarse)]:min-h-11",
              active && "bg-(--chrome-selected) text-foreground",
            )}
          />
        }
      >
        <TextIcon className="text-muted-foreground" />
        {!active ? "Match text" : label}
        <ChevronDownIcon
          data-icon="inline-end"
          className="ml-auto opacity-70"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        portalContainer={container ?? undefined}
        data-query-shortcut-menu
        finalFocus={() => (edited.current ? false : trigger.current)}
        onKeyDown={(event) => event.stopPropagation()}
        className="desktop-menu w-auto min-w-52 [&_[role^=menuitem]]:[@media(pointer:coarse)]:min-h-11"
      >
        {current === null ? (
          <DropdownMenuLabel>Type words to match first</DropdownMenuLabel>
        ) : (
          <DropdownMenuRadioGroup value={current}>
            {textModes.map(({ mode, label, hint }) => (
              <DropdownMenuRadioItem
                key={mode}
                closeOnClick
                value={mode}
                onClick={() => {
                  edited.current = true;
                  onChange(setTextMode(query, mode));
                }}
              >
                {label}
                <span className="ml-auto pl-4 font-mono text-xs text-muted-foreground">
                  {hint}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
