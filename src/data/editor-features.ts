import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { createCollection } from "@tanstack/react-db";
import { Data, Effect, Option, Schema } from "effect";
import { useSyncExternalStore } from "react";

import { hasWindow } from "../env";
import {
  DEFAULT_ALLO_SETTINGS,
  decodeAlloSettings,
  type AlloSettings,
} from "./allo-font";
import { subscribeCalendarSync } from "./calendar-sync";
import { resyncNodes, waitForSeqStrictE } from "./collection";
import { DEFAULT_WEEK_START, type WeekStart } from "./date-links";
import {
  DEFAULT_FOCUS_SETTINGS,
  focusSettingsSchema,
  type FocusSettings,
} from "./focus-settings";
import { kvFetch, kvPut, toKvRows } from "./kv-api";
import { outlineApi } from "./outline-api";
import { queryClient } from "./query-client";
import { withRequestBudget } from "./request-policy";
import {
  initialTips,
  mergeTips,
  tipProgress,
  type Lesson,
  type TipProgress,
} from "./tip-progress";
import {
  OutlineSeqSchema,
  WeekStartPreferenceSchema,
  WeekStartSchema,
} from "./wire-schema";

const KEYS = {
  tips: "tips:enabled",
  bible: "editor-feature:bible",
  daily: "editor-feature:daily",
  embeds: "editor-feature:embeds",
  focusSessions: "editor-feature:focus",
  externalEmbeds: "external-embeds",
  weekStart: "daily:week-start",
  // A pre-suspension daily:day-stream opt-in is not consent to the experiment.
  dayStream: "experiment:day-stream",
  weekStrip: "daily:week-strip",
  startOnToday: "daily:start-on-today",
  emptyDays: "daily:empty-days",
  focus: "focus:settings",
  presentation: "presentation:display",
  colorTheme: "appearance:color-theme",
  aiAppIcons: "appearance:ai-app-icons",
  indentGuides: "appearance:indent-guides",
  sandbarStream: "experiment:sandbar-stream",
  alloFont: "experiment:allo-font",
  alloSettings: "experiment:allo-font-settings",
} as const;
export type EditorFeature =
  | "bible"
  | "daily"
  | "embeds"
  | "focusSessions"
  | "tips";
/** An Appearance on/off switch; a missing row means on. */
export type AppearanceToggle = "aiAppIcons" | "indentGuides";
/** An opt-in Settings experiment; a missing row means off. */
export type ExperimentToggle = "sandbarStream" | "alloFont";
/** A Daily notes option that is a plain on/off switch (ADR 0070). */
export type DailyToggle = "dayStream" | "weekStrip" | "startOnToday";
export const EMPTY_DAYS_MODES = ["show", "fold", "skip"] as const;
/** How the Day stream presents Empty days (ADR 0070). */
export type EmptyDaysMode = (typeof EMPTY_DAYS_MODES)[number];

const presentationSchema = Schema.Struct({
  origins: Schema.Boolean,
  mirrors: Schema.Boolean,
  parent: Schema.Boolean,
  progress: Schema.Boolean,
  brand: Schema.Boolean,
});
export type PresentationDisplay = Schema.Schema.Type<typeof presentationSchema>;

const featureRowSchema = Schema.Struct({
  key: Schema.Literals([
    KEYS.tips,
    KEYS.bible,
    KEYS.daily,
    KEYS.embeds,
    KEYS.focusSessions,
    KEYS.externalEmbeds,
    KEYS.aiAppIcons,
    KEYS.indentGuides,
    KEYS.sandbarStream,
    KEYS.alloFont,
  ]),
  enabled: Schema.Boolean,
});
const dailyToggleRowSchema = Schema.Struct({
  key: Schema.Literals([KEYS.dayStream, KEYS.weekStrip, KEYS.startOnToday]),
  enabled: Schema.Boolean,
});
const emptyDaysRowSchema = Schema.Struct({
  key: Schema.Literal(KEYS.emptyDays),
  emptyDays: Schema.Literals(EMPTY_DAYS_MODES),
});
const rowSchema = Schema.Union([
  tipProgress,
  featureRowSchema,
  WeekStartPreferenceSchema,
  dailyToggleRowSchema,
  emptyDaysRowSchema,
  Schema.Struct({
    key: Schema.Literal(KEYS.focus),
    settings: focusSettingsSchema,
  }),
  Schema.Struct({
    key: Schema.Literal(KEYS.presentation),
    display: presentationSchema,
  }),
  // Any string: an id from a newer client must not fail the whole decode.
  // color-theme.ts maps an unknown id to the default theme (ADR 0082).
  Schema.Struct({
    key: Schema.Literal(KEYS.colorTheme),
    theme: Schema.String,
  }),
  // Undecoded here, like the theme id: allo-font.ts decodes it, so a value
  // from a newer client falls back to the default knobs (ADR 0104).
  Schema.Struct({
    key: Schema.Literal(KEYS.alloSettings),
    settings: Schema.Unknown,
  }),
]);
type PreferenceRow = Schema.Schema.Type<typeof rowSchema>;
const isPreferenceKey = Schema.is(
  Schema.Struct({
    key: Schema.Literals([
      KEYS.tips,
      initialTips.key,
      KEYS.bible,
      KEYS.daily,
      KEYS.embeds,
      KEYS.focusSessions,
      KEYS.externalEmbeds,
      KEYS.aiAppIcons,
      KEYS.indentGuides,
      KEYS.sandbarStream,
      KEYS.alloFont,
      KEYS.weekStart,
      KEYS.dayStream,
      KEYS.weekStrip,
      KEYS.startOnToday,
      KEYS.emptyDays,
      KEYS.focus,
      KEYS.presentation,
      KEYS.colorTheme,
      KEYS.alloSettings,
    ]),
  }),
);

async function savePreferences({
  transaction,
}: {
  transaction: Parameters<typeof toKvRows>[0];
}) {
  const rows = toKvRows(transaction);
  await kvPut("account-prefs", rows);
  // A calendar refresh can still be returning the signup default when a
  // user changes their starting page. Reconcile before dropping the overlay.
  return {
    refetch: rows.some(
      (row) =>
        row.key === KEYS.startOnToday ||
        row.key === KEYS.tips ||
        row.key === initialTips.key,
    ),
  };
}

const collection = createCollection(
  queryCollectionOptions({
    id: "editor-features",
    queryKey: ["kv", "account-prefs", "editor-features"],
    queryClient,
    queryFn: async () => {
      // account-prefs also contains internal retirement records. Decode only
      // our namespaced rows; never overwrite or expose unrelated preferences.
      const values = await kvFetch("account-prefs", Schema.Unknown);
      const decoded = await Effect.runPromise(
        Schema.decodeUnknownEffect(Schema.Array(rowSchema))(
          values.filter(isPreferenceKey),
        ),
      );
      return [...decoded];
    },
    getKey: (row: PreferenceRow) => row.key,
    schema: Schema.toStandardSchemaV1(rowSchema),
    onInsert: savePreferences,
    onUpdate: savePreferences,
  }),
);

interface FeatureSnapshot {
  tips: boolean;
  progress: TipProgress;
  bible: boolean;
  daily: boolean;
  embeds: boolean;
  focusSessions: boolean;
  externalEmbeds: boolean;
  externalEmbedsSaving: boolean;
  weekStart: WeekStart;
  weekStartSaving: boolean;
  dayStream: boolean;
  weekStrip: boolean;
  startOnToday: boolean;
  emptyDays: EmptyDaysMode;
  focus: FocusSettings;
  presentation: PresentationDisplay;
  /** The synced color theme id, or null when the account has none (ADR 0082). */
  colorTheme: string | null;
  aiAppIcons: boolean;
  indentGuides: boolean;
  sandbarStream: boolean;
  alloFont: boolean;
  alloSettings: AlloSettings;
  ready: boolean;
  error: boolean;
}
const INITIAL: FeatureSnapshot = {
  tips: false,
  progress: initialTips,
  bible: true,
  daily: true,
  embeds: true,
  focusSessions: true,
  externalEmbeds: false,
  externalEmbedsSaving: false,
  weekStart: DEFAULT_WEEK_START,
  weekStartSaving: false,
  dayStream: false,
  weekStrip: true,
  startOnToday: false,
  emptyDays: "show",
  focus: DEFAULT_FOCUS_SETTINGS,
  presentation: {
    origins: false,
    mirrors: true,
    parent: true,
    progress: true,
    brand: true,
  },
  colorTheme: null,
  aiAppIcons: true,
  indentGuides: true,
  sandbarStream: false,
  alloFont: false,
  alloSettings: DEFAULT_ALLO_SETTINGS,
  ready: false,
  error: false,
};
let snapshot = INITIAL;
let lastAlloSettingsValue: unknown;
let syncedWeekStart: WeekStart | null = null;
let started = false;
let weekStartSaving = false;
let externalEmbedsPendingSaves = 0;
let externalEmbedsMaskedOff = false;
let externalEmbedsSaveTail = Promise.resolve();
let externalEmbedsIntent = 0;
const listeners = new Set<() => void>();

function rebuild(ready = snapshot.ready, error = snapshot.error) {
  const rows = collection.toArray;
  const tips = rows.some((row) => row.key === KEYS.tips && row.enabled);
  const progress =
    rows.find((row) => row.key === initialTips.key) ?? initialTips;
  const bibleRow = rows.find((r) => r.key === KEYS.bible);
  const dailyRow = rows.find((r) => r.key === KEYS.daily);
  const embedsRow = rows.find((r) => r.key === KEYS.embeds);
  const focusSessionsRow = rows.find((r) => r.key === KEYS.focusSessions);
  const externalEmbedsRow = rows.find((r) => r.key === KEYS.externalEmbeds);
  const weekStartRow = rows.find((r) => r.key === KEYS.weekStart);
  const weekStripRow = rows.find((r) => r.key === KEYS.weekStrip);
  const emptyDaysRow = rows.find((r) => r.key === KEYS.emptyDays);
  const focusRow = rows.find((r) => r.key === KEYS.focus);
  const presentation =
    rows.find((r) => r.key === KEYS.presentation)?.display ??
    INITIAL.presentation;
  const colorThemeRow = rows.find((r) => r.key === KEYS.colorTheme);
  const colorTheme =
    colorThemeRow?.key === KEYS.colorTheme ? colorThemeRow.theme : null;
  const aiAppIconsRow = rows.find((r) => r.key === KEYS.aiAppIcons);
  const aiAppIcons =
    aiAppIconsRow?.key === KEYS.aiAppIcons ? aiAppIconsRow.enabled : true;
  const indentGuidesRow = rows.find((r) => r.key === KEYS.indentGuides);
  const indentGuides =
    indentGuidesRow?.key === KEYS.indentGuides ? indentGuidesRow.enabled : true;
  const sandbarStreamRow = rows.find((r) => r.key === KEYS.sandbarStream);
  const sandbarStream =
    sandbarStreamRow?.key === KEYS.sandbarStream && sandbarStreamRow.enabled;
  const alloFontRow = rows.find((r) => r.key === KEYS.alloFont);
  const alloFont = alloFontRow?.key === KEYS.alloFont && alloFontRow.enabled;
  const alloSettingsRow = rows.find((r) => r.key === KEYS.alloSettings);
  const alloSettingsValue =
    alloSettingsRow?.key === KEYS.alloSettings
      ? alloSettingsRow.settings
      : undefined;
  // Keep the decoded object while the stored value is unchanged, so listeners
  // can compare by identity.
  const alloSettings =
    alloSettingsValue === lastAlloSettingsValue
      ? snapshot.alloSettings
      : Option.getOrElse(
          decodeAlloSettings(alloSettingsValue),
          () => DEFAULT_ALLO_SETTINGS,
        );
  lastAlloSettingsValue = alloSettingsValue;
  const focus =
    focusRow?.key === KEYS.focus ? focusRow.settings : DEFAULT_FOCUS_SETTINGS;
  const streamRow = rows.find((r) => r.key === KEYS.dayStream);
  const dayStream =
    ready && streamRow?.key === KEYS.dayStream && streamRow.enabled;
  const startOnToday = rows.some(
    (row) => row.key === KEYS.startOnToday && row.enabled,
  );
  // Missing rows mean the defaults (ADR 0070).
  const weekStrip =
    weekStripRow && "enabled" in weekStripRow ? weekStripRow.enabled : true;
  const emptyDays =
    emptyDaysRow && "emptyDays" in emptyDaysRow
      ? emptyDaysRow.emptyDays
      : "show";
  const bible = bibleRow?.key === KEYS.bible ? bibleRow.enabled : true;
  const daily = dailyRow?.key === KEYS.daily ? dailyRow.enabled : true;
  const embeds = embedsRow?.key === KEYS.embeds ? embedsRow.enabled : true;
  const focusSessions =
    focusSessionsRow?.key === KEYS.focusSessions
      ? focusSessionsRow.enabled
      : true;
  // External loading fails closed. A local revoke masks even stale/refetched
  // server truth, and readiness alone never implies consent.
  const externalEmbeds =
    ready &&
    !externalEmbedsMaskedOff &&
    externalEmbedsRow?.key === KEYS.externalEmbeds &&
    externalEmbedsRow.enabled;
  const externalEmbedsSaving = externalEmbedsPendingSaves > 0;
  const weekStart =
    syncedWeekStart ??
    (weekStartRow?.key === KEYS.weekStart
      ? weekStartRow.weekStart
      : DEFAULT_WEEK_START);
  if (
    snapshot.bible === bible &&
    snapshot.tips === tips &&
    snapshot.progress === progress &&
    snapshot.daily === daily &&
    snapshot.embeds === embeds &&
    snapshot.focusSessions === focusSessions &&
    snapshot.externalEmbeds === externalEmbeds &&
    snapshot.externalEmbedsSaving === externalEmbedsSaving &&
    snapshot.weekStart === weekStart &&
    snapshot.weekStartSaving === weekStartSaving &&
    snapshot.dayStream === dayStream &&
    snapshot.weekStrip === weekStrip &&
    snapshot.startOnToday === startOnToday &&
    snapshot.emptyDays === emptyDays &&
    snapshot.focus === focus &&
    snapshot.presentation === presentation &&
    snapshot.colorTheme === colorTheme &&
    snapshot.aiAppIcons === aiAppIcons &&
    snapshot.indentGuides === indentGuides &&
    snapshot.sandbarStream === sandbarStream &&
    snapshot.alloFont === alloFont &&
    snapshot.alloSettings === alloSettings &&
    snapshot.ready === ready &&
    snapshot.error === error
  )
    return;
  snapshot = {
    tips,
    progress,
    bible,
    daily,
    embeds,
    focusSessions,
    externalEmbeds,
    externalEmbedsSaving,
    weekStart,
    weekStartSaving,
    dayStream,
    weekStrip,
    startOnToday,
    emptyDays,
    focus,
    presentation,
    colorTheme,
    aiAppIcons,
    indentGuides,
    sandbarStream,
    alloFont,
    alloSettings,
    ready,
    error,
  };
  for (const listener of listeners) listener();
}

function ensureStarted() {
  if (started || !hasWindow()) return;
  started = true;
  collection.subscribeChanges(() => rebuild(), { includeInitialState: true });
  // Empty collections emit no row change; readiness is a separate contract.
  void collection.toArrayWhenReady().then(
    () => rebuild(true, false),
    () => rebuild(false, true),
  );
  // QueryClient has no mounted React provider in this SPA. Refresh this account
  // collection explicitly on tab focus, retaining the last good values if offline.
  const refresh = () => {
    void collection.utils.refetch({ throwOnError: true }).then(
      () => rebuild(true, false),
      () => rebuild(snapshot.ready, true),
    );
  };
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refresh();
  });
  subscribeCalendarSync((calendar) => {
    syncedWeekStart = calendar.weekStart;
    rebuild(snapshot.ready, snapshot.error);
    void collection.utils.refetch({ throwOnError: true }).then(
      () => {
        if (syncedWeekStart === calendar.weekStart) syncedWeekStart = null;
        rebuild(true, false);
      },
      () => rebuild(snapshot.ready, true),
    );
  });
}

export function subscribeEditorFeatures(listener: () => void): () => void {
  // Registration is inert: the registry subscribes at module load, before auth.
  // Fetching starts only through a signed-in hook or loadEditorFeatures().
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getEditorFeatures(): FeatureSnapshot {
  ensureStarted();
  return snapshot;
}

/** Read-only snapshot for plugin registrations, which run before auth. */
export function peekEditorFeatures(): FeatureSnapshot {
  return snapshot;
}

async function saveProgress(progress: TipProgress) {
  const transaction = collection.has(progress.key)
    ? collection.update(progress.key, (draft) => {
        if (draft.key === progress.key) Object.assign(draft, progress);
      })
    : collection.insert(progress);
  return transaction.isPersisted.promise;
}

export async function resetTips() {
  await saveProgress({
    ...initialTips,
    generation: snapshot.progress.generation + 1,
  });
}

export function canTeach(lesson: Lesson) {
  const { ready, error, tips, progress } = snapshot;
  return (
    ready &&
    !error &&
    tips &&
    (lesson === "slash"
      ? progress.commands.length < 3
      : !progress.retired.includes(lesson))
  );
}

export function learn(lesson: Lesson) {
  if (!canTeach(lesson)) return;
  const progress = mergeTips(snapshot.progress, {
    ...initialTips,
    generation: snapshot.progress.generation,
    ...(lesson === "slash"
      ? { commands: [crypto.randomUUID()] }
      : { retired: [lesson] }),
  });
  // Learning is best effort. The collection rolls back failed saves; never
  // interrupt writing or the command that triggered one.
  void saveProgress(progress).catch(() => rebuild());
}

export function useEditorFeatures(): FeatureSnapshot {
  return useSyncExternalStore(
    subscribeEditorFeatures,
    getEditorFeatures,
    () => INITIAL,
  );
}

export async function loadEditorFeatures(): Promise<void> {
  ensureStarted();
  await collection.toArrayWhenReady();
  rebuild(true, false);
}

export async function retryEditorFeatures(): Promise<void> {
  await collection.utils.refetch({ throwOnError: true });
  rebuild(true, false);
}

const pendingFeatureSaves = new Set<Promise<void>>();

/** Resolves once every feature switch save in flight has persisted or rolled
 *  back. A listener reacting to an optimistic switch can wait on this before
 *  doing something it cannot undo. */
export async function featureSavesSettled(): Promise<void> {
  while (pendingFeatureSaves.size > 0)
    await Promise.allSettled(pendingFeatureSaves);
}

export async function setEditorFeature(
  feature: EditorFeature,
  enabled: boolean,
): Promise<void> {
  await loadEditorFeatures();
  const key = KEYS[feature];
  // Registered before the optimistic write, whose listeners run synchronously.
  let settle!: () => void;
  const pending = new Promise<void>((resolve) => {
    settle = resolve;
  });
  pendingFeatureSaves.add(pending);
  try {
    const transaction = collection.has(key)
      ? collection.update(key, (draft) => {
          if ("enabled" in draft) draft.enabled = enabled;
        })
      : collection.insert({ key, enabled });
    await transaction.isPersisted.promise;
  } finally {
    pendingFeatureSaves.delete(pending);
    settle();
  }
}

/** Persist one Daily notes on/off option (ADR 0070). Optimistic, like
 *  {@link setEditorFeature}: the collection rolls back on a failed save. */
export async function setDailyToggle(
  option: DailyToggle,
  enabled: boolean,
): Promise<void> {
  await loadEditorFeatures();
  const key = KEYS[option];
  const transaction = collection.has(key)
    ? collection.update(key, (draft) => {
        if ("enabled" in draft) draft.enabled = enabled;
      })
    : collection.insert({ key, enabled });
  await transaction.isPersisted.promise;
}

/** Persist how the Day stream presents Empty days (ADR 0070). */
export async function setEmptyDaysMode(mode: EmptyDaysMode): Promise<void> {
  await loadEditorFeatures();
  const key = KEYS.emptyDays;
  const transaction = collection.has(key)
    ? collection.update(key, (draft) => {
        if ("emptyDays" in draft) draft.emptyDays = mode;
      })
    : collection.insert({ key, emptyDays: mode });
  await transaction.isPersisted.promise;
}

export async function setFocusSettings(settings: FocusSettings): Promise<void> {
  await loadEditorFeatures();
  const key = KEYS.focus;
  const transaction = collection.has(key)
    ? collection.update(key, (draft) => {
        if ("settings" in draft) draft.settings = settings;
      })
    : collection.insert({ key, settings });
  await transaction.isPersisted.promise;
}

// All switches share one row. Apply rapid changes in order, even across talks.
let presentationSave = Promise.resolve();
export function setPresentationOption(
  option: keyof PresentationDisplay,
  enabled: boolean,
): Promise<void> {
  const save = presentationSave.then(async () => {
    await loadEditorFeatures();
    const key = KEYS.presentation;
    const transaction = collection.has(key)
      ? collection.update(key, (draft) => {
          if (draft.key === key) draft.display[option] = enabled;
        })
      : collection.insert({
          key,
          display: { ...INITIAL.presentation, [option]: enabled },
        });
    await transaction.isPersisted.promise;
  });
  presentationSave = save.catch(() => undefined);
  return save;
}

/** Persist the account's color theme (ADR 0082). Optimistic: a failed save
 *  rolls back, and the synced snapshot carries the old theme again. */
export async function setColorThemePreference(theme: string): Promise<void> {
  await loadEditorFeatures();
  const key = KEYS.colorTheme;
  const transaction = collection.has(key)
    ? collection.update(key, (draft) => {
        if ("theme" in draft) draft.theme = theme;
      })
    : collection.insert({ key, theme });
  await transaction.isPersisted.promise;
}

/** Persist an Appearance switch, such as source logos (ADR 0081) or indent
 *  guides (ADR 0093), or an opt-in experiment such as Sandbar Stream
 *  (ADR 0097) or the Allo font (ADR 0104). Optimistic: a failed save rolls back. */
export async function setAppearanceToggle(
  toggle: AppearanceToggle | ExperimentToggle,
  enabled: boolean,
): Promise<void> {
  await loadEditorFeatures();
  const key = KEYS[toggle];
  const transaction = collection.has(key)
    ? collection.update(key, (draft) => {
        if ("enabled" in draft) draft.enabled = enabled;
      })
    : collection.insert({ key, enabled });
  await transaction.isPersisted.promise;
}

/** Persist the Allo font knobs (ADR 0104). Optimistic: a failed save rolls
 *  back. */
export async function setAlloSettingsPreference(
  settings: AlloSettings,
): Promise<void> {
  await loadEditorFeatures();
  const key = KEYS.alloSettings;
  const transaction = collection.has(key)
    ? collection.update(key, (draft) => {
        if ("settings" in draft) draft.settings = settings;
      })
    : collection.insert({ key, settings });
  await transaction.isPersisted.promise;
}

/** Persist account-wide permission to contact supported embed providers.
 * Enabling is pessimistic; revocation is locally effective before its write. */
export function setExternalEmbeds(enabled: boolean): Promise<void> {
  const intent = ++externalEmbedsIntent;
  externalEmbedsPendingSaves += 1;
  // Revoke immediately; approval (including after a failed revoke) waits for persistence.
  externalEmbedsMaskedOff = true;
  rebuild();

  const save = externalEmbedsSaveTail.then(async () => {
    try {
      await loadEditorFeatures();
      await kvPut("account-prefs", [
        {
          key: KEYS.externalEmbeds,
          value: { key: KEYS.externalEmbeds, enabled },
        },
      ]);
      await collection.utils.refetch({ throwOnError: true });
      if (intent === externalEmbedsIntent) externalEmbedsMaskedOff = !enabled;
      rebuild(true, false);
    } catch (cause) {
      if (intent === externalEmbedsIntent) externalEmbedsMaskedOff = true;
      rebuild(snapshot.ready, true);
      throw cause;
    } finally {
      externalEmbedsPendingSaves -= 1;
      rebuild();
    }
  });
  externalEmbedsSaveTail = save.catch(() => undefined);
  return save;
}

class WeekStartMigrationError extends Data.TaggedError(
  "WeekStartMigrationError",
)<{ cause: unknown }> {
  get message() {
    return "week-start migration failed";
  }
}

const weekStartResponseSchema = Schema.Struct({
  weekStart: WeekStartSchema,
  seq: OutlineSeqSchema,
});

type WeekStartRequest =
  | { operation: "canonicalize" }
  | { operation: "set"; weekStart: WeekStart };

async function requestWeekStartMigration(
  request: WeekStartRequest,
): Promise<WeekStart> {
  const receipt = withRequestBudget(
    Effect.tryPromise(async (signal) => {
      const response = await fetch(`${outlineApi}/daily/week-start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(weekStartResponseSchema)),
      Effect.filterOrFail(
        ({ weekStart }) =>
          request.operation === "canonicalize" ||
          request.weekStart === weekStart,
        () => new WeekStartMigrationError({ cause: "Unexpected week start" }),
      ),
    ),
    () =>
      new WeekStartMigrationError({ cause: "Week start request timed out" }),
  );
  // A lost reply need not mean the transaction failed. Recover via sync,
  // never by resending the change. The echo has its own deadline (ADR 0068).
  const result = await Effect.runPromise(
    receipt.pipe(
      Effect.tap(({ seq }) => waitForSeqStrictE(seq)),
      Effect.tapError(() => Effect.sync(resyncNodes)),
      Effect.mapError((cause) =>
        cause instanceof WeekStartMigrationError
          ? cause
          : new WeekStartMigrationError({ cause }),
      ),
    ),
  );
  await collection.utils.refetch({ throwOnError: true });
  rebuild(true, false);
  return result.weekStart;
}

let canonicalWeekStart: WeekStart | null = null;
let canonicalizing: Promise<void> | null = null;

/** Ensure legacy ISO week keys have passed through the authoritative migration
 *  even when the effective default remains Monday. One request per preference
 *  value per session; a failed request remains retryable. */
export async function ensureWeekStartCanonical(): Promise<void> {
  await loadEditorFeatures();
  if (canonicalWeekStart === snapshot.weekStart) return;
  if (canonicalizing) return canonicalizing;
  canonicalizing = requestWeekStartMigration({ operation: "canonicalize" })
    .then((weekStart) => {
      canonicalWeekStart = weekStart;
    })
    .finally(() => {
      canonicalizing = null;
    });
  return canonicalizing;
}

/** Change calendar meaning only after the Durable Object atomically migrates the
 *  Daily scaffold and preference. No optimistic local flip: failure preserves
 *  the old account model. */
export async function setWeekStart(weekStart: WeekStart): Promise<void> {
  await loadEditorFeatures();
  weekStartSaving = true;
  rebuild();
  try {
    if (snapshot.weekStart === weekStart) {
      await ensureWeekStartCanonical();
      return;
    }
    await requestWeekStartMigration({ operation: "set", weekStart });
    canonicalWeekStart = weekStart;
  } finally {
    weekStartSaving = false;
    rebuild();
  }
}
