import {
  Button as Action,
  Divider,
  Host,
  HStack,
  Image,
  Menu,
  ScrollView,
  SecureField,
  type SecureFieldRef,
  Text as Label,
  TextField,
  Toggle,
  useNativeState,
  VStack,
} from "@expo/ui/swift-ui";
import * as SwiftUI from "@expo/ui/swift-ui/modifiers";
import {
  accessibilityLabel,
  autocorrectionDisabled,
  background,
  buttonStyle,
  controlSize,
  cornerRadius,
  disabled,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  glassEffect,
  keyboardType,
  labelStyle,
  monospacedDigit,
  multilineTextAlignment,
  onSubmit,
  padding,
  scrollDismissesKeyboard,
  submitLabel,
  textContentType,
  textFieldStyle,
  textInputAutocapitalization,
} from "@expo/ui/swift-ui/modifiers";
import {
  registerRootComponent,
  requireNativeModule,
  requireNativeView,
} from "expo";
import { setStringAsync } from "expo-clipboard";
import { getDocumentAsync } from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import { launchImageLibraryAsync } from "expo-image-picker";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type Ref,
} from "react";
import {
  AccessibilityInfo,
  Alert,
  Appearance,
  Keyboard,
  Linking,
  type LayoutRectangle,
  PlatformColor,
  ScrollView as ScrollTrack,
  Share,
  Text,
  useWindowDimensions,
  View,
  type ViewProps,
} from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import type { Chrome, HostEvent, MenuSpec, Numbered, Sheet } from "./bridge";

import Editor, { type EditorHandle } from "./EditorDOM";
import { isEditorPage, isEmbedFrame } from "./embed-frames";
import { takeSharedFiles, useIncomingLinks, type IncomingShare } from "./share";
import {
  auth,
  connect,
  nodes,
  origin,
  services,
  type AuthRequest,
  type User,
} from "./transport";

type LabEvents = {
  action: { token: string; index: number; value?: string };
  notice: { id: string; run: boolean };
  menu: { token: string; choice: number };
};
const lab = requireNativeModule<{
  panel: (
    title: string,
    rows: Sheet["rows"],
    canClose: boolean,
    token: string,
    tools: Sheet["tools"],
    back: boolean,
    waitingForEditor: boolean,
  ) => Promise<boolean>;
  searchReady: () => Promise<void>;
  pdf: (token: string, data: string) => Promise<boolean>;
  menu: (
    token: string,
    x: number,
    y: number,
    width: number,
    height: number,
    title: string,
    palette: boolean,
    items: MenuSpec["items"],
  ) => Promise<boolean>;
  notice: (notice: Chrome["notice"], inset: number) => Promise<void>;
  addListener<T extends keyof LabEvents>(
    name: T,
    handler: (event: LabEvents[T]) => void,
  ): { remove(): void };
}>("Lab");
const capsule = glassEffect({ glass: { variant: "regular" } });
/** One bar button, or a menu when it has children. iOS picks its place. */
type BarItem = {
  id: string;
  label: string;
  text?: string;
  symbol?: string;
  disabled?: boolean;
  destructive?: boolean;
  prominent?: boolean;
  active?: boolean;
  inline?: boolean;
  children?: BarItem[];
};
const Bars = requireNativeView<
  ViewProps & {
    state: {
      hidden: boolean;
      titleButton?: BarItem;
      leading: BarItem[];
      trailing: BarItem[];
      bottom: BarItem[];
    };
    onRegion: (event: {
      nativeEvent: LayoutRectangle & { top: number };
    }) => void;
    onAction: (event: { nativeEvent: { id: string; swipe?: boolean } }) => void;
    backEnabled: boolean;
    week: number[];
    onBack: () => void;
  }
>("Lab");

const hitArea = SwiftUI["contentShape"](SwiftUI["shapes"].rectangle(), [
  "interaction",
  "accessibility",
]);
const symbols = new Map<string, ComponentProps<typeof Image>["systemName"]>(
  Object.entries({
    "sel-send-to-today": "calendar",
    "sel-copy-link": "link",
    "sel-complete": "checkmark.circle",
    outdent: "decrease.indent",
    indent: "increase.indent",
    undo: "arrow.uturn.backward",
    redo: "arrow.uturn.forward",
    toggleComplete: "checkmark.square",
    insertSlash: "plus.circle",
    attach: "paperclip",
    select: "checklist",
    bold: "bold",
    italic: "italic",
    strike: "strikethrough",
    underline: "underline",
    highlight: "highlighter",
    spoiler: "eye.slash",
    link: "link",
  } as const),
);
const weekSymbols = new Map([
  ["previous", "chevron.left"],
  ["month", "calendar"],
  ["snapback", "arrow.uturn.backward"],
  ["next", "chevron.right"],
]);
function weekLabel(item: Chrome["week"][number]) {
  return (
    item.label +
    (item.selected ? ", selected" : "") +
    (item.marked ? ", has notes" : "")
  );
}
/** Seven days a page, like Apple's Calendar: the week follows the finger, and a
 *  week chosen elsewhere slides in from its own side. */
function Weeks({
  days,
  width,
  dayWidth,
  turn,
  pick,
}: {
  days: Chrome["week"];
  width: number;
  dayWidth: number;
  turn: (weeks: number) => void;
  pick: (id: string) => void;
}) {
  // Every week keeps one place on a long track, so nothing has to jump back to
  // the middle when the editor answers a swipe.
  const week = Math.max(
    1,
    Math.floor(Date.parse(days[7]?.id ?? "") / 864e5 / 7),
  );
  const scroll = useRef<ComponentRef<typeof ScrollTrack>>(null);
  // Only where the strip starts. A new value would cut a slide short.
  const [start] = useState({ x: week * width, y: 0 });
  const page = useRef(week);
  const last = useRef(week);
  // Weeks swiped that the editor has not answered yet.
  const waiting = useRef(0);
  const [still, setStill] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setStill);
  }, []);
  useEffect(() => {
    const moved = week - last.current;
    last.current = week;
    waiting.current =
      Math.sign(moved) === Math.sign(waiting.current)
        ? waiting.current - moved
        : 0;
    if (waiting.current || page.current === week) return;
    scroll.current?.scrollTo({
      x: week * width,
      animated: !still && Math.abs(page.current - week) === 1,
    });
    page.current = week;
  }, [week, width, still]);
  const settle = (x: number) => {
    const weeks = Math.round(x / width) - page.current;
    if (!weeks) return;
    page.current += weeks;
    waiting.current += weeks;
    turn(weeks);
  };
  return (
    <ScrollTrack
      ref={scroll}
      horizontal
      pagingEnabled
      showsHorizontalScrollIndicator={false}
      scrollsToTop={false}
      contentOffset={start}
      contentContainerStyle={{ width: width * 7000 }}
      style={{ flexGrow: 0, width, height: 54 }}
      // Ask for the next week while this one is still sliding in.
      // iOS reports where the throw would end without pages, so read only its
      // direction. Where the strip comes to rest has the last word.
      onScrollEndDrag={({ nativeEvent: { targetContentOffset: target } }) => {
        const here = page.current * width;
        const thrown = Math.max(
          -width,
          Math.min(width, (target?.x ?? 0) - here),
        );
        if (target) settle(here + thrown);
      }}
      onMomentumScrollEnd={({ nativeEvent }) =>
        settle(nativeEvent.contentOffset.x)
      }
    >
      {[-1, 0, 1].map((side) => (
        <View
          key={week + side}
          accessibilityElementsHidden={side !== 0}
          style={{
            position: "absolute",
            left: (week + side) * width,
            width,
            height: 54,
          }}
        >
          {/* Off screen, the safe area would push these days sideways. */}
          <Host ignoreSafeArea="all" style={{ flex: 1 }} alignment="center">
            <HStack
              spacing={2}
              modifiers={[dynamicTypeSize({ max: "xLarge" })]}
            >
              {days.slice((side + 1) * 7, (side + 2) * 7).map((day) => (
                <Action
                  key={day.id}
                  onPress={() => pick(day.id)}
                  modifiers={[
                    buttonStyle("plain"),
                    accessibilityLabel(
                      day.label +
                        (day.today ? ", today" : "") +
                        (day.selected ? ", selected" : "") +
                        (day.marked ? ", has notes" : ""),
                    ),
                    disabled(day.disabled),
                  ]}
                >
                  <VStack
                    spacing={1}
                    modifiers={[
                      frame({ width: dayWidth, height: 50 }),
                      hitArea,
                      ...(day.selected
                        ? [
                            background("#0064D2"),
                            cornerRadius(25),
                            foregroundStyle("#FFFFFF"),
                          ]
                        : day.today
                          ? [foregroundStyle(PlatformColor("systemBlueColor"))]
                          : []),
                    ]}
                  >
                    <Label modifiers={[font({ textStyle: "caption2" })]}>
                      {day.text.slice(0, 1)}
                    </Label>
                    <Label modifiers={[font({ textStyle: "headline" })]}>
                      {day.text.slice(1)}
                    </Label>
                    <Label
                      modifiers={[font({ size: 8 }), frame({ height: 6 })]}
                    >
                      {day.marked ? "•" : " "}
                    </Label>
                  </VStack>
                </Action>
              ))}
            </HStack>
          </Host>
        </View>
      ))}
    </ScrollTrack>
  );
}
const deviceDemo = process.env.EXPO_PUBLIC_DEVICE_DEMO === "1";
function SignIn({
  change,
}: {
  change: (...request: AuthRequest) => Promise<void>;
}) {
  const username = useNativeState("");
  const secret = useNativeState("");
  const [passwordField, setPasswordField] = useState<SecureFieldRef | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy) return;
    // Submit the fields as displayed, even if text change events are still queued.
    const email = username.get().trim();
    const password = secret.get();
    if (!email || !password) {
      Alert.alert("Enter your email and password");
      return;
    }
    setBusy(true);
    await change("sign-in/email", { email, password });
    setBusy(false);
  };
  return (
    <Host style={{ flex: 1 }} alignment="center">
      <VStack spacing={0} modifiers={[controlSize("large"), disabled(busy)]}>
        <ScrollView modifiers={[scrollDismissesKeyboard("interactively")]}>
          <VStack
            spacing={18}
            modifiers={[padding({ horizontal: 24, top: 32, bottom: 12 })]}
          >
            <VStack spacing={8} modifiers={[multilineTextAlignment("center")]}>
              <Label
                modifiers={[font({ textStyle: "title2", weight: "bold" })]}
              >
                Sign in to Dotflowy
              </Label>
              <Label
                modifiers={[
                  foregroundStyle("secondary"),
                  font({ textStyle: "subheadline" }),
                ]}
              >
                {origin.startsWith("https:")
                  ? "Changes sync with your Dotflowy account."
                  : "Local simulator accounts only"}
              </Label>
            </VStack>
            <TextField
              placeholder="Email"
              text={username}
              modifiers={[
                accessibilityLabel("Email"),
                textFieldStyle("roundedBorder"),
                keyboardType("email-address"),
                textContentType("username"),
                submitLabel("next"),
                onSubmit(() => void passwordField?.focus()),
                textInputAutocapitalization("never"),
                autocorrectionDisabled(true),
              ]}
            />
            <SecureField
              ref={setPasswordField}
              placeholder="Password"
              text={secret}
              modifiers={[
                accessibilityLabel("Password"),
                textFieldStyle("roundedBorder"),
                textContentType("password"),
                submitLabel("go"),
                onSubmit(submit),
              ]}
            />
          </VStack>
        </ScrollView>
        <Action
          label={busy ? "Signing in…" : "Sign in"}
          onPress={submit}
          modifiers={[buttonStyle("glassProminent"), padding({ vertical: 12 })]}
        />
      </VStack>
    </Host>
  );
}
function App() {
  const [user, setUser] = useState<User | null>(
    deviceDemo ? { id: "demo", name: "On this iPhone" } : null,
  );
  const [version, restart] = useState(0);
  const [waiting, setWaiting] = useState(!deviceDemo);
  const { link, share, clearLink, clearShare } = useIncomingLinks();
  function change(...request: AuthRequest) {
    if (request[0] !== "sign-in/email") setWaiting(true);
    return resolveSession(...request);
  }
  async function resolveSession(...request: AuthRequest) {
    try {
      setUser(await auth(...request));
    } catch (error) {
      Alert.alert(
        request[0] === "sign-out" ? "Couldn’t sign out" : "Couldn’t sign in",
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setWaiting(false);
    }
  }
  useEffect(() => {
    if (!deviceDemo && origin) void resolveSession("get-session");
  }, []);
  return (
    <SafeAreaProvider>
      <SafeAreaView
        edges={user && !waiting ? [] : ["top", "left", "right"]}
        style={{
          flex: 1,
          backgroundColor: PlatformColor("systemBackgroundColor"),
        }}
      >
        {!deviceDemo && !origin ? (
          <Text style={{ padding: 24, color: PlatformColor("labelColor") }}>
            Local test accounts require the iOS Simulator.
          </Text>
        ) : waiting ? (
          <Text style={{ padding: 24, color: PlatformColor("labelColor") }}>
            Checking session…
          </Text>
        ) : user ? (
          <Outline
            key={version}
            user={user}
            link={link}
            clearLink={clearLink}
            share={share}
            clearShare={clearShare}
            signOut={() => change("sign-out", {})}
            reset={() => restart((n) => n + 1)}
          />
        ) : (
          <SignIn change={change} />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

type EditorHostHandle = {
  frame: EditorHandle["frame"];
  dispatch: (event: HostEvent) => void;
};

// Owns the numbered event list so a tap re-renders only this component. Every
// prop update resends the list, so a busy editor still receives recent events.
function EditorHost({
  ref,
  ...props
}: Omit<ComponentProps<typeof Editor>, "events" | "ref"> & {
  ref: Ref<EditorHostHandle>;
}) {
  const editor = useRef<EditorHandle>(null);
  const sent = useRef<Numbered[]>([]);
  const [events, setEvents] = useState<Numbered[]>([]);
  const dispatch = useCallback((event: HostEvent) => {
    const seq = (sent.current.at(-1)?.seq ?? 0) + 1;
    sent.current = [...sent.current, { seq, event }].slice(-32);
    // WebKit lets the editor raise the keyboard only from a script it counts
    // as a touch. An injected ref call is one and a prop update is not, so
    // the tap goes both ways and the editor runs whichever arrives first.
    try {
      editor.current?.events(sent.current);
    } catch {
      // The page is loading or was replaced. The prop still carries the list.
    }
    setEvents(sent.current);
  }, []);
  useImperativeHandle(
    ref,
    () => ({
      frame: (...args) => editor.current?.frame(...args),
      dispatch,
    }),
    [dispatch],
  );
  return <Editor {...props} ref={editor} events={events} />;
}

function Outline({
  user,
  link,
  clearLink,
  share,
  clearShare,
  signOut,
  reset,
}: {
  user: User;
  link: string | null;
  clearLink: () => void;
  share: IncomingShare | null;
  clearShare: () => void;
  signOut: () => void;
  reset: () => void;
}) {
  const editor = useRef<EditorHostHandle>(null);
  // Every tap and sheet choice reaches the editor through this one call.
  const dispatch = (event: HostEvent) => editor.current?.dispatch(event);
  const signingOut = useRef(false);
  // The plugin closes its menu as it opens Files. Dismissing the presenting
  // controller then would also dismiss the system picker above it.
  const picking = useRef(false);
  const pendingClose = useRef(false);
  // Presenting a sheet dismisses the keyboard. Keep the backing outline in
  // its editing layout until the sheet hands focus back to the editor.
  const [keyboard, setKeyboard] = useState(0);
  const [hidingKeyboard, setHidingKeyboard] = useState(false);
  const [editingSheet, setEditingSheet] = useState(false);
  const closingSheet = useRef<string | null>(null);
  const sheetKeyboard = useRef(false);
  const sheetOverKeyboard = useRef(false);
  useEffect(() => {
    let release: ReturnType<typeof setTimeout> | undefined;
    const menu = lab.addListener("menu", ({ token, choice }) => {
      dispatch({
        kind: "menu",
        token,
        choice: choice < 0 ? null : choice,
      });
    });
    const listener = lab.addListener("action", ({ token, index, value }) => {
      if (index === -1001 && closingSheet.current === token) {
        sheetKeyboard.current = false;
        // The editor can take focus back while the sheet is still leaving,
        // and that keyboard's events were ignored as the sheet's own.
        const shown = Keyboard.metrics()?.height;
        if (shown) {
          setHidingKeyboard(false);
          setEditingSheet(false);
          setKeyboard(shown);
        }
        // WebKit restores focus after the sheet is gone. A command may also
        // delete its target or navigate away, in which case no keyboard follows.
        clearTimeout(release);
        release = setTimeout(() => {
          if (closingSheet.current === token) setEditingSheet(false);
        }, 450);
      }
      // The module reports taps by position. Name them before they cross.
      dispatch({
        kind: "sheet",
        token,
        ...(index === -1
          ? { act: "close" }
          : index === -1000
            ? { act: "focus" }
            : index === -1001
              ? { act: "dismissed", keyboard: sheetOverKeyboard.current }
              : value != null
                ? { act: "edit", index, text: value }
                : index < 0
                  ? { act: "tool", index: -2 - index }
                  : { act: "row", index }),
      });
    });
    return () => {
      clearTimeout(release);
      listener.remove();
      menu.remove();
      void lab.panel("", [], false, "", [], false, false);
    };
  }, []);
  const socket = useRef<{ id: string; ws: WebSocket } | null>(null);
  useEffect(() => () => socket.current?.ws.close(), []);
  const [chrome, setChrome] = useState<Chrome | null>(null);
  const notice = chrome?.notice ?? null;
  // A capture that landed on this page shows itself. Only the plus confirms it.
  const captured = notice?.id === "lab-capture" && !notice.action;
  const active = chrome?.row;
  const [session, setSession] = useState<string | null>(null);
  useEffect(() => {
    if (!session || !link || !editor.current || chrome?.blocked) return;
    dispatch({ kind: "open", session, target: "node", url: link });
    clearLink();
  }, [session, link, clearLink, chrome?.blocked]);
  useEffect(() => {
    if (!session || !share || !editor.current) return;
    dispatch({
      kind: "open",
      session,
      target: "quickAdd",
      share: { id: share.id, text: share.text, url: share.url },
    });
    clearShare();
  }, [session, share, clearShare]);
  const press = (id: string) => {
    if (!session) return;
    if (id === "settings" || id === "quick")
      return dispatch({
        kind: "open",
        session,
        target: id === "quick" ? "quickAdd" : id,
      });
    dispatch({
      kind: "press",
      session,
      id,
      row:
        (id === "more" || id === "today") && !keyboard
          ? null
          : (active ?? null),
      selection: chrome?.selection ?? null,
    });
  };
  const { top, left, right, bottom } = useSafeAreaInsets();
  const { width: screenWidth, height, fontScale } = useWindowDimensions();
  const [region, setRegion] = useState<LayoutRectangle & { top: number }>();
  const rail = region && region.width > 0 && region.height > 0 ? region : null;
  const atLeft = rail && rail.x < screenWidth / 2;
  // The safe area can already include the system bar. Reserve only the overlap.
  const start = rail && atLeft ? Math.max(left, rail.x + rail.width) : left;
  const end = rail && !atLeft ? Math.max(right, screenWidth - rail.x) : right;
  const width = screenWidth - start - end;
  const month = chrome?.week.find((item) => item.id === "month");
  // The day buttons cap their own text, so all seven fit at every text size.
  // Only a phone on its side is too short for them.
  const weekStrip = !!chrome?.week.length && !!(rail || height >= 450);
  const weekHeight = rail ? 76 : 60;
  // Beside a system bar the month sits next to the days, while each day keeps
  // room for two digits. A closed Duo is too narrow for both: the days take the
  // row, and the month stays a pull down or More away.
  const monthBeside = !!rail && width >= 226 + 7 * 30;
  const dayWidth = Math.min(
    54,
    Math.floor((width - (monthBeside ? 226 : 30)) / 7),
  );
  // Without the month, the next week comes in from the edge of the screen.
  const weekWidth = monthBeside ? dayWidth * 7 + 12 : width;
  const weekSwiped = useRef(0);
  // The bar names the page and opens its breadcrumbs. It names the month instead
  // on another week, or without room for the days.
  const paged = chrome?.week.some((item) => item.id === "snapback");
  const monthTitle = month && !rail && (!weekStrip || paged);
  // The editor fades its text 58 points down, where the top bar ends. On an
  // upright Duo that bar sits beside the clock, above the safe area.
  const headerHeight = chrome?.settings || rail ? 0 : 58;
  const inset = headerHeight && region ? Math.max(0, region.top - 58) : top;
  const dismiss = keyboard > 0 && !!active;
  const reading =
    !keyboard &&
    !hidingKeyboard &&
    !editingSheet &&
    !chrome?.selection &&
    !chrome?.settings;
  const showWeek =
    weekStrip && reading && !chrome?.bands.some((b) => b.kind === "focus");
  const editing = keyboard > 0 && !chrome?.selection;
  const showActions =
    editing && (!!chrome?.buttons.length || dismiss) && !chrome?.blocked;
  const stripHeight = 52;
  const completion = chrome?.buttons.find((b) => b.id === "toggleComplete");
  const visible =
    chrome?.buttons.filter(({ id }) => !chrome.selection || symbols.has(id)) ??
    [];
  const history = visible.filter(({ id }) => id === "undo" || id === "redo");
  const tools = visible.filter((item) => !history.includes(item));
  // Show whole actions at rest, including on a narrow outer display.
  const stripWidth = Math.min(
    width - 24,
    16 + history.length * 44 + tools.length * 52 + (dismiss ? 49 : 0),
  );
  const toolSpace = stripWidth - 16 - history.length * 44 - (dismiss ? 49 : 0);
  // Past the last whole button, the rest scroll.
  const fits = Math.min(tools.length, Math.floor(toolSpace / 44));
  const toolWidth = Math.min(52, toolSpace / Math.max(1, fits));
  const overflow =
    chrome?.buttons.filter((b) => b.id !== "done" && !symbols.has(b.id)) ?? [];
  const groups = {
    "Move or mirror": new Array<Chrome["buttons"][number]>(),
    Format: new Array<Chrome["buttons"][number]>(),
    Other: new Array<Chrome["buttons"][number]>(),
  };
  for (const item of overflow) {
    const { id } = item;
    const group = ["sel-copy", "sel-delete", "sel-lock", "sel-unlock"].includes(
      id,
    )
      ? "Other"
      : id === "sel-move" ||
          id.startsWith("sel-move-") ||
          id.endsWith("-today") ||
          id === "sel-mirror"
        ? "Move or mirror"
        : "Format";
    groups[group].push(item);
  }
  useEffect(() => {
    const show = Keyboard.addListener("keyboardWillShow", (event) => {
      if (sheetKeyboard.current) return;
      setHidingKeyboard(false);
      if (closingSheet.current) setEditingSheet(false);
      Keyboard.scheduleLayoutAnimation(event);
      setKeyboard(event.endCoordinates.height);
    });
    // Also covers a keyboard that began rising while a sheet was leaving.
    const shown = Keyboard.addListener("keyboardDidShow", (event) => {
      if (sheetKeyboard.current) return;
      setHidingKeyboard(false);
      setKeyboard(event.endCoordinates.height);
    });
    const resize = Keyboard.addListener("keyboardWillChangeFrame", (event) => {
      if (sheetKeyboard.current) return;
      Keyboard.scheduleLayoutAnimation(event);
      setKeyboard(event.endCoordinates.height);
    });
    const hide = Keyboard.addListener("keyboardWillHide", (event) => {
      if (sheetKeyboard.current) return;
      Keyboard.scheduleLayoutAnimation(event);
      setHidingKeyboard(true);
      setKeyboard(0);
    });
    const hidden = Keyboard.addListener("keyboardDidHide", () => {
      if (sheetKeyboard.current) return;
      setHidingKeyboard(false);
      setKeyboard(0);
    });
    return () => {
      show.remove();
      shown.remove();
      resize.remove();
      hide.remove();
      hidden.remove();
    };
  }, []);
  const shownNotice = JSON.stringify(captured ? null : notice);
  // Clear of the bottom bar, or of the strip above the keyboard.
  const noticeInset = chrome?.blocked
    ? bottom + 12
    : keyboard
      ? keyboard + stripHeight + 16
      : bottom + (rail && !chrome?.selection ? 12 : 60);
  useEffect(() => {
    void lab.notice(JSON.parse(shownNotice), noticeInset);
  }, [shownNotice, noticeInset]);
  useEffect(() => () => void lab.notice(null, 0), []);
  const pressNotice = useEffectEvent(
    ({ id, run }: LabEvents["notice"]) =>
      void press(`notice:${run ? "run" : "dismiss"}:${id}`),
  );
  useEffect(() => {
    const listener = lab.addListener("notice", pressNotice);
    return () => listener.remove();
  }, []);
  const monthButton = month && (
    <Action
      modifiers={[
        buttonStyle("plain"),
        accessibilityLabel(month.label),
        // Hold the days still as the month's name changes length.
        frame({ minWidth: 180, minHeight: 44, alignment: "trailing" }),
        dynamicTypeSize({ max: "accessibility1" }),
      ]}
      onPress={() => press("week:month")}
    >
      <HStack spacing={5} modifiers={[frame({ minHeight: 44 }), hitArea]}>
        <Label>{month.text}</Label>
        <Image systemName="chevron.down" size={12} />
      </HStack>
    </Action>
  );
  const blocked = !!chrome?.blocked;
  const find: BarItem = {
    id: "search",
    label: "Search",
    symbol: "magnifyingglass",
  };
  const more: BarItem = {
    id: "menu",
    label: "More actions",
    symbol: "ellipsis",
    children: [
      ...(chrome?.bullet.length
        ? [
            {
              id: "bullet",
              label: "This bullet",
              inline: true,
              children: chrome.bullet.map(
                ({ id, label, symbol, disabled }) => ({
                  id,
                  label,
                  symbol,
                  disabled,
                  destructive: id.endsWith(":node:delete"),
                }),
              ),
            },
          ]
        : []),
      // The keyboard covers the bottom bar that holds these.
      ...(editing && !rail ? [find] : []),
      ...(chrome?.results
        ? [
            {
              id: "results",
              label: "Back to search",
              symbol: "text.magnifyingglass",
            } as const,
          ]
        : []),
      ...(chrome?.today
        ? [{ id: "today", label: "Today", symbol: "sun.max" } as const]
        : []),
      ...(editing
        ? [
            {
              id: "quick",
              label: "Quick add",
              symbol: "plus",
              disabled: !session || blocked,
            } as const,
          ]
        : []),
      ...(month
        ? [
            {
              id: "weekActions",
              label: "Week actions",
              symbol: "calendar.day.timeline.left" as const,
              // The strip and the title already offer the rest.
              children: [
                ...(chrome?.week ?? [])
                  .slice(0, -21)
                  .filter((item) => item !== month || !monthTitle)
                  .map((item) => ({
                    id: `week:${item.id}`,
                    label: weekLabel(item),
                    symbol: weekSymbols.get(item.id),
                  })),
                ...(showWeek
                  ? []
                  : [
                      {
                        id: "weekDays",
                        label: "",
                        inline: true,
                        children: (chrome?.week ?? [])
                          .slice(-14, -7)
                          .map((day) => ({
                            id: `week:${day.id}`,
                            label: weekLabel(day),
                          })),
                      },
                    ]),
              ],
            },
          ]
        : []),
      ...(editing && active && completion
        ? [
            {
              id: completion.id,
              label: chrome?.completed ? "Reopen" : "Complete",
              symbol: "checkmark.circle",
              disabled: completion.disabled || blocked,
            } as const,
          ]
        : []),
      { id: "more", label: "Outline options", symbol: "slider.horizontal.3" },
      { id: "settings", label: "Settings", symbol: "gearshape" },
    ],
  };
  const spotlight: BarItem[] = chrome?.spotlight
    ? [
        {
          id: "spotlight",
          label: "Exit Spotlight",
          symbol: "lightbulb.fill",
          active: true,
        },
      ]
    : [];
  const back: BarItem[] = chrome?.back
    ? [
        {
          id: "back",
          label: chrome.back,
          symbol: "chevron.left",
          children: chrome.path,
        },
      ]
    : [];
  const add: BarItem = {
    id: "quick",
    label: captured ? "Saved. Quick add" : "Quick add",
    symbol: captured ? "checkmark" : "plus",
    disabled: !session || blocked,
  };
  const space: BarItem = { id: "space", label: "" };
  // Above the fold the heading names the page, so the bar names its parent.
  const place = chrome?.page ?? chrome?.trail;
  const path: BarItem | undefined = place
    ? rail && !chrome?.page && chrome?.back
      ? { id: "back", label: chrome.back, text: place, children: chrome.path }
      : {
          id: "trail",
          label: `Show breadcrumbs, ${place}`,
          text: place,
          children: chrome?.path,
        }
    : undefined;
  const done: BarItem = {
    id: "done",
    label: "Done",
    symbol: "checkmark",
    prominent: true,
  };
  const selected: BarItem = { id: "count", label: chrome?.count ?? "" };
  const choices: BarItem[] = [
    ...["sel-send-to-today", "sel-complete", "sel-copy-link"].flatMap((id) => {
      const item = visible.find((b) => b.id === id);
      if (!item || (id === "sel-send-to-today" && chrome?.onToday)) return [];
      return [
        {
          id,
          label: item.label,
          disabled: item.disabled,
          text:
            id === "sel-copy-link"
              ? "Copy link"
              : item.label === "Mark incomplete"
                ? "Incomplete"
                : item.label,
          symbol: item.label === "Mark incomplete" ? "circle" : symbols.get(id),
        },
      ];
    }),
    {
      id: "selectionMenu",
      label: "More selection actions",
      text: "More",
      symbol: "ellipsis",
      children: Object.entries(groups)
        .filter(([, items]) => items.length)
        .map(([group, items]) => ({
          id: group,
          label: group === "Other" ? "" : group,
          symbol: group === "Format" ? ("textformat" as const) : undefined,
          inline: group !== "Format",
          children: items.map(({ id, label, symbol, disabled }) => ({
            id,
            label,
            symbol,
            disabled,
            destructive: id === "sel-delete",
          })),
        })),
    },
  ];
  const bars = chrome?.selection
    ? {
        hidden: false,
        // Done takes Back's slot on the rail and More's slot on top.
        leading: rail ? [done] : [selected],
        titleButton: rail ? selected : undefined,
        trailing: rail ? [] : [done],
        bottom: [{ id: "selection", label: "", children: choices }],
      }
    : {
        hidden: !!chrome?.settings,
        titleButton: rail && !showWeek && !editing ? path : undefined,
        leading:
          rail && editing
            ? []
            : [
                ...back,
                ...(back.length ? [{ id: "gap", label: "" }] : []),
                ...(monthTitle
                  ? [{ id: "week:month", label: month.label, text: month.text }]
                  : rail || !path
                    ? []
                    : [path]),
              ],
        trailing:
          rail && editing
            ? spotlight
            : [...spotlight, ...(rail ? [find] : []), more],
        bottom:
          editing || editingSheet
            ? []
            : rail
              ? [space, add]
              : [space, { ...find, text: "Search" }, space, add],
      };
  return (
    <Bars
      style={{ flex: 1 }}
      state={bars}
      backEnabled={
        !!chrome?.back &&
        !chrome.blocked &&
        !chrome.selection &&
        !chrome.settings
      }
      week={
        showWeek
          ? [inset + headerHeight, inset + headerHeight + weekHeight]
          : []
      }
      onBack={() => press("back")}
      onRegion={({ nativeEvent }) => setRegion(nativeEvent)}
      onAction={({ nativeEvent: { id, swipe } }) => {
        if (swipe) weekSwiped.current = Date.now();
        press(id);
      }}
    >
      <View
        style={{
          flex: 1,
          paddingTop: inset,
          paddingLeft: start,
          paddingRight: end,
        }}
      >
        <View
          style={{ height: bars.titleButton ? weekHeight : headerHeight }}
        />
        {chrome?.scribble && !chrome.selection && !chrome.settings && (
          <Host
            style={{ height: 78, marginVertical: -16, zIndex: 2 }}
            alignment="center"
          >
            <HStack spacing={8}>
              <Action
                label="Scribble"
                systemImage="xmark"
                modifiers={[
                  buttonStyle("glass"),
                  accessibilityLabel("Exit Scribble"),
                ]}
                onPress={() => press("scribble")}
              />
            </HStack>
          </Host>
        )}
        {weekStrip && (
          <View
            style={{
              // Steady while reading. Resizing the editor on a scroll makes the
              // scroll stutter.
              height: showWeek ? weekHeight : 0,
              justifyContent: "flex-end",
              overflow: "hidden",
              zIndex: 2,
            }}
            accessibilityElementsHidden={!showWeek}
          >
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                bottom: 0,
                left: 0,
                right: 0,
                height: 58,
                backgroundColor: PlatformColor("systemBackgroundColor"),
              }}
            />
            <View
              style={{
                flexDirection: "row",
                justifyContent: "center",
                alignItems: "center",
                gap: 16,
                height: weekHeight,
              }}
            >
              {monthBeside && (
                // The strip sits above the safe area, which would push the
                // month down out of it.
                <Host fitContents ignoreSafeArea="all">
                  {monthButton}
                </Host>
              )}
              <Weeks
                key={weekWidth}
                days={chrome.week.slice(-21)}
                width={weekWidth}
                dayWidth={dayWidth}
                turn={(weeks) => {
                  for (let i = 0; i < Math.abs(weeks); i++)
                    press(weeks > 0 ? "week:next" : "week:previous");
                }}
                pick={(id) => {
                  // SwiftUI still taps the day where the swipe down ends.
                  if (Date.now() - weekSwiped.current > 500)
                    press(`week:${id}`);
                }}
              />
            </View>
          </View>
        )}
        {!chrome?.settings &&
          chrome?.bands.map(({ title, actions, kind }, i) =>
            title || actions.length ? (
              <Host
                key={actions[0]?.id ?? i}
                style={{ height: 80, marginVertical: -16, zIndex: 2 }}
                alignment="center"
              >
                {kind === "focus" ? (
                  <HStack
                    spacing={0}
                    modifiers={[padding({ horizontal: 12 }), capsule]}
                  >
                    <Menu
                      label={
                        <HStack
                          spacing={5}
                          modifiers={[
                            font({ textStyle: "headline" }),
                            foregroundStyle(PlatformColor("labelColor")),
                            frame({ minWidth: 128 }),
                            padding({ horizontal: 10, vertical: 10 }),
                            accessibilityLabel(`Focus actions, ${title}`),
                          ]}
                        >
                          <Label modifiers={[monospacedDigit()]}>{title}</Label>
                          <Image systemName="chevron.down" size={11} />
                        </HStack>
                      }
                    >
                      {actions
                        .filter((item) => !item.id.endsWith(":pause"))
                        .map((item) => (
                          <Action
                            key={item.id}
                            label={item.label}
                            role={
                              item.id.endsWith(":end")
                                ? "destructive"
                                : undefined
                            }
                            onPress={() => press(`band:${item.id}`)}
                            modifiers={[disabled(item.disabled)]}
                          />
                        ))}
                    </Menu>
                    {actions
                      .filter((item) => item.id.endsWith(":pause"))
                      .map((item) => (
                        <Action
                          key={item.id}
                          label={item.label}
                          systemImage={
                            item.pressed ? "play.fill" : "pause.fill"
                          }
                          modifiers={[
                            buttonStyle("plain"),
                            labelStyle("iconOnly"),
                            frame({ width: 44, height: 44 }),
                          ]}
                          onPress={() => press(`band:${item.id}`)}
                        />
                      ))}
                  </HStack>
                ) : (
                  <ScrollView axes="horizontal" showsIndicators={false}>
                    <HStack
                      spacing={12}
                      modifiers={[padding({ horizontal: 16 })]}
                    >
                      {!!title && (
                        <Label modifiers={[font({ textStyle: "headline" })]}>
                          {title}
                        </Label>
                      )}
                      {actions.map((item, index) => (
                        <Action
                          key={item.id}
                          label={item.label}
                          systemImage={
                            kind === "filter" && index
                              ? index === 1
                                ? item.pressed
                                  ? "pin.fill"
                                  : "pin"
                                : "xmark"
                              : undefined
                          }
                          onPress={() => press(`band:${item.id}`)}
                          modifiers={[
                            ...(kind === "filter" && index
                              ? [labelStyle("iconOnly")]
                              : []),
                            buttonStyle("glass"),
                            disabled(item.disabled),
                          ]}
                        />
                      ))}
                    </HStack>
                  </ScrollView>
                )}
              </Host>
            ) : null,
          )}
        <View
          style={{ flex: 1, marginTop: chrome?.settings || rail ? 0 : -58 }}
        >
          <EditorHost
            ref={editor}
            fontScale={fontScale}
            underlap={!chrome?.settings && !rail}
            account={user.id}
            openingLink={!!link}
            copy={async (text) => {
              if (!(await setStringAsync(text))) throw new Error("Copy failed");
            }}
            theme={async (mode) =>
              Appearance.setColorScheme(
                mode === "system" ? "unspecified" : mode,
              )
            }
            searchReady={async () => lab.searchReady()}
            openUrl={async (url) => {
              if (!/^(https?|mailto):/i.test(url)) return;
              await Linking.openURL(url);
            }}
            plugins={async (request) => services.service(user.id, request)}
            cancelUpload={async (id) => services.cancelUpload(user.id, id)}
            present={async (sheet) => {
              closingSheet.current = sheet.title ? null : sheet.token;
              if (sheet.title && !sheetKeyboard.current) {
                sheetKeyboard.current = true;
                sheetOverKeyboard.current = keyboard > 0;
                if (keyboard > 0) setEditingSheet(true);
                setKeyboard(0);
                setHidingKeyboard(false);
              }
              pendingClose.current = picking.current && !sheet.title;
              const presented =
                pendingClose.current ||
                (await lab.panel(
                  sheet.title,
                  sheet.rows,
                  sheet.canClose,
                  sheet.token,
                  sheet.tools,
                  sheet.back,
                  sheet.waitingForEditor,
                ));
              if (!presented) sheetKeyboard.current = false;
              return presented;
            }}
            presentMenu={async (menu) =>
              menu
                ? lab.menu(
                    menu.token,
                    menu.rect.x,
                    menu.rect.y,
                    menu.rect.width,
                    menu.rect.height,
                    menu.title ?? "",
                    !!menu.palette,
                    menu.items,
                  )
                : lab.menu("", 0, 0, 0, 0, "", false, [])
            }
            pdf={async (token, data) => lab.pdf(token, data)}
            archive={async () => {
              const result = await services.service(user.id, {
                method: "GET",
                path: `/api/images/export.zip?expectedAccount=${encodeURIComponent(user.id)}`,
              });
              const file = new File(result.body);
              try {
                // A ZIP can finish after this editor has been replaced.
                if (signingOut.current || !editor.current) return;
                await Share.share({ url: file.uri });
              } finally {
                file.delete();
              }
            }}
            share={async (name, data) => {
              if (signingOut.current || !editor.current) return;
              const filename = name.replaceAll("%", "_").replace(/^\./, "_");
              if (
                !/^[^./\\%:][^/\\%:]{0,149}$/u.test(filename) ||
                data.length > 33_333_336
              )
                throw new Error("Invalid attachment");
              const folder = new Directory(Paths.cache, `export-${Date.now()}`);
              folder.create();
              try {
                const file = new File(folder, filename);
                file.write(data, { encoding: "base64" });
                await Share.share({ url: file.uri });
              } finally {
                folder.delete();
              }
            }}
            sharedFiles={takeSharedFiles}
            pick={async (photos, multiple) => {
              picking.current = true;
              const result = await (
                photos
                  ? launchImageLibraryAsync({
                      allowsMultipleSelection: multiple,
                      quality: 1,
                    })
                  : getDocumentAsync({ multiple, copyToCacheDirectory: true })
              ).finally(() => {
                picking.current = false;
                if (pendingClose.current)
                  return lab.panel(
                    "",
                    [],
                    false,
                    closingSheet.current ?? "",
                    [],
                    false,
                    false,
                  );
              });
              if (result.canceled) return [];
              const files = result.assets.map((asset) => ({
                file: new File(asset.uri),
                name: "name" in asset ? asset.name : asset.fileName,
              }));
              // Bound the lab's JSON transfer before allocating any base64 strings.
              if (
                files.reduce((sum, item) => sum + item.file.size, 0) >
                25_000_000
              )
                throw new Error("Select up to 25 MB at a time.");
              return Promise.all(
                files.map(async ({ file, name }) => ({
                  name: name || file.name,
                  type: file.type,
                  data: await file.base64(),
                })),
              );
            }}
            write={async (entry) => nodes(user.id, entry)}
            stream={async (...[id, action, data]) => {
              if (action === "open") {
                socket.current?.ws.close();
                socket.current = { id, ws: connect(user.id, editor, id) };
              } else if (socket.current?.id === id) {
                if (action === "send") socket.current.ws.send(data);
                else socket.current.ws.close();
              }
            }}
            dom={{
              onContentProcessDidTerminate: reset,
              // The editor stays on the bundled page; only provider embed
              // frames may navigate, and never the top-level page.
              onShouldStartLoadWithRequest: ({ url, isTopFrame }) =>
                isTopFrame ? isEditorPage(url) : isEmbedFrame(url),
              useExpoDOMWebView: false,
              // The shell and sheet already size WebKit to their safe areas.
              contentInsetAdjustmentBehavior: "never",
              automaticallyAdjustContentInsets: false,
              hideKeyboardAccessoryView: true,
              allowsInlineMediaPlayback: true,
              scrollEnabled: false,
              style: { flex: 1 },
            }}
            ready={async (token) => {
              setSession(token);
            }}
            chrome={async (state) => {
              // A sheet such as Move takes the editor's focus. Keep the
              // selection's bar behind it instead of swapping it out and back.
              setChrome((before) =>
                state.blocked && !state.selection && before?.selection
                  ? {
                      ...state,
                      selection: before.selection,
                      count: before.count,
                      buttons: before.buttons,
                    }
                  : state,
              );
            }}
            signOut={async () => {
              signingOut.current = true;
              signOut();
            }}
            confirmDelete={async (name) =>
              new Promise<boolean>((resolve) =>
                Alert.alert(
                  "Delete permanently?",
                  `“${name}” can’t be recovered, even by restoring an older outline.`,
                  [
                    {
                      text: "Cancel",
                      style: "cancel",
                      onPress: () => resolve(false),
                    },
                    {
                      text: "Delete",
                      style: "destructive",
                      onPress: () => resolve(true),
                    },
                  ],
                ),
              )
            }
            failed={async () =>
              Alert.alert(
                "Couldn’t open outline",
                "Check your connection or sign in again. Pending saves stay on this phone.",
                [
                  { text: "Retry", onPress: reset },
                  { text: "Sign out", onPress: signOut },
                ],
              )
            }
          />
        </View>
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            left: start + 12,
            right: end + 12,
            bottom: keyboard + 8,
            height: stripHeight,
            alignItems: "center",
          }}
        >
          {showActions && (
            <Host
              ignoreSafeArea="all"
              alignment="center"
              style={{ flex: 1, width: stripWidth }}
            >
              <HStack
                spacing={0}
                modifiers={[padding({ horizontal: 4 }), capsule]}
              >
                {!!history.length && (
                  <HStack spacing={0}>
                    {history.map(({ id, label, disabled: off }) => (
                      <Action
                        key={id}
                        onPress={() => press(id)}
                        modifiers={[
                          buttonStyle("plain"),
                          accessibilityLabel(label),
                          disabled(off),
                        ]}
                      >
                        <Image
                          systemName={symbols.get(id)}
                          size={19}
                          modifiers={[
                            frame({ width: 44, height: stripHeight }),
                            hitArea,
                          ]}
                        />
                      </Action>
                    ))}
                  </HStack>
                )}
                <ScrollView
                  axes="horizontal"
                  showsIndicators={false}
                  modifiers={[frame({ height: stripHeight })]}
                >
                  <HStack spacing={0} modifiers={[padding({ horizontal: 4 })]}>
                    {tools.map(
                      ({ id, label, disabled: off, pressed, tint, menu }) => {
                        if (menu?.length) {
                          return (
                            <Menu
                              key={id}
                              onPrimaryAction={() => press(id)}
                              label={
                                <Image
                                  systemName={symbols.get(id) ?? "ellipsis"}
                                  size={19}
                                  color={
                                    tint ??
                                    (pressed
                                      ? PlatformColor("systemBlueColor")
                                      : undefined)
                                  }
                                  modifiers={[
                                    frame({
                                      width: toolWidth,
                                      height: stripHeight,
                                    }),
                                    ...(pressed
                                      ? [
                                          background(
                                            PlatformColor("systemFillColor"),
                                            SwiftUI["shapes"].capsule(),
                                          ),
                                        ]
                                      : []),
                                    hitArea,
                                    accessibilityLabel(
                                      pressed ? `${label}, selected` : label,
                                    ),
                                  ]}
                                />
                              }
                            >
                              {menu.map((item) =>
                                item.checked === undefined ? (
                                  <Action
                                    key={item.id}
                                    label={item.label}
                                    onPress={() => press(item.id)}
                                    modifiers={[disabled(!!item.disabled)]}
                                  />
                                ) : (
                                  <Toggle
                                    key={item.id}
                                    label={item.label}
                                    isOn={item.checked}
                                    onIsOnChange={() => press(item.id)}
                                    modifiers={[disabled(!!item.disabled)]}
                                  />
                                ),
                              )}
                            </Menu>
                          );
                        }
                        return (
                          <Action
                            key={id}
                            onPress={() => press(id)}
                            modifiers={[
                              buttonStyle("plain"),
                              accessibilityLabel(
                                pressed ? `${label}, selected` : label,
                              ),
                              disabled(off),
                            ]}
                          >
                            <Image
                              systemName={symbols.get(id) ?? "ellipsis"}
                              size={19}
                              color={
                                tint ??
                                (pressed
                                  ? PlatformColor("systemBlueColor")
                                  : undefined)
                              }
                              modifiers={[
                                frame({
                                  width: toolWidth,
                                  height: stripHeight,
                                }),
                                hitArea,
                              ]}
                            />
                          </Action>
                        );
                      },
                    )}
                  </HStack>
                </ScrollView>
                {dismiss && <Divider modifiers={[frame({ height: 24 })]} />}
                {dismiss && (
                  <Action
                    onPress={() => press("dismiss")}
                    modifiers={[
                      buttonStyle("plain"),
                      accessibilityLabel("Dismiss keyboard"),
                    ]}
                  >
                    <Image
                      systemName="keyboard.chevron.compact.down"
                      size={21}
                      modifiers={[
                        frame({ width: 48, height: stripHeight }),
                        hitArea,
                      ]}
                    />
                  </Action>
                )}
              </HStack>
            </Host>
          )}
        </View>
      </View>
    </Bars>
  );
}
registerRootComponent(App);
