import { useLocation } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { ActionButton } from "@/components/ui/action-button";
import { hasNativeHost, NativeView } from "@/host/native";
import {
  AttachmentIcon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  FileUploadIcon,
  LoaderIcon,
  MonitorIcon,
  MoonIcon,
  SunIcon,
} from "@/lib/icons";

import { parseCustomTheme, seedColor } from "../data/custom-theme";
import {
  resetTips,
  retryEditorFeatures,
  setAppearanceToggle,
  setDailyToggle,
  setEditorFeature,
  setExternalEmbeds,
  setWeekStart,
  useEditorFeatures,
  type AppearanceToggle,
  type EditorFeature,
} from "../data/editor-features";
import { useMembership } from "../data/membership";
import {
  copyOutlineAsMarkdown,
  exportOutlineAsOpml,
} from "../data/outline-actions";
import { firstUserId } from "../data/outline-api";
import { membershipPermissions } from "../data/permissions";
import { childrenOf } from "../data/tree";
import { getTreeIndex } from "../data/tree-store";
import { isDemoBoot } from "../demo/backend";
import { useSession } from "../lib/auth-client";
import { cn } from "../lib/utils";
import { FocusSettings } from "../plugins/focus/settings";
import { ImageStorage } from "../plugins/images/settings";
import {
  COLOR_THEMES,
  colorThemeLabel,
  isCustomTheme,
  customThemeToReopen,
  setColorTheme,
  useColorTheme,
  endColorThemePreview,
  useColorThemePreview,
  type ColorThemeId,
} from "./color-theme";
import { CustomThemePicker } from "./custom-theme-picker";
import { openMembership } from "./membership-opener";
import { openOpmlImport } from "./opml-import-opener";
import { SettingsOptionRow, SettingsSwitchTarget } from "./settings-option-row";
import { useTextSize, type TextSize } from "./text-size-provider";
import { useTheme } from "./theme-provider";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "./ui/accordion";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  ResponsiveMenu,
  ResponsiveMenuContent,
  ResponsiveMenuRadioGroup,
  ResponsiveMenuRadioItem,
  ResponsiveMenuSeparator,
  ResponsiveMenuTrigger,
} from "./ui/responsive-menu";
import { Switch } from "./ui/switch";

declare module "@/host/native" {
  interface NativeViews {
    appearanceSettings: {
      membership: ReturnType<typeof useMembership>;
      preferences: ReturnType<typeof useEditorFeatures>;
      saving: Partial<Record<AppearanceToggle, boolean>>;
      toggle: (name: AppearanceToggle, label: string, enabled: boolean) => void;
      colorTheme: ColorThemeId;
      customTheme: ColorThemeId;
      preview: ColorThemeId | null;
      locked: (id: ColorThemeId) => boolean;
      theme: ReturnType<typeof useTheme>["theme"];
      setTheme: ReturnType<typeof useTheme>["setTheme"];
      textSize: TextSize;
      setTextSize: (size: TextSize) => void;
      /** The theme preview and custom color controls, kept in the WebView. */
      themePreview: ReactNode;
    };
    editorSettings: {
      tips: boolean;
      disabled: boolean;
      save: (enabled?: boolean) => void;
    };
    pluginsSettings: {
      preferences: ReturnType<typeof useEditorFeatures>;
      saving: EditorFeature | null;
      open: string[];
      setOpen: (value: string[]) => void;
      toggle: (feature: EditorFeature, name: string, enabled: boolean) => void;
      retry: () => void;
    };
    dataSettings: {
      demo: boolean;
      account: string | undefined;
      showStorage: boolean;
      importOpml: () => void;
      exportOpml: () => void;
      copyMarkdown: () => void;
    };
    dailyNotesOptions: {
      preferences: ReturnType<typeof useEditorFeatures>;
      disabled: boolean;
      save: (run: () => Promise<void>, label: string) => void;
      changeWeek: (
        weekStart: ReturnType<typeof useEditorFeatures>["weekStart"],
      ) => void;
    };
    embedsOptions: {
      preferences: ReturnType<typeof useEditorFeatures>;
      revokeFailed: boolean;
      saveConsent: (enabled: boolean) => void;
    };
  }
}

async function copyWholeOutlineMarkdown() {
  if (childrenOf(getTreeIndex(), null).length === 0) {
    toast("Nothing to copy yet. Add a bullet first.");
    return;
  }
  await copyOutlineAsMarkdown(null);
}

function exportWholeOutlineOpml() {
  const index = getTreeIndex();
  if (childrenOf(index, null).length === 0) {
    toast("Nothing to export yet. Add a bullet first.");
    return;
  }
  exportOutlineAsOpml(null);
}

// --- Small presentational primitives -----------------------------------------

/** A titled section: a quiet uppercase-ish label, optional caption, then body. */
export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 tabIndex={-1} className="text-xl font-semibold tracking-tight">
          {title}
        </h2>
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

/** A bordered container that stacks {@link SettingRow}s with divider lines. */
export function RowGroup({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-2xl shadow-xs ring-1 ring-foreground/10">
      {children}
    </div>
  );
}

/** A switch row whose options open in place under a chevron, as plugins and
 *  experiments do. `expandable` says when there are options to show. Use
 *  inside an Accordion. */
export function CollapsibleSettingRow({
  id,
  icon,
  title,
  description,
  switchLabel,
  optionsLabel,
  checked,
  expandable,
  disabled,
  onCheckedChange,
  children,
}: {
  id: string;
  icon?: ReactNode;
  title: ReactNode;
  description: ReactNode;
  switchLabel: string;
  optionsLabel: string;
  checked: boolean;
  expandable: boolean;
  disabled: boolean;
  onCheckedChange: (on: boolean) => void;
  children?: ReactNode;
}) {
  const summary = (
    <span className="flex min-w-0 items-start gap-3 text-start">
      {icon && (
        <span className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4">
          {icon}
        </span>
      )}
      <span id={`${id}-description`} className="flex min-w-0 flex-col">
        <span className="text-sm font-medium text-foreground">{title}</span>
        <span className="mt-0.5 text-sm font-normal text-muted-foreground">
          {description}
        </span>
      </span>
    </span>
  );
  return (
    <AccordionItem value={id} id={id} className="scroll-mt-20">
      <div className="flex items-center gap-1 bg-card pe-4 [&>h3]:min-w-0 [&>h3]:flex-1">
        {expandable ? (
          <AccordionTrigger aria-label={optionsLabel} appearance="section">
            {summary}
          </AccordionTrigger>
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3 py-3 ps-4">
            {summary}
            {/* Keeps the switch aligned with the open state's chevron. */}
            <span aria-hidden="true" className="size-4 shrink-0" />
          </div>
        )}
        <SettingsSwitchTarget>
          <Switch
            aria-label={switchLabel}
            aria-describedby={`${id}-description`}
            checked={checked}
            disabled={disabled}
            onCheckedChange={onCheckedChange}
          />
        </SettingsSwitchTarget>
      </div>
      {expandable && (
        <AccordionContent appearance="flush">
          <div className="divide-y divide-border border-t bg-muted/30">
            {children}
          </div>
        </AccordionContent>
      )}
    </AccordionItem>
  );
}

/** One label/description on the left, an action control on the right. */
export function SettingRow({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 bg-card px-4 py-3 has-[[data-slot=switch]]:flex-nowrap sm:flex-nowrap">
      <div className="flex min-w-0 items-start gap-3">
        {icon && (
          <span className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4">
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">{title}</div>
          {description && (
            <div className="mt-0.5 text-sm text-muted-foreground">
              {description}
            </div>
          )}
        </div>
      </div>
      <div className="ms-auto shrink-0">{action}</div>
    </div>
  );
}

/** A radio-style segmented control (theme, text size, plugin options). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  disabled = false,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; title?: string }[];
  label: string;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex items-center gap-0.5 rounded-full bg-muted p-1"
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <ActionButton
            key={o.value}

            role="radio"
            aria-checked={active}
            disabled={disabled}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-3 text-(length:--text-compact) font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-md:min-h-11 max-md:min-w-11",
              active
                ? "bg-background text-foreground shadow-sm ring-1 ring-foreground/10"
                : "text-muted-foreground hover:text-foreground",
              disabled && "cursor-not-allowed opacity-60",
            )}
          >
            {o.label}
          </ActionButton>
        );
      })}
    </div>
  );
}

export function DataSection() {
  const { data: session } = useSession();
  const showStorage = useLocation({
    select: (location) => location.hash === "attachment-storage",
  });
  // On a direct settings load AuthGate pins this session in its layout effect.
  const account = firstUserId ?? session?.user.id;
  if (hasNativeHost())
    return (
      <NativeView
        name="dataSettings"
        model={{
          demo: isDemoBoot(),
          account,
          showStorage,
          importOpml: () => openOpmlImport(),
          exportOpml: exportWholeOutlineOpml,
          copyMarkdown: () => void copyWholeOutlineMarkdown(),
        }}
      />
    );
  return (
    <Section
      title="Data"
      description="Bring notes into Dotflowy or take a copy of your outline with you."
    >
      <RowGroup>
        <SettingRow
          icon={<FileUploadIcon />}
          title="Import OPML"
          description="Import an OPML file from Workflowy or another app. We’ll add it under a new bullet at the bottom of your outline and leave your existing notes alone."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => openOpmlImport()}
            >
              Choose OPML file…
            </Button>
          }
        />
        {!isDemoBoot() && (
          <>
            <SettingRow
              icon={<DownloadIcon />}
              title="Export with attachments"
              description="Download your synced outline as Markdown in a ZIP file with original files and images as saved in Dotflowy. Images may be smaller than the originals."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  nativeButton={false}
                  render={
                    <a
                      href={
                        account
                          ? `/api/images/export.zip?expectedAccount=${encodeURIComponent(account)}`
                          : undefined
                      }
                      download
                    />
                  }
                >
                  Download ZIP
                </Button>
              }
            />
            <SettingRow
              icon={<AttachmentIcon />}
              title="Attachment storage"
              description="Check your usage, restore removed files and images or delete them permanently."
              action={<ImageStorage showStorage={showStorage} />}
            />
          </>
        )}
        <SettingRow
          icon={<DownloadIcon />}
          title="Export OPML"
          description="Download your entire outline as an OPML file."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={exportWholeOutlineOpml}
            >
              Export OPML
            </Button>
          }
        />
        <SettingRow
          icon={<CopyIcon />}
          title="Copy as Markdown"
          description="Copy your entire outline as a Markdown list to paste into another app."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void copyWholeOutlineMarkdown()}
            >
              Copy as Markdown
            </Button>
          }
        />
      </RowGroup>
    </Section>
  );
}

/** Daily notes options. Week start stays available while Daily notes
 *  is off; the presentation options are disabled until it is on.
 *  Account-wide and optimistic; a failed save rolls back and says so. */
export function useDailyOptions() {
  const preferences = useEditorFeatures();
  const [saving, setSaving] = useState(false);
  const disabled = !preferences.ready || !preferences.daily || saving;
  const save = (run: () => Promise<void>, label: string) => {
    setSaving(true);
    void run()
      .catch(() =>
        toast.error(`Couldn’t save ${label}. Your previous setting is back.`),
      )
      .finally(() => setSaving(false));
  };
  return { preferences, disabled, save };
}

export function DailyNotesOptions() {
  const { preferences, disabled, save } = useDailyOptions();
  const changeWeek = (
    weekStart: ReturnType<typeof useEditorFeatures>["weekStart"],
  ) => {
    void setWeekStart(weekStart)
      .then(() =>
        toast.success(
          `Weeks now start on ${weekStart === "sunday" ? "Sunday" : "Monday"}.`,
        ),
      )
      .catch(() =>
        toast.error(
          "Couldn’t confirm the first day of the week. Check your calendar and try again.",
        ),
      );
  };
  if (hasNativeHost())
    return (
      <NativeView
        name="dailyNotesOptions"
        model={{ preferences, disabled, save, changeWeek }}
      />
    );
  return (
    <>
      <SettingsOptionRow
        title="Week starts on"
        description="Changing this regroups the days in your Daily calendar into new weeks."
      >
        <span aria-live="polite" className="contents">
          {preferences.weekStartSaving ? (
            <LoaderIcon
              className="size-4 animate-spin text-muted-foreground"
              aria-label="Updating your Daily calendar…"
            />
          ) : null}
        </span>
        <Segmented
          label="Week starts on"
          value={preferences.weekStart}
          disabled={!preferences.ready || preferences.weekStartSaving}
          onChange={changeWeek}
          options={[
            { value: "sunday", label: "Sunday" },
            { value: "monday", label: "Monday" },
          ]}
        />
      </SettingsOptionRow>
      <SettingsOptionRow
        title="Start on Today"
        description="Open today’s note when you launch Dotflowy. If it doesn’t exist, create it."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Start on Today"
            checked={preferences.startOnToday}
            disabled={disabled}
            onCheckedChange={(on) =>
              save(() => setDailyToggle("startOnToday", on), "Start on Today")
            }
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
      <SettingsOptionRow
        title="Show week strip"
        description="Show the days of the week above each daily note."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Show week strip"
            checked={preferences.weekStrip}
            disabled={disabled}
            onCheckedChange={(on) =>
              save(() => setDailyToggle("weekStrip", on), "the week strip")
            }
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
    </>
  );
}

/** Embeds' one option: account-wide consent to contact providers.
 *  It stays switchable while Embeds is off so a
 *  revocation is always reachable. */
export function ExternalEmbedsOption() {
  const preferences = useEditorFeatures();
  const [revokeFailed, setRevokeFailed] = useState(false);
  const saveConsent = (enabled: boolean) => {
    setRevokeFailed(false);
    void setExternalEmbeds(enabled).catch(() => {
      setRevokeFailed(!enabled);
      toast.error(
        enabled
          ? "Couldn’t turn on external embeds. They’re still off in this tab."
          : "Couldn’t turn off external embeds for your account. Try again.",
      );
    });
  };
  if (hasNativeHost())
    return (
      <NativeView
        name="embedsOptions"
        model={{ preferences, revokeFailed, saveConsent }}
      />
    );
  return (
    <>
      <SettingsOptionRow
        title="Load external embeds automatically"
        description="When Embeds is on, load content from other sites on all your signed-in devices. Those sites may use cookies or track your activity."
      >
        <SettingsSwitchTarget>
          <Switch
            aria-label="Load external embeds automatically"
            checked={preferences.externalEmbeds}
            disabled={!preferences.ready || preferences.externalEmbedsSaving}
            onCheckedChange={saveConsent}
          />
        </SettingsSwitchTarget>
      </SettingsOptionRow>
      {revokeFailed && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 py-2 ps-8 pe-4 text-sm text-muted-foreground"
        >
          Embeds are off in this tab. Other devices may still load them.
          <Button
            variant="ghost"
            size="sm"
            disabled={preferences.externalEmbedsSaving}
            onClick={() => saveConsent(false)}
          >
            Try again
          </Button>
        </div>
      )}
    </>
  );
}

export const PLUGINS: {
  id: EditorFeature;
  /** The `/settings#…` anchor that opens this plugin's options. */
  anchor: string;
  name: string;
  description: string;
  off: string;
  Options?: () => ReactNode;
}[] = [
  {
    id: "bible",
    anchor: "bible",
    name: "Bible references",
    description:
      "Turn references like John 3:16 into links to the passage on route.bible.",
    off: "References stay as plain text.",
  },
  {
    id: "daily",
    anchor: "daily",
    name: "Daily notes",
    description:
      "Open Today to write about your day, or pick another date on the calendar.",
    off: "Your daily notes stay in your outline.",
    Options: DailyNotesOptions,
  },
  {
    id: "embeds",
    anchor: "embeds",
    name: "Embeds",
    description:
      "View supported videos, posts, and other content right in your outline.",
    off: "Your embeds still work as links.",
    Options: ExternalEmbedsOption,
  },
  {
    id: "focusSessions",
    anchor: "focus",
    name: "Focus sessions",
    description:
      "Set a timer for one bullet at a time, with Pomodoro breaks between rounds.",
    off: "The timer and its commands are hidden.",
    Options: FocusSettings,
  },
];

/** The plugin opened by `/settings#<anchor>`, if any. */
function anchoredPlugin(anchor: string): string[] {
  return PLUGINS.some((p) => p.Options && p.anchor === anchor) ? [anchor] : [];
}

/** Every optional plugin as one row: name, description, and an account-wide
 *  switch. A plugin with options opens them in place; only one opens at a
 *  time, and all start closed unless the URL names one. */
export function PluginsSection() {
  const preferences = useEditorFeatures();
  const [saving, setSaving] = useState<EditorFeature | null>(null);
  // Follow the router's hash, so a link to `#embeds` opens Embeds even when
  // Settings is already showing.
  const hash = useLocation({ select: (location) => location.hash });
  const [open, setOpen] = useState<string[]>(() => anchoredPlugin(hash));
  const [openedHash, setOpenedHash] = useState(hash);
  if (hash !== openedHash) {
    setOpenedHash(hash);
    setOpen(anchoredPlugin(hash));
  }

  const toggle = (feature: EditorFeature, name: string, enabled: boolean) => {
    setSaving(feature);
    void Effect.runPromise(
      Effect.tryPromise(() => setEditorFeature(feature, enabled)).pipe(
        Effect.catch(() =>
          Effect.sync(() =>
            toast.error(
              `Couldn’t save ${name}. Your previous setting is back.`,
            ),
          ),
        ),
        Effect.ensuring(Effect.sync(() => setSaving(null))),
      ),
    );
  };

  const retry = () => {
    void Effect.runPromise(
      Effect.tryPromise(() => retryEditorFeatures()).pipe(
        Effect.catch(() =>
          Effect.sync(() => toast.error("Couldn’t load your plugin settings.")),
        ),
      ),
    );
  };

  if (hasNativeHost())
    return (
      <NativeView
        name="pluginsSettings"
        model={{ preferences, saving, open, setOpen, toggle, retry }}
      />
    );

  return (
    <Section
      title="Plugins"
      description="Choose which tools appear on all your devices. Turning one off keeps your notes."
    >
      <Accordion
        value={open}
        onValueChange={(value) => setOpen(value.map(String))}
        appearance="raised"
      >
        {PLUGINS.map(({ id, anchor, name, description, off, Options }) => {
          const enabled = preferences[id];
          return (
            <CollapsibleSettingRow
              key={id}
              id={anchor}
              title={name}
              description={
                <>
                  {description}
                  {!enabled && (
                    <span className="mt-1 block text-xs">Off. {off}</span>
                  )}
                </>
              }
              switchLabel={name}
              optionsLabel={`${name} options`}
              checked={enabled}
              expandable={!!Options}
              disabled={!preferences.ready || saving !== null}
              onCheckedChange={(next) => toggle(id, name, next)}
            >
              {Options && <Options />}
            </CollapsibleSettingRow>
          );
        })}
      </Accordion>
      {!preferences.ready && (
        <p role="status" className="text-sm text-muted-foreground">
          {preferences.error ? (
            <>
              Couldn’t load your plugin settings.{" "}
              <Button variant="ghost" size="sm" onClick={retry}>
                Retry
              </Button>
            </>
          ) : (
            "Loading your plugin settings…"
          )}
        </p>
      )}
    </Section>
  );
}

/** A theme's swatch: a preset's page and primary, or a custom theme's first
 *  and second colors. */
function ThemeSwatch({ id }: { id: ColorThemeId }) {
  const seed = parseCustomTheme(id);
  let background: string;
  if (seed) {
    const dark = document.documentElement.classList.contains("dark");
    const first = seedColor(seed.h, seed.c, dark);
    const second = seed.second
      ? seedColor(seed.second.h, seed.second.c, dark)
      : first;
    background = `linear-gradient(135deg, ${second} 50%, ${first} 50%)`;
  } else {
    const swatch = COLOR_THEMES.find((t) => t.id === id)?.swatch;
    background = swatch
      ? `linear-gradient(135deg, ${swatch[0]} 50%, ${swatch[1]} 50%)`
      : "transparent";
  }
  return (
    <span
      aria-hidden="true"
      className="size-3 shrink-0 rounded-full ring-1 ring-foreground/15"
      style={{ background }}
    />
  );
}

export function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  const colorTheme = useColorTheme();
  const preview = useColorThemePreview();
  const membership = useMembership();
  const customTheme = isCustomTheme(colorTheme)
    ? colorTheme
    : customThemeToReopen();
  const can = membershipPermissions(membership);
  const locked = (id: ColorThemeId) =>
    !!can && !can("theme.save", { theme: id });
  const { textSize, setTextSize } = useTextSize();
  const preferences = useEditorFeatures();
  const [saving, setSaving] = useState<
    Partial<Record<AppearanceToggle, boolean>>
  >({});
  const toggle = (name: AppearanceToggle, label: string, enabled: boolean) => {
    setSaving((s) => ({ ...s, [name]: true }));
    void Effect.runPromise(
      Effect.tryPromise(() => setAppearanceToggle(name, enabled)).pipe(
        Effect.catch(() =>
          Effect.sync(() =>
            toast.error(
              `Couldn’t save ${label}. Your previous setting is back.`,
            ),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => setSaving((s) => ({ ...s, [name]: false }))),
        ),
      ),
    );
  };
  const native = hasNativeHost();
  const previewLabel = preview ? colorThemeLabel(preview) : null;
  const themePreview = (
    <>
      {isCustomTheme(colorTheme) && (
        <CustomThemePicker
          value={colorTheme}
          disabled={membership.state !== "ready"}
        />
      )}
      {preview ? (
        <div
          className="flex flex-col gap-3 rounded-3xl bg-muted p-3"
          role="status"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="ps-1 text-sm font-medium">
              Previewing {previewLabel}
            </p>
            <Button
              size="sm"
              variant="outline"
              className="max-md:min-h-11"
              data-native-action={native ? "" : undefined}
              onClick={endColorThemePreview}
            >
              End preview
            </Button>
          </div>
          <div className="theme-preview min-h-56 rounded-2xl bg-background p-5 text-(length:--text-reading-default) leading-relaxed text-foreground">
            <p className="mb-3 text-xl font-semibold tracking-tight">
              Weekend at the lake
            </p>
            <ul className="list-disc ps-5 marker:text-muted-foreground">
              <li>
                Plan the hike
                <ul className="my-1 list-disc border-s ps-6">
                  <li>Pick a trail</li>
                  <li>Pack binoculars</li>
                </ul>
              </li>
              <li>Watch the sunset</li>
            </ul>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-1">
            <p className="text-sm text-muted-foreground">
              Your saved theme won’t change.
            </p>
            <Button
              size="sm"
              className="max-md:min-h-11"
              hidden={native}
              disabled={native}
              onClick={() => openMembership("themes")}
            >
              See plans
            </Button>
          </div>
        </div>
      ) : membership.plan === "free" ? (
        <p className="text-sm text-muted-foreground">
          Dotflowy is the free theme. Preview any other theme before you
          subscribe.
        </p>
      ) : null}
      {membership.state === "error" && (
        <p role="alert" className="text-sm text-muted-foreground">
          Couldn’t load your plan.{" "}
          <ActionButton className="underline" onClick={membership.reload}>
            Try again
          </ActionButton>
        </p>
      )}
    </>
  );
  if (native)
    return (
      <NativeView
        name="appearanceSettings"
        model={{
          membership,
          preferences,
          saving,
          toggle,
          colorTheme,
          customTheme,
          preview,
          locked,
          theme,
          setTheme,
          textSize,
          setTextSize,
          themePreview,
        }}
      />
    );
  return (
    <div id="appearance">
      <Section title="Appearance">
        <RowGroup>
          {/* The color theme: one row like Mode, with the choices
            in a menu (a sheet on narrow screens). */}
          <div className="flex flex-col gap-3 bg-card px-4 py-3">
            <div className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                Theme
                <Badge variant="secondary">
                  {membership.state === "ready" && membership.plan !== "free"
                    ? "All themes included"
                    : "More themes with Pro"}
                </Badge>
              </div>
              <ResponsiveMenu title="Theme">
                <ResponsiveMenuTrigger
                  aria-label={`Theme, ${colorThemeLabel(colorTheme)}`}
                  disabled={membership.state !== "ready"}
                  render={<Button variant="secondary" />}
                  className="h-10 max-w-48 gap-2 max-md:min-h-11 max-md:max-w-[55%]"
                >
                  <ThemeSwatch id={colorTheme} />
                  <span className="truncate">
                    {colorThemeLabel(colorTheme)}
                  </span>
                  <ChevronDownIcon className="text-muted-foreground" />
                </ResponsiveMenuTrigger>
                <ResponsiveMenuContent align="end" className="w-56">
                  <ResponsiveMenuRadioGroup
                    value={colorTheme}
                    // SAFETY: every item's value is a preset id or customTheme.
                    onValueChange={(id) => setColorTheme(id as ColorThemeId)}
                  >
                    {COLOR_THEMES.map((t) => (
                      <ResponsiveMenuRadioItem
                        key={t.id}
                        value={t.id}
                        aria-label={
                          locked(t.id)
                            ? `${t.label}, preview with Pro or Founding`
                            : t.label
                        }
                      >
                        <ThemeSwatch id={t.id} />
                        {t.label}
                      </ResponsiveMenuRadioItem>
                    ))}
                    <ResponsiveMenuSeparator />
                    {/* One custom slot that reopens this device's last custom
                      theme. */}
                    <ResponsiveMenuRadioItem
                      value={customTheme}
                      aria-label={`Custom, ${colorThemeLabel(customTheme)}${
                        locked(customTheme)
                          ? ", preview with Pro or Founding"
                          : ""
                      }`}
                    >
                      <ThemeSwatch id={customTheme} />
                      Custom
                      <span className="truncate text-muted-foreground">
                        {colorThemeLabel(customTheme)}
                      </span>
                    </ResponsiveMenuRadioItem>
                  </ResponsiveMenuRadioGroup>
                </ResponsiveMenuContent>
              </ResponsiveMenu>
            </div>
            {themePreview}
          </div>
          <SettingRow
            title="Mode"
            action={
              <Segmented
                label="Mode"
                value={theme}
                onChange={(v) => setTheme(v)}
                options={[
                  {
                    value: "light",
                    label: <SunIcon className="size-4" />,
                    title: "Light",
                  },
                  {
                    value: "dark",
                    label: <MoonIcon className="size-4" />,
                    title: "Dark",
                  },
                  {
                    value: "system",
                    label: <MonitorIcon className="size-4" />,
                    title: "Match system",
                  },
                ]}
              />
            }
          />
          <SettingRow
            title="Show AI app icons"
            description={
              <span id="ai-app-icons-description">
                See which AI app created a bullet. Turn this off to show a
                sparkle instead.
              </span>
            }
            action={
              <SettingsSwitchTarget>
                <Switch
                  aria-label="Show AI app icons"
                  aria-describedby="ai-app-icons-description"
                  checked={preferences.aiAppIcons}
                  disabled={!preferences.ready || saving.aiAppIcons}
                  onCheckedChange={(on) =>
                    toggle("aiAppIcons", "AI app icons", on)
                  }
                />
              </SettingsSwitchTarget>
            }
          />
          <SettingRow
            title="Show indent guides"
            description={
              <span id="indent-guides-description">
                Follow the faint lines to see which bullets belong together.
              </span>
            }
            action={
              <SettingsSwitchTarget>
                <Switch
                  aria-label="Show indent guides"
                  aria-describedby="indent-guides-description"
                  checked={preferences.indentGuides}
                  disabled={!preferences.ready || saving.indentGuides}
                  onCheckedChange={(on) =>
                    toggle("indentGuides", "indent guides", on)
                  }
                />
              </SettingsSwitchTarget>
            }
          />
          <SettingRow
            title="Text size"
            action={
              <Segmented
                label="Text size"
                value={textSize}
                onChange={(v: TextSize) => setTextSize(v)}
                options={[
                  { value: "small", label: "Small" },
                  { value: "default", label: "Default" },
                  { value: "large", label: "Large" },
                ]}
              />
            }
          />
        </RowGroup>
      </Section>
    </div>
  );
}

export function EditorSettings() {
  const { tips, ready, error } = useEditorFeatures();
  const [saving, setSaving] = useState(false);
  function save(enabled?: boolean) {
    setSaving(true);
    void Effect.runPromise(
      Effect.tryPromise(() =>
        enabled === undefined ? resetTips() : setEditorFeature("tips", enabled),
      ).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (enabled === undefined) toast.success("Tips reset.");
          }),
        ),
        Effect.catch(() =>
          Effect.sync(() =>
            toast.error("Couldn’t save contextual tips. Try again."),
          ),
        ),
        Effect.ensuring(Effect.sync(() => setSaving(false))),
      ),
    );
  }
  if (hasNativeHost())
    return (
      <NativeView
        name="editorSettings"
        model={{ tips, disabled: !ready || error || saving, save }}
      />
    );
  return (
    <div id="editor">
      <Section title="Editor">
        <RowGroup>
          <SettingRow
            title="Show contextual tips"
            description="See occasional hints as you write. Tips disappear as you learn."
            action={
              <SettingsSwitchTarget>
                <Switch
                  aria-label="Show contextual tips"
                  checked={tips}
                  disabled={!ready || error || saving}
                  onCheckedChange={save}
                />
              </SettingsSwitchTarget>
            }
          />
          <SettingRow
            title="Reset tips"
            description="Forget which tips you’ve seen without changing your preference."
            action={
              <Button
                variant="outline"
                disabled={!ready || error || saving}
                onClick={() => save()}
              >
                Reset tips
              </Button>
            }
          />
        </RowGroup>
      </Section>
    </div>
  );
}
