import {
  BottomSheet,
  Button as Action,
  Divider,
  Host,
  HStack,
  Image,
  Menu,
  NavigationStack,
  ScrollView,
  Section,
  SecureField,
  type SecureFieldRef,
  Spacer,
  Text as Label,
  TextField,
  Toolbar,
  ToolbarItem,
  useNativeState,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui";
import * as SwiftUI from "@expo/ui/swift-ui/modifiers";
import {
  accessibilityLabel,
  autocorrectionDisabled,
  background,
  buttonStyle,
  containerBackground,
  controlSize,
  cornerRadius,
  disabled,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  glassEffect,
  interactiveDismissDisabled,
  keyboardType,
  labelStyle,
  lineLimit,
  monospacedDigit,
  multilineTextAlignment,
  navigationBarTitleDisplayMode,
  onSubmit,
  padding,
  presentationDetents,
  presentationDragIndicator,
  scrollDismissesKeyboard,
  submitLabel,
  textContentType,
  textFieldStyle,
  textInputAutocapitalization,
  tint,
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
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type Ref,
} from "react";
import {
  AccessibilityInfo,
  Alert,
  Appearance,
  Keyboard,
  LayoutAnimation,
  type LayoutRectangle,
  PlatformColor,
  Share,
  StyleSheet,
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

import type { Chrome, HostEvent, Numbered, Sheet } from "./bridge";
import type { Command } from "./editor";

import Editor, { type EditorHandle } from "./EditorDOM";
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
  addListener: (
    name: "action",
    handler: (event: { token: string; index: number; value?: string }) => void,
  ) => { remove(): void };
}>("Lab");
const glass = [
  controlSize("large"),
  labelStyle("iconOnly"),
  buttonStyle("glass"),
];
const lens = glassEffect({ glass: { variant: "regular", interactive: true } });
const capsule = glassEffect({ glass: { variant: "regular" } });
const BarRegion = requireNativeView<
  ViewProps & {
    onRegion: (event: { nativeEvent: LayoutRectangle }) => void;
    backEnabled: boolean;
    onBack: () => void;
  }
>("Lab");

const hitArea = SwiftUI["contentShape"](SwiftUI["shapes"].rectangle(), [
  "interaction",
  "accessibility",
]);
function SideAction({
  label,
  systemImage,
  modifiers = [],
  onPress,
}: ComponentProps<typeof Action>) {
  return (
    <Action
      onPress={onPress}
      modifiers={[...modifiers, accessibilityLabel(label ?? "")]}
    >
      <Image
        systemName={systemImage}
        size={19}
        modifiers={[frame({ width: 44, height: 44 }), hitArea]}
      />
    </Action>
  );
}

function SideItem({ children }: ComponentProps<typeof ToolbarItem>) {
  return <>{children}</>;
}

const symbols = new Map<string, ComponentProps<typeof Image>["systemName"]>(
  Object.entries({
    "sel-copy": "doc.on.doc",
    "sel-copy-link": "link",
    "sel-move": "folder",
    "sel-complete": "checkmark.circle",
    "sel-move-up": "arrow.up",
    "sel-move-down": "arrow.down",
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
  const reduceMotion = useRef(true);
  useEffect(() => {
    const update = (enabled: boolean) => {
      reduceMotion.current = enabled;
    };
    const listener = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      update,
    );
    void AccessibilityInfo.isReduceMotionEnabled().then(update);
    return () => listener.remove();
  }, []);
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
      void lab.panel("", [], false, "", [], false, false);
    };
  }, []);
  const socket = useRef<{ id: string; ws: WebSocket } | null>(null);
  useEffect(() => () => socket.current?.ws.close(), []);
  const [draft, setDraft] = useState<string | null>(null);
  const [command, send] = useState<Command | null>(null);
  const [chrome, setChrome] = useState<Chrome | null>(null);
  const [followed, setFollowed] = useState(false);
  const capture = chrome?.bands.find((band) => band.kind === "capture");
  const captured = capture?.title;
  const go = capture?.actions[0];
  useEffect(() => {
    if (captured && !chrome?.blocked)
      AccessibilityInfo.announceForAccessibility(captured);
  }, [captured, chrome?.blocked]);
  const active = chrome?.row;
  const [session, setSession] = useState<string | null>(null);
  useEffect(() => {
    if (
      !session ||
      !link ||
      !editor.current ||
      draft !== null ||
      chrome?.blocked ||
      command
    )
      return;
    dispatch({ kind: "open", session, target: "node", url: link });
    clearLink();
  }, [session, link, clearLink, draft, chrome?.blocked, command]);
  useEffect(() => {
    if (!session || !share || !editor.current || draft !== null || command)
      return;
    dispatch({
      kind: "open",
      session,
      target: "quickAdd",
      share: { id: share.id, text: share.text, url: share.url },
    });
    clearShare();
  }, [session, share, clearShare, draft, command]);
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
  const saving = !!command && draft !== null;
  const { top, bottom, left, right } = useSafeAreaInsets();
  const { width: screenWidth, height, fontScale } = useWindowDimensions();
  const [region, setRegion] = useState<LayoutRectangle>();
  const rail =
    region &&
    region.width > 0 &&
    region.height > 0 &&
    !chrome?.settings &&
    !chrome?.selection
      ? region
      : null;
  const Item = rail ? SideItem : ToolbarItem;
  const NavAction = rail ? SideAction : Action;
  const atLeft = rail && rail.x < screenWidth / 2;
  // The safe area can already include the system bar. Reserve only the overlap.
  const start = rail && atLeft ? Math.max(left, rail.x + rail.width) : left;
  const end = rail && !atLeft ? Math.max(right, screenWidth - rail.x) : right;
  const width = screenWidth - start - end;
  const largeText = fontScale > 1.3;
  const month = chrome?.week.find((item) => item.id === "month");
  const landscapeMonth = month && !rail && height < 450;
  const compactWeek = month && (largeText || width < 338 || height < 450);
  const weekHeight = compactWeek ? 64 : 104;
  const headerInset = top === 0 && height < 450 && !chrome?.settings ? 8 : 0;
  const headerHeight = chrome?.settings || rail ? 0 : 58 + headerInset;
  const dismiss = keyboard > 0 && !!active && draft === null;
  const reading =
    !keyboard &&
    !hidingKeyboard &&
    !editingSheet &&
    !chrome?.selection &&
    !chrome?.settings;
  const [selectionWeek, setSelectionWeek] = useState(false);
  const showWeek = chrome?.selection
    ? selectionWeek
    : reading &&
      !chrome?.collapsed &&
      !chrome?.bands.some((b) => b.kind === "focus");
  const editing = keyboard > 0 && !chrome?.selection;
  const showActions =
    (editing || !!chrome?.selection) &&
    (!!chrome?.buttons.length || dismiss) &&
    !chrome?.blocked &&
    draft === null;
  const stripHeight = 48;
  const railHeight = rail
    ? Math.max(
        0,
        Math.min(
          rail.height,
          height -
            keyboard -
            rail.y -
            (editing && showActions ? stripHeight : 0),
        ),
      )
    : 0;
  // Two points between 44pt targets and four points at each end.
  const slots = rail ? Math.floor((railHeight - 6) / 46) : Infinity;
  const essential =
    1 + Number(!!chrome?.back) + Number(!!chrome?.spotlight) + Number(reading);
  const browse = slots > essential;
  const search = rail ? slots > essential + 1 : !reading;
  const trail =
    chrome?.trail && slots > essential + Number(browse) + Number(search);
  const completion = chrome?.buttons.find((b) => b.id === "toggleComplete");
  const visible =
    chrome?.buttons.filter(({ id }) => !chrome.selection || symbols.has(id)) ??
    [];
  const history = visible.filter(({ id }) => id === "undo" || id === "redo");
  const tools = visible.filter((item) => !history.includes(item));
  // Show whole actions at rest, including on a narrow outer display.
  const stripWidth = rail ? screenWidth : width;
  const toolSpace = stripWidth - 16 - history.length * 44 - (dismiss ? 49 : 0);
  const toolWidth = editing
    ? Math.min(52, toolSpace / Math.max(1, Math.floor(toolSpace / 44)))
    : 44;
  const overflow =
    chrome?.buttons.filter((b) => b.id !== "done" && !symbols.has(b.id)) ?? [];
  const groups = {
    "Move or mirror": new Array<Chrome["buttons"][number]>(),
    Format: new Array<Chrome["buttons"][number]>(),
    Other: new Array<Chrome["buttons"][number]>(),
  };
  for (const item of overflow) {
    const { id } = item;
    const group = ["sel-delete", "sel-lock", "sel-unlock"].includes(id)
      ? "Other"
      : id.startsWith("sel-move-") ||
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
  function save() {
    if (draft?.trim() && session && !command)
      send({ text: draft.trim(), session });
  }
  const destinationLink = !followed && go && (
    <Action
      onPress={() => {
        // Navigation can publish another frame before the notice disappears.
        setFollowed(true);
        press(`band:${go.id}`);
      }}
      modifiers={[
        accessibilityLabel(`${captured}. ${go.label}`),
        buttonStyle("glass"),
        dynamicTypeSize({ max: "accessibility1" }),
        frame({ minHeight: 44 }),
      ]}
    >
      <HStack spacing={8}>
        <Label modifiers={[font({ textStyle: "subheadline" }), lineLimit(1)]}>
          {captured}
        </Label>
        <Image
          systemName="arrow.right.circle.fill"
          size={20}
          modifiers={[foregroundStyle(PlatformColor("systemBlueColor"))]}
        />
      </HStack>
    </Action>
  );
  const monthButton = month && (
    <Action
      modifiers={[
        buttonStyle("plain"),
        accessibilityLabel(month.label),
        frame({ minHeight: 44 }),
        dynamicTypeSize({ max: landscapeMonth ? "xLarge" : "accessibility1" }),
      ]}
      onPress={() => press("week:month")}
    >
      <HStack spacing={5} modifiers={[frame({ minHeight: 44 }), hitArea]}>
        <Label>{month.text}</Label>
        <Image systemName="chevron.down" size={12} />
      </HStack>
    </Action>
  );
  const weekActions = chrome?.week
    .filter((item) => item !== month)
    .map((item) => (
      <Action
        key={item.id}
        label={
          item.label +
          (item.selected ? ", selected" : "") +
          (item.marked ? ", has notes" : "")
        }
        modifiers={[disabled(item.disabled)]}
        onPress={() => press(`week:${item.id}`)}
      />
    ));
  const breadcrumbs = trail && (
    <Item placement="topBarLeading">
      {rail || largeText || landscapeMonth || screenWidth < 360 || editing ? (
        <NavAction
          label={`Show breadcrumbs, ${chrome.trail}`}
          systemImage="chevron.down"
          onPress={() => press("trail")}
        />
      ) : (
        <Action
          onPress={() => press("trail")}
          modifiers={[accessibilityLabel(`Show breadcrumbs, ${chrome.trail}`)]}
        >
          <HStack
            spacing={4}
            modifiers={[frame({ maxWidth: 140, minHeight: 44 }), hitArea]}
          >
            <Label
              modifiers={[
                lineLimit(1),
                font({ textStyle: "subheadline", weight: "semibold" }),
              ]}
            >
              {chrome.trail}
            </Label>
            <Image systemName="chevron.down" size={11} />
          </HStack>
        </Action>
      )}
    </Item>
  );
  const navigation = (
    <>
      {landscapeMonth && showWeek && (
        <ToolbarItem placement="principal">
          {destinationLink || monthButton}
        </ToolbarItem>
      )}
      {/* Expo reverses leading items. On the rail, keep Back, More and Browse
          anchored when the keyboard pushes breadcrumbs into More. */}
      {!rail && breadcrumbs}
      {chrome?.back && (
        <Item placement="topBarLeading">
          <NavAction
            label={chrome.back}
            systemImage="chevron.left"
            onPress={() => press("back")}
          />
        </Item>
      )}
      <Item placement="topBarTrailing">
        <Menu
          label={
            <Image
              systemName="ellipsis"
              size={19}
              modifiers={[
                accessibilityLabel("More actions"),
                ...(rail ? [frame({ width: 44, height: 44 }), hitArea] : []),
              ]}
            />
          }
        >
          {!browse && (
            <Action
              label="Browse"
              systemImage="sidebar.left"
              onPress={() => press("browse")}
            />
          )}
          {!search && (
            <Action
              label="Search"
              systemImage="magnifyingglass"
              onPress={() => press("search")}
            />
          )}
          {chrome?.today && (
            <Action
              label="Today"
              systemImage="sun.max"
              onPress={() => press("today")}
            />
          )}
          {keyboard > 0 && (
            <Action
              label="Quick add"
              systemImage="plus"
              modifiers={[disabled(!session || !!command || !!chrome?.blocked)]}
              onPress={() => press("quick")}
            />
          )}
          <Action
            label="Add to Home"
            systemImage="house"
            modifiers={[disabled(!session || !!command)]}
            onPress={() => setDraft("")}
          />
          {landscapeMonth && showWeek && (
            <Menu label="Week actions">{weekActions}</Menu>
          )}
          {active && completion && (
            <Action
              label={chrome?.completed ? "Reopen" : "Complete"}
              systemImage="checkmark.circle"
              modifiers={[disabled(completion.disabled || !!chrome?.blocked)]}
              onPress={() => press(completion.id)}
            />
          )}
          <Action
            label="Outline options"
            systemImage="slider.horizontal.3"
            onPress={() => press("more")}
          />
          {chrome?.trail && !trail && (
            <Action
              label="Show breadcrumbs"
              systemImage="list.bullet"
              onPress={() => press("trail")}
            />
          )}
          <Action
            label="Settings"
            systemImage="gearshape"
            onPress={() => press("settings")}
          />
        </Menu>
      </Item>
      {browse && (
        <Item placement="topBarTrailing">
          <NavAction
            label="Browse"
            systemImage="sidebar.left"
            onPress={() => press("browse")}
          />
        </Item>
      )}
      {search && (
        <Item placement="topBarTrailing">
          <NavAction
            label="Search"
            systemImage="magnifyingglass"
            onPress={() => press("search")}
          />
        </Item>
      )}
      {chrome?.spotlight && (
        <Item placement="topBarTrailing">
          <NavAction
            label="Exit Spotlight"
            systemImage="lightbulb.fill"
            modifiers={[tint(PlatformColor("systemBlueColor"))]}
            onPress={() => press("spotlight")}
          />
        </Item>
      )}
      {rail && breadcrumbs}
      {rail && reading && (
        <Item>
          <NavAction
            label={captured && !go ? "Saved. Quick add" : "Quick add"}
            systemImage={captured && !go ? "checkmark" : "plus"}
            modifiers={[disabled(!session || !!command || !!chrome?.blocked)]}
            onPress={() => press("quick")}
          />
        </Item>
      )}
    </>
  );
  return (
    <View
      style={{
        flex: 1,
        paddingTop: top,
        paddingLeft: start,
        paddingRight: end,
      }}
    >
      <BarRegion
        pointerEvents="none"
        style={StyleSheet.absoluteFill}
        backEnabled={
          !!chrome?.back &&
          !chrome.blocked &&
          !chrome.selection &&
          !chrome.settings &&
          draft === null &&
          !command
        }
        onBack={() => press("back")}
        onRegion={({ nativeEvent }) => setRegion(nativeEvent)}
      />
      <View
        style={
          rail
            ? {
                position: "absolute",
                left: rail.x,
                top: rail.y,
                width: rail.width,
                height: railHeight,
                zIndex: 3,
              }
            : {
                height: headerHeight,
                backgroundColor: chrome?.selection
                  ? PlatformColor("systemBackgroundColor")
                  : undefined,
                zIndex: 1,
              }
        }
      >
        <Host
          key={chrome?.selection ? "selecting" : "browsing"}
          ignoreSafeArea={rail ? "all" : undefined}
          style={
            rail
              ? { flex: 1 }
              : {
                  // The shadow extends beyond the toolbar's interactive bounds.
                  height:
                    chrome?.settings || chrome?.selection ? headerHeight : 132,
                  marginTop:
                    chrome?.settings || chrome?.selection
                      ? 0
                      : headerInset - 24,
                  overflow: chrome?.settings ? "hidden" : "visible",
                }
          }
          alignment="center"
        >
          {rail ? (
            <ScrollView showsIndicators={false}>
              <VStack
                spacing={2}
                modifiers={[
                  controlSize("large"),
                  labelStyle("iconOnly"),
                  buttonStyle("plain"),
                  padding({ vertical: 4 }),
                  capsule,
                ]}
              >
                {navigation}
              </VStack>
            </ScrollView>
          ) : chrome?.selection ? (
            <HStack
              spacing={6}
              modifiers={[
                padding({ horizontal: 16 }),
                dynamicTypeSize({ max: "accessibility2" }),
              ]}
            >
              <VStack alignment="leading" spacing={2}>
                <Label modifiers={[font({ textStyle: "headline" })]}>
                  {chrome.count}
                </Label>
                {!largeText && (
                  <Label modifiers={[font({ textStyle: "caption" })]}>
                    Tap bullets to add
                  </Label>
                )}
              </VStack>
              <Spacer />
              <Action
                label="Done"
                systemImage={largeText ? "checkmark" : undefined}
                modifiers={[
                  ...(largeText
                    ? [labelStyle("iconOnly"), accessibilityLabel("Done")]
                    : []),
                  buttonStyle("glassProminent"),
                  controlSize("large"),
                ]}
                onPress={() => press("done")}
              />
            </HStack>
          ) : (
            <NavigationStack>
              <Toolbar
                modifiers={[
                  containerBackground("transparent", "navigation"),
                  navigationBarTitleDisplayMode("inline"),
                ]}
              >
                <Spacer />
                <Toolbar.Content>{navigation}</Toolbar.Content>
              </Toolbar>
            </NavigationStack>
          )}
          <BottomSheet
            isPresented={draft !== null}
            onIsPresentedChange={(open) => {
              if (!open && !saving) setDraft(null);
            }}
          >
            <VStack
              spacing={24}
              modifiers={[
                padding({ horizontal: 22, top: 24 }),
                presentationDetents(largeText ? ["large"] : [{ height: 176 }]),
                presentationDragIndicator("visible"),
                interactiveDismissDisabled(saving),
              ]}
            >
              <HStack>
                <Action
                  label="Cancel"
                  systemImage="xmark"
                  onPress={() => setDraft(null)}
                  modifiers={[...glass, disabled(saving)]}
                />
                <Spacer />
                <Label
                  modifiers={[
                    font({ textStyle: "headline" }),
                    dynamicTypeSize({ max: "accessibility1" }),
                    accessibilityLabel("Add to Home"),
                  ]}
                >
                  {largeText ? "Home" : "Add to Home"}
                </Label>
                <Spacer />
                <Action
                  label="Save"
                  systemImage="checkmark"
                  onPress={save}
                  modifiers={[
                    controlSize("large"),
                    labelStyle("iconOnly"),
                    buttonStyle("glassProminent"),
                    disabled(!draft?.trim() || saving),
                  ]}
                />
              </HStack>
              <HStack spacing={12}>
                <Image
                  systemName="circle.fill"
                  size={8}
                  color={PlatformColor("secondaryLabelColor")}
                />
                <TextField
                  autoFocus
                  placeholder="Add a bullet to Home"
                  onTextChange={setDraft}
                  modifiers={[
                    font({ textStyle: "title3" }),
                    disabled(saving),
                    submitLabel("done"),
                    onSubmit(save),
                  ]}
                />
              </HStack>
              <Spacer />
            </VStack>
          </BottomSheet>
        </Host>
      </View>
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
      {!!chrome?.week.length && !landscapeMonth && (
        <View
          style={{
            // Clip the week as it slides away. Fading its backing would mix
            // the date labels with photos scrolling underneath.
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
          <Host
            style={{
              height: weekHeight + 24,
              marginTop: -16,
              marginBottom: -8,
            }}
            alignment="center"
          >
            {compactWeek ? (
              <HStack
                spacing={12}
                modifiers={[dynamicTypeSize({ max: "accessibility2" })]}
              >
                {destinationLink || monthButton}
                <Menu
                  label={
                    <Image
                      systemName="ellipsis.circle"
                      size={24}
                      modifiers={[
                        accessibilityLabel("Week actions"),
                        frame({ width: 44, height: 44 }),
                      ]}
                    />
                  }
                >
                  {weekActions}
                </Menu>
              </HStack>
            ) : (
              <VStack
                spacing={0}
                modifiers={[dynamicTypeSize({ max: "xLarge" })]}
              >
                <HStack spacing={12}>
                  {destinationLink ||
                    chrome.week.slice(0, -7).map((item, i) =>
                      item === month ? (
                        <HStack key={item.id}>{monthButton}</HStack>
                      ) : (
                        <Action
                          key={item.id}
                          modifiers={[
                            buttonStyle("plain"),
                            accessibilityLabel(item.label),
                            frame({ minWidth: 44, minHeight: 44 }),
                          ]}
                          onPress={() => press(`week:${item.id}`)}
                        >
                          {item.text ? (
                            <Label
                              modifiers={[font({ textStyle: "subheadline" })]}
                            >
                              {item.text}
                            </Label>
                          ) : (
                            <Image
                              systemName={i ? "chevron.right" : "chevron.left"}
                              size={15}
                              modifiers={[
                                frame({ width: 44, height: 44 }),
                                hitArea,
                              ]}
                            />
                          )}
                        </Action>
                      ),
                    )}
                </HStack>
                <HStack spacing={2}>
                  {chrome.week.slice(-7).map((day) => (
                    <Action
                      key={day.id}
                      onPress={() => press(`week:${day.id}`)}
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
                          frame({
                            width: Math.min(54, Math.floor((width - 30) / 7)),
                            height: 50,
                          }),
                          hitArea,
                          ...(day.selected
                            ? [
                                background("#0064D2"),
                                cornerRadius(25),
                                foregroundStyle("#FFFFFF"),
                              ]
                            : day.today
                              ? [
                                  foregroundStyle(
                                    PlatformColor("systemBlueColor"),
                                  ),
                                ]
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
              </VStack>
            )}
          </Host>
        </View>
      )}
      {!chrome?.settings &&
        chrome?.bands.map(({ title, actions, kind }, i) =>
          kind !== "capture" && (title || actions.length) ? (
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
                            item.id.endsWith(":end") ? "destructive" : undefined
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
                        systemImage={item.pressed ? "play.fill" : "pause.fill"}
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
      <View style={{ flex: 1, marginTop: chrome?.settings || rail ? 0 : -58 }}>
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
            Appearance.setColorScheme(mode === "system" ? "unspecified" : mode)
          }
          searchReady={async () => lab.searchReady()}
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
              files.reduce((sum, item) => sum + item.file.size, 0) > 25_000_000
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
            onShouldStartLoadWithRequest: ({ url }) =>
              url.startsWith("file:") && url.includes("/www.bundle/"),
            useExpoDOMWebView: false,
            // The shell and sheet already size WebKit to their safe areas.
            contentInsetAdjustmentBehavior: "never",
            automaticallyAdjustContentInsets: false,
            hideKeyboardAccessoryView: true,
            scrollEnabled: false,
            style: { flex: 1 },
          }}
          ready={async (token) => {
            setSession(token);
          }}
          command={command}
          chrome={async (state) => {
            if (state.selection && !chrome?.selection)
              setSelectionWeek(showWeek);
            if (
              !reduceMotion.current &&
              chrome &&
              !state.selection &&
              (chrome.selection || state.collapsed !== chrome.collapsed)
            )
              LayoutAnimation.configureNext({
                duration: 240,
                update: { type: "easeInEaseOut" },
              });
            if (
              !state.bands.some(
                (band) => band.kind === "capture" && band.actions.length,
              )
            )
              setFollowed(false);
            setChrome(state);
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
          finish={async (error) => {
            send(null);
            if (error && !session)
              Alert.alert(
                "Couldn’t open outline",
                "Check your connection or sign in again. Pending saves stay on this phone.",
                [
                  { text: "Retry", onPress: reset },
                  { text: "Sign out", onPress: signOut },
                ],
              );
            else if (error) Alert.alert("Could not save", error);
            else setDraft(null);
          }}
        />
      </View>
      <View
        pointerEvents="box-none"
        style={{
          position: "absolute",
          left: editing && rail ? 0 : start,
          right: editing && rail ? 0 : end,
          bottom: keyboard || bottom,
          height: editing ? stripHeight : 56,
          ...(editing &&
            showActions && {
              backgroundColor: PlatformColor("secondarySystemBackgroundColor"),
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: PlatformColor("separatorColor"),
            }),
        }}
      >
        {showActions && (
          <Host ignoreSafeArea="all" alignment="center" style={{ flex: 1 }}>
            <HStack
              spacing={editing ? 0 : 6}
              modifiers={[padding({ horizontal: 4 })]}
            >
              {!!history.length && (
                <HStack spacing={0} modifiers={editing ? [] : [capsule]}>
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
                          frame({ width: 44, height: editing ? 46 : 52 }),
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
                modifiers={
                  editing
                    ? [frame({ height: 46 })]
                    : [
                        frame({ maxWidth: (tools.length + 1) * 44 + 8 }),
                        frame({ height: 52 }),
                        capsule,
                      ]
                }
              >
                <HStack spacing={0} modifiers={[padding({ horizontal: 4 })]}>
                  {tools.map(({ id, label, disabled: off, pressed }) => {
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
                            pressed
                              ? PlatformColor("systemBlueColor")
                              : undefined
                          }
                          modifiers={[
                            frame({
                              width: toolWidth,
                              height: editing ? 46 : 52,
                            }),
                            hitArea,
                          ]}
                        />
                      </Action>
                    );
                  })}
                  {chrome?.selection && (
                    <Menu
                      label={
                        <Image
                          systemName="ellipsis"
                          color={PlatformColor("labelColor")}
                          size={21}
                          modifiers={[
                            frame({ width: 44, height: 52 }),
                            accessibilityLabel("More selection actions"),
                          ]}
                        />
                      }
                    >
                      {Object.entries(groups).map(([group, items]) => {
                        if (!items.length) return null;
                        const actions = items.map((b) => (
                          <Action
                            key={b.id}
                            label={b.label}
                            role={
                              b.id === "sel-delete" ? "destructive" : undefined
                            }
                            onPress={() => press(b.id)}
                          />
                        ));
                        return group === "Format" ? (
                          <Menu
                            key={group}
                            label={group}
                            systemImage="textformat"
                          >
                            {actions}
                          </Menu>
                        ) : (
                          <Section
                            key={group}
                            title={group === "Other" ? undefined : group}
                          >
                            {actions}
                          </Section>
                        );
                      })}
                    </Menu>
                  )}
                </HStack>
              </ScrollView>
              {editing && dismiss && (
                <Divider modifiers={[frame({ height: 24 })]} />
              )}
              {editing && dismiss && (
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
                    modifiers={[frame({ width: 48, height: 46 }), hitArea]}
                  />
                </Action>
              )}
            </HStack>
          </Host>
        )}
      </View>
      {destinationLink && !(showWeek && month) && !chrome?.blocked && (
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            top: top + (rail ? 4 : 55),
            zIndex: 3,
            alignItems: "center",
            left: start + 12,
            right: end + 12,
          }}
        >
          <Host fitContents alignment="center">
            {destinationLink}
          </Host>
        </View>
      )}
      {!rail && reading && !chrome?.blocked && draft === null && (
        <Host
          style={{
            position: "absolute",
            left: start + 12,
            bottom: bottom + 4,
            width: 136,
            height: 82,
          }}
        >
          <Action
            label="Search"
            systemImage="magnifyingglass"
            onPress={() => press("search")}
            modifiers={[
              buttonStyle("glass"),
              controlSize("large"),
              dynamicTypeSize({ max: "large" }),
            ]}
          />
        </Host>
      )}
      {!rail && reading && !chrome?.blocked && draft === null && (
        <Host
          style={{
            position: "absolute",
            right: end + 12,
            bottom: bottom + 4,
            width: 82,
            height: 82,
          }}
        >
          <Action
            onPress={() => press("quick")}
            modifiers={[
              buttonStyle("plain"),
              accessibilityLabel("Quick add"),
              disabled(!session || !!command),
            ]}
          >
            <ZStack alignment="topTrailing">
              <Image
                systemName="plus"
                size={26}
                modifiers={[frame({ width: 62, height: 62 }), lens]}
              />
              {captured && !go && (
                <Image
                  systemName="checkmark.circle.fill"
                  size={21}
                  modifiers={[
                    foregroundStyle(PlatformColor("systemBlueColor")),
                    background(PlatformColor("systemBackgroundColor")),
                    cornerRadius(12),
                  ]}
                />
              )}
            </ZStack>
          </Action>
        </Host>
      )}
    </View>
  );
}
registerRootComponent(App);
