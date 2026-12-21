import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import type { Lesson } from "../data/tip-progress";

import { addDays, formatDateLabel, localDateKey } from "../data/date-links";
import { canTeach, learn, useEditorFeatures } from "../data/editor-features";
import { getTreeIndex } from "../data/tree-store";
import { useSession } from "../lib/auth-client";
import { getMappedId } from "../plugins/daily/daily-index";
import { readSource } from "./inline-code";

function secondSibling(el: HTMLElement) {
  const { byId } = getTreeIndex();
  const node = byId.get(el.dataset.historyKey ?? "");
  const previous = node?.prevSiblingId && byId.get(node.prevSiblingId);
  return previous && !previous.prevSiblingId && previous.text.trim().length > 0;
}

function returnTarget() {
  const today = localDateKey();
  const calendar = document.querySelector("[data-week-calendar]");
  const first =
    calendar?.querySelector<HTMLElement>("[data-day-key]")?.dataset.dayKey;
  if (
    !calendar ||
    !first ||
    !calendar.querySelector(`[data-day-key="${today}"][aria-pressed="true"]`) ||
    !document.querySelector('[data-entry="page"], [data-empty-page]')
  )
    return;
  const { byId, childrenByParent } = getTreeIndex();
  const earliest = addDays(first, -7);
  for (
    let date = addDays(today, -1);
    date >= earliest;
    date = addDays(date, -1)
  ) {
    const id = getMappedId(date);
    if (
      !id ||
      !childrenByParent.get(id)?.some((child) => byId.get(child)?.text.trim())
    )
      continue;
    const target = calendar.querySelector<HTMLElement>(
      date < first
        ? '[aria-label="Previous week"]'
        : `[data-day-key="${date}"]`,
    );
    if (target)
      return {
        target,
        text:
          date === addDays(today, -1)
            ? "Yesterday’s notes"
            : `Notes from ${formatDateLabel(date)}`,
      };
  }
}

export function EditorTips({
  fromParentNavigation,
}: {
  fromParentNavigation: boolean;
}) {
  const { ready, tips, error, progress } = useEditorFeatures();
  return ready && tips && !error ? (
    <SessionTip
      generation={progress.generation}
      fromParentNavigation={fromParentNavigation}
    />
  ) : null;
}

function SessionTip({
  generation,
  fromParentNavigation,
}: {
  generation: number;
  fromParentNavigation: boolean;
}) {
  const { data } = useSession();
  const userId = data?.user.id;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const hint = ref.current;
    if (!hint || !userId) return;
    const key = `tips:${userId}`;
    try {
      if (sessionStorage.getItem(key) === String(generation)) return;
    } catch {
      return;
    }
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    const touch = matchMedia("(pointer: coarse)").matches;
    let timer: number | undefined;
    let anchor: HTMLElement | null = null;
    let title = "";
    let spent = false;
    let explored: HTMLElement | null = null;
    const observer = new MutationObserver(() => {
      if (
        anchor &&
        (!anchor.isConnected ||
          document.querySelector(
            '[role="dialog"], [role="menu"], [role="listbox"]',
          ))
      )
        clear();
    });
    function clear() {
      observer.disconnect();
      explored = null;
      window.clearTimeout(timer);
      if (anchor) {
        if (title) anchor.title = title;
        anchor.removeAttribute("data-writing-tip");
        if (anchor.getAttribute("aria-describedby") === "editor-tip")
          anchor.removeAttribute("aria-describedby");
        anchor = null;
      }
      if (hint?.textContent) hint.textContent = "";
    }
    function offer(
      lesson: Lesson,
      delay: number,
      resolve: () => { target: HTMLElement | null; text: string } | undefined,
      inline = false,
    ) {
      if (spent || !canTeach(lesson)) return;
      clear();
      timer = window.setTimeout(() => {
        const candidate = resolve();
        if (
          !candidate?.target ||
          !hint ||
          !candidate.target.isConnected ||
          !canTeach(lesson) ||
          document.hidden ||
          document.getSelection()?.isCollapsed === false ||
          document.querySelector(
            '[role="dialog"], [role="menu"], [role="listbox"], .outline-node[data-selected]',
          )
        )
          return;
        const { target, text } = candidate;
        if (
          target.matches(".node-text") &&
          (target !== document.activeElement ||
            target.dataset.entry !== "blank" ||
            readSource(target))
        )
          return;
        const rect = target.getBoundingClientRect();
        if (
          !rect.width ||
          !rect.height ||
          rect.bottom < 0 ||
          rect.top > innerHeight ||
          target.checkVisibility?.({ opacityProperty: true }) === false
        )
          return;
        anchor = target;
        title = target.title;
        if (title) target.removeAttribute("title");
        hint.textContent = text;
        hint.classList.toggle("sr-only", inline);
        if (inline) target.dataset.writingTip = text;
        else {
          const center = rect.left + rect.width / 2;
          const left = Math.max(
            8,
            Math.min(
              innerWidth - hint.offsetWidth - 8,
              center - hint.offsetWidth / 2,
            ),
          );
          const above = rect.top > hint.offsetHeight + 10;
          hint.style.left = `${left}px`;
          hint.style.top = `${above ? rect.top - hint.offsetHeight - 9 : rect.bottom + 4}px`;
          hint.dataset.side = above ? "above" : "below";
          hint.style.setProperty("--tip-arrow", `${center - left}px`);
        }
        if (!target.hasAttribute("aria-describedby"))
          target.setAttribute("aria-describedby", "editor-tip");
        spent = true;
        observer.observe(document.body, { childList: true, subtree: true });
        try {
          sessionStorage.setItem(key, String(generation));
        } catch {
          /* Keep the in-memory limit. */
        }
        if (lesson !== "slash") learn(lesson);
      }, delay);
    }
    function focus() {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || el.dataset.entry !== "blank") return;
      if (secondSibling(el) && canTeach("nest")) {
        offer(
          "nest",
          1200,
          () =>
            secondSibling(el)
              ? {
                  target: touch
                    ? document.querySelector<HTMLElement>(
                        '[aria-label="Indent"]',
                      )
                    : el,
                  text: touch
                    ? "Nest under the first bullet"
                    : "Tab to nest under the first bullet",
                }
              : undefined,
          !touch,
        );
      } else {
        offer(
          "slash",
          800,
          () => ({
            target: el,
            text:
              touch &&
              document.querySelector(
                '[data-mobile-bar] [aria-label="Command menu"]',
              )
                ? "Tap / for commands"
                : "Type / for commands",
          }),
          true,
        );
      }
    }
    function explore(event: Event) {
      if (touch || spent || !(event.target instanceof Element)) return;
      const target = event.target.closest<HTMLElement>(
        '.outline-row .bullet, .collapse-toggle[aria-expanded="true"], .breadcrumb [aria-label="Home"]',
      );
      if (!target || target === explored) return;
      const lesson = target.matches(".bullet")
        ? "zoom"
        : target.matches(".collapse-toggle")
          ? "fold"
          : "home";
      const text = {
        zoom: "Open as a page",
        fold: "Fold this list",
        home: "Home · Your whole outline",
      }[lesson];
      offer(lesson, 550, () => ({ target, text }));
      explored = target;
    }
    document.addEventListener("pointerover", explore, options);
    document.addEventListener("focusin", explore, options);
    document.addEventListener(
      "pointerout",
      (event) => {
        if (
          explored &&
          !(
            event.relatedTarget instanceof Node &&
            explored.contains(event.relatedTarget)
          )
        )
          clear();
      },
      options,
    );
    for (const event of [
      "input",
      "beforeinput",
      "compositionstart",
      "paste",
      "focusout",
      "keydown",
      "pointerdown",
      "visibilitychange",
    ])
      document.addEventListener(event, clear, options);
    document.addEventListener(
      "selectionchange",
      () => {
        if (!document.getSelection()?.isCollapsed) clear();
      },
      options,
    );
    document.addEventListener("focusin", focus, options);
    window.addEventListener("blur", clear, { signal: controller.signal });
    window.addEventListener("resize", clear, options);
    window.addEventListener(
      "scroll",
      () => {
        if (anchor) clear();
      },
      options,
    );
    if (touch && fromParentNavigation)
      offer("home", 650, () =>
        document.querySelector(".zoomed-title [data-daily-week]")
          ? {
              target: document.querySelector<HTMLElement>(
                '[aria-label="Show breadcrumbs"]',
              ),
              text: "Find Home here",
            }
          : undefined,
      );
    else offer("return", 1500, returnTarget);
    focus();
    return () => {
      controller.abort();
      clear();
    };
  }, [userId, generation, fromParentNavigation]);
  return createPortal(
    <div
      ref={ref}
      id="editor-tip"
      role="status"
      className="pointer-events-none fixed z-50 rounded-md bg-foreground text-xs text-background not-empty:px-3 not-empty:py-1"
    />,
    document.body,
  );
}
