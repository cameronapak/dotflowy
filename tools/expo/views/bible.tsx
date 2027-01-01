import { OSIS_BOOK_CODES, OSIS_BOOK_NAMES } from "grab-bcv";

import type { NativeViewComponents, NativeViews } from "@/host/native";

import type { Item } from "../surface";

import { note } from "../data-panels";
import { returnToEditing, useSurface } from "../panels";

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function numbers(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i + 1);
}

function BibleEdit(p: NativeViews["bibleEdit"]) {
  const submit = () => {
    if (!p.normalized) return;
    p.submit();
    returnToEditing(undefined, p.focus);
  };
  const rows: Item[] = [
    {
      label: "Passage",
      input: {
        value: p.draft,
        placeholder: "John 3:16",
        change: p.change,
        submit,
        autofocus: true,
        revision: p.revision,
      },
    },
    note(p.normalized ?? "No matching passage"),
  ];
  if (p.suggestions.length > 0)
    rows.push(
      ...p.suggestions.map((suggestion, index) => ({
        header: index === 0 ? "Suggestions" : undefined,
        label: suggestion.label,
        detail: capitalize(suggestion.kind),
        run: () => p.pickSuggestion(suggestion.insertText),
      })),
    );
  rows.push(
    {
      label: "Book",
      selected: Math.max(0, OSIS_BOOK_CODES.indexOf(p.book)),
      choices: OSIS_BOOK_CODES.map((code) => ({
        label: OSIS_BOOK_NAMES[code],
        run: () => p.setBook(code),
      })),
    },
    {
      label: "Chapter",
      selected: Math.max(0, p.chapter - 1),
      choices: numbers(p.maxChapter).map((chapter) => ({
        label: String(chapter),
        run: () => p.setChapter(chapter),
      })),
    },
    {
      label: "Start verse",
      selected: p.startVerse ?? 0,
      choices: [
        { label: "All verses", run: () => p.setStartVerse(null) },
        ...numbers(p.maxVerse).map((verse) => ({
          label: String(verse),
          run: () => p.setStartVerse(verse),
        })),
      ],
    },
  );
  if (p.startVerse != null) {
    const start = p.startVerse;
    rows.push({
      label: "End verse",
      selected: Math.max(0, (p.endVerse ?? start) - start),
      choices: numbers(p.maxVerse)
        .filter((verse) => verse >= start)
        .map((verse) => ({
          label: String(verse),
          run: () => p.setEndVerse(verse),
        })),
    });
  }
  useSurface(
    {
      title: "Edit passage",
      close: p.close,
      rows,
      tools: [
        { label: "Open passage", disabled: !p.normalized, run: p.open },
        { label: "Done", primary: true, disabled: !p.normalized, run: submit },
      ],
    },
    70,
  );
  return null;
}

export const bibleViews = {
  bibleEdit: BibleEdit,
} satisfies Partial<NativeViewComponents>;
