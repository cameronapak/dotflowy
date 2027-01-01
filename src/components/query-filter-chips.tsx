import { useRef } from "react";

import {
  ChevronDownIcon,
  CircleCheckIcon,
  CloseIcon,
  ExternalLinkIcon,
  GlobeIcon,
  HighlighterIcon,
  IndentIcon,
  LinkIcon,
  ListIcon,
  SelectIcon,
  SquareCheckIcon,
  TextIcon,
  UserIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";

import {
  hasQuerySyntax,
  setFilterTerm,
  tokenizeQuery,
} from "../data/filter-query";
import { sourcesByValue, SOURCE_SERVICES } from "../data/source-apps";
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
  { icon: UserIcon, label: "Created by", term: "from:", prefix: true as const },
  {
    icon: ExternalLinkIcon,
    label: "Original service",
    term: "source:",
    prefix: true as const,
  },
  { icon: ListIcon, label: "Node type", term: "is:", prefix: true as const },
  {
    icon: GlobeIcon,
    label: "Link domain",
    term: "site:",
    prefix: true as const,
  },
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
  { icon: SelectIcon, label: "Source link", term: "has:source-link" },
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
    (item) => !item.prefix && matchesShortcut(term, item),
  );
  if (shortcut)
    return `${shortcut.label}: ${term.startsWith("-") ? "No" : "Yes"}`;
  const [key, value] = term.replace(/^-/, "").toLowerCase().split(":");
  const neg = term.startsWith("-") ? "Not " : "";
  if (key === "from" && value) {
    const app = sourcesByValue.get(value);
    if (app) return `${neg}Created by ${app}`;
  }
  if (key === "source" && value) {
    const service = SOURCE_SERVICES.find(
      (name) => name.toLowerCase() === value,
    );
    if (service) return `${neg}From ${service}`;
  }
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
  const term = token.replace(/^-/, "").toLowerCase();
  if (!shortcut.prefix) return term === shortcut.term;
  // Exact Yes/No controls take precedence over the broader Node type picker.
  return (
    term.startsWith(shortcut.term) &&
    !shortcuts.some((item) => !item.prefix && item.term === term)
  );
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

/** The match modes and filter shortcuts the native Find sheet lists. */
export function filterShortcuts(query: string) {
  return {
    current: currentTextMode(query),
    filterTermLabel,
    modes: textModes.map((item) => ({
      ...item,
      apply: () => setTextMode(query, item.mode),
    })),
    shortcuts: shortcuts.map((item) => ({
      ...item,
      matches: (token: string) => matchesShortcut(token, item),
    })),
  };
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
      <p className="px-3 py-2 text-xs text-muted-foreground">
        Use OR between alternatives. Start a term with - to exclude it.
      </p>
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
  const tokens = tokenizeQuery(query);
  const active = tokens.filter((token) => matchesShortcut(token, shortcut));
  const terms =
    shortcut.prefix && active.length
      ? [...new Set(active.map((token) => token.replace(/^-/, "")))]
      : [shortcut.term];

  function choose(term: string, next: string) {
    edited.current = true;
    onChange(setFilterTerm(tokens, term, next));
  }

  const selected = active[0];
  if (!shortcut.prefix) {
    return (
      <div className="flex shrink-0 items-center justify-between gap-1 rounded-full py-0.5 ps-3 pe-1 text-xs max-md:text-sm">
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <shortcut.icon className="size-3.5 text-muted-foreground" />
          {shortcut.label}
        </span>
        <ToggleGroup
          aria-label={shortcut.label}
          spacing={0}
          size="sm"
          value={selected ? [selected.toLowerCase()] : []}
          onValueChange={([next]) => choose(shortcut.term, next ?? "")}
          onMouseDown={(event) => event.preventDefault()}
          appearance="compact"
        >
          {["Yes", "No"].map((answer) => (
            <ToggleGroupItem
              key={answer}
              value={answer === "Yes" ? shortcut.term : `-${shortcut.term}`}
              appearance="compact"
            >
              {answer}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    );
  }
  if (!selected && shortcut.include === undefined) {
    return (
      <Button
        variant="ghost"
        size="xs"
        appearance="filter"
        className="h-8 justify-start gap-2 [@media(pointer:coarse)]:min-h-11"
        onClick={() => choose(shortcut.term, shortcut.term)}
      >
        <shortcut.icon className="text-muted-foreground" />
        {shortcut.label}
        <span aria-hidden className="ms-auto text-xs text-muted-foreground">
          {shortcut.term}
        </span>
      </Button>
    );
  }
  const label = !selected
    ? shortcut.label
    : active.length > 1
      ? `${shortcut.label} (${active.length})`
      : `${selected.startsWith("-") ? "Not " : ""}${filterTermLabel(selected.replace(/^-/, ""))}`;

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
          if (open) edited.current = false;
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
              appearance="filter"
              className="group h-8 min-w-0 flex-1 justify-start gap-2 [@media(pointer:coarse)]:min-h-11"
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
              className="ms-auto opacity-70 group-hover:opacity-70 group-focus-visible:opacity-70 md:opacity-0"
            />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          data-query-shortcut-menu
          finalFocus={() => (edited.current ? false : trigger.current)}
          onKeyDown={(event) => event.stopPropagation()}
          appearance="touch"
          className="w-auto min-w-44"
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
            {active.length > 0 && shortcut.term === "#" && (
              <DropdownMenuItem
                onClick={() => choose(shortcut.term, shortcut.term)}
              >
                Add tag…
              </DropdownMenuItem>
            )}
            {shortcut.term === "highlight:" && (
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
          className="[@media(pointer:coarse)]:size-11"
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
        if (open) edited.current = false;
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
            appearance="filter"
            data-active={active}
            className="h-8 w-full justify-start gap-2 [@media(pointer:coarse)]:min-h-11"
          />
        }
      >
        <TextIcon className="text-muted-foreground" />
        {!active ? "Match text" : label}
        <ChevronDownIcon
          data-icon="inline-end"
          className="ms-auto opacity-70"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-query-shortcut-menu
        finalFocus={() => (edited.current ? false : trigger.current)}
        onKeyDown={(event) => event.stopPropagation()}
        appearance="touch"
        className="w-auto min-w-52"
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
                <span className="ms-auto ps-4 font-mono text-xs text-muted-foreground">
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
