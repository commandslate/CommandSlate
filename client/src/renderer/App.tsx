import { useEffect } from "react";

import styles from "./App.module.scss";
import { BackdropLayer } from "./backdrop/BackdropLayer.tsx";
import { l10n } from "./l10n.ts";
import { useMenuChords } from "./lib/keybindings.ts";
import { applyInterfaceScale } from "./lib/interfaceScale.ts";
import { useAppLanguage } from "./lib/language.ts";
import { lazyNamed } from "./lib/lazy.tsx";
import { useLooksSync } from "./lib/looks.ts";
import { useNativeAppearance } from "./lib/nativeAppearance.ts";
import { useSetting, useSidebarRows } from "./lib/settings.ts";
import { useDeck } from "./lib/theme.ts";
import { useWindowControlsInk } from "./lib/windowControls.ts";
import { pageOfView } from "./plugins/_lib/pageOfView.ts";
import { PluginRuntimes } from "./plugins/PluginRuntimes.tsx";
import { startRemoteSync } from "./projects/_lib/remoteSync.ts";
import { pendingSteps } from "./onboarding/steps.ts";
import { AppMenu } from "./shell/AppMenu.tsx";
import { FolderTrustQuestion } from "./shell/_components/FolderTrustQuestion.tsx";
import { OutsideApprovalQuestion } from "./shell/_components/OutsideApprovalDialog.tsx";
import { OperatorConfirmQuestion } from "./shell/_components/OperatorConfirmDialog.tsx";
import { NoticeToast } from "./shell/_components/NoticeToast.tsx";
import { StarPrompt } from "./shell/_components/StarPrompt.tsx";
import { ScreenBoundary } from "./shell/_components/ScreenBoundary.tsx";
import { BottomBar } from "./shell/BottomBar.tsx";
import { CallBar } from "./voice/CallBar.tsx";
import { Sized } from "./shell/Sized.tsx";
import { ThreadPanel } from "./shell/ThreadPanel.tsx";
import { Sidebar } from "./sidebar/Sidebar.tsx";
import { SnoozeQuestion } from "./sidebar/_components/SnoozeDialog.tsx";
import { MoveThreadQuestion } from "./thread/_components/MoveThreadDialog.tsx";
import { ThemeStack } from "./theme-stack/ThemeStack.tsx";
import {
  closeFlyout,
  hasThreadsHome,
  panelRoom,
  CAPABILITIES,
  HOST_WINDOW,
  POPPED_WINDOW,
  showView,
  SIDEBAR_SQUEEZED,
  sidebarDocked as isSidebarDocked,
  startProjectlessThread,
  toggleSidebar,
  useStore,
} from "./store.ts";
import { cx } from "./ui/cx.ts";
import { Flyover } from "./ui/Flyover.tsx";
import { setIconPack } from "./ui/icons/iconPack.ts";
import { setMenuStyle } from "./ui/Menu.tsx";
import { TooltipLayer } from "./ui/Tooltip.tsx";
import { EdgeGrab, Splitter } from "./ui/Splitter.tsx";

// Off the first paint: pages the operator opens, the first run, and a popped window's own root.
const PermissionsScreen = lazyNamed(() => import("./onboarding/PermissionsScreen.tsx"), "PermissionsScreen");
const PluginPage = lazyNamed(() => import("./plugins/PluginPage.tsx"), "PluginPage");
const PoppedWindow = lazyNamed(() => import("./shell/PoppedWindow.tsx"), "PoppedWindow");
const Settings = lazyNamed(() => import("./settings/Settings.tsx"), "Settings", { preload: true });
const TeamPanel = lazyNamed(() => import("./team/TeamPanel.tsx"), "TeamPanel");
const TerminalPanel = lazyNamed(() => import("./terminal/TerminalPanel.tsx"), "TerminalPanel", { preload: true });
const FirstRun = lazyNamed(() => import("./onboarding/FirstRun.tsx"), "FirstRun");

/** The first run's thread is started once a window, however often the effect runs. */
let startedOnThread = false;

export function App() {
  const { theme, vision, dark } = useDeck();
  const view = useStore((s) => s.view);
  const ready = useStore((s) => s.status?.state === "ready");
  const workspacesLoaded = useStore((s) => s.workspacesLoaded);
  const hasWorkspace = useStore((s) => s.workspaces.length > 0);
  const projectless = useStore(hasThreadsHome);
  const platform = useStore((s) => s.machine?.platform);
  const settled = useStore((s) => s.permissions?.steps);
  const firstRun = pendingSteps(platform, settled);
  // With threads that need no project (home1), the first run asks for no space: it opens on a new thread, as a chat app does.
  const startsOnThread = ready && workspacesLoaded && !hasWorkspace && projectless && firstRun.length === 0 && !POPPED_WINDOW;
  useEffect(() => {
    if (!startsOnThread || startedOnThread) return;
    startedOnThread = true;
    void startProjectlessThread();
  }, [startsOnThread]);
  const board = useStore((s) => s.workspaceDir !== null && s.workspaces.length > 0);
  // A popped window is only ever opened from a board, so it always answers them.
  const chords = POPPED_WINDOW || (board && firstRun.length === 0);
  useMenuChords(chords);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.vision = vision;
  }, [theme, vision]);
  useAppLanguage();
  useLooksSync();
  useWindowControlsInk();
  useNativeAppearance(dark);
  const iconPack = useSetting("iconPack");
  useEffect(() => setIconPack(iconPack), [iconPack]);
  const menuStyle = useSetting("menuStyle");
  useEffect(() => setMenuStyle(menuStyle), [menuStyle]);
  // Not before the engine has said the settings: until then the window keeps the scale it opened at.
  const settingsLoaded = useStore((s) => s.settingsLoaded);
  const interfaceScale = useSetting("interfaceScale");
  useEffect(() => {
    if (settingsLoaded) applyInterfaceScale(interfaceScale);
  }, [settingsLoaded, interfaceScale]);
  // Once the board is there, so the first sweep reads the workspace's folders.
  useEffect(() => {
    if (board) startRemoteSync();
  }, [board]);

  // A row turned off in Settings takes its view off the front, so no page is left with no row back to it.
  const rows = useSidebarRows();
  useEffect(() => {
    if (view === "team" && !rows.includes(view)) showView("thread");
  }, [rows, view]);

  // One backdrop behind whichever screen is up, so it shows unbroken from the first run to the board.
  return (
    <>
      <BackdropLayer />
      {/* A component that fails redraws the screen rather than leaving the window on its backdrop alone. */}
      <ScreenBoundary>
        <Screen firstRun={firstRun} welcome={ready && workspacesLoaded && !hasWorkspace && !projectless} />
        <SnoozeQuestion />
        <ThemeStack enabled={chords} />
      </ScreenBoundary>
      {/* Every title in the window shows as the app's own tooltip, quicker than the OS's. */}
      <TooltipLayer />
    </>
  );
}

/** The screen: a popped thread, the permissions, or the board; with no space yet the board's middle is the first run's. */
function Screen(props: { firstRun: ReturnType<typeof pendingSteps>; welcome: boolean }) {
  const { firstRun, welcome } = props;
  const view = useStore((s) => s.view);
  const sidebarDocked = useStore(isSidebarDocked);
  const sidebarFlown = useStore((s) => s.flyout === "sidebar");
  const sidebarRoom = useStore((s) => panelRoom(s, "sidebar"));
  const terminalOpen = useStore((s) => s.terminalOpen);
  const terminalMax = useStore((s) => s.terminalMax);
  const sizes = useStore((s) => s.sizes);
  const settingsOpen = useStore((s) => s.settingsOpen);
  if (POPPED_WINDOW) return <PoppedWindow />;
  // The first run comes before the workspace: what to ask, then straight onto the board, with the space set up over it.
  if (firstRun.length > 0) return <PermissionsScreen steps={firstRun} />;

  return (
    <>
      <div className={styles.window}>
      {/* A maximized terminal panel takes the panels' room; they keep their state behind it. */}
      <div className={cx(styles.body, terminalOpen && terminalMax && styles.behind)} data-sidebar={sidebarDocked || undefined}>
        {sidebarDocked ? (
          <>
            <Sized width={sizes.sidebar} minWidth={SIDEBAR_SQUEEZED}>
              <Sidebar />
            </Sized>
            <Splitter seam card grip panel="sidebar" axis="x" grows={1} label={l10n.resizeThreadList} fold={toggleSidebar} />
          </>
        ) : (
          <EdgeGrab panel="sidebar" label={l10n.resizeThreadList} unfold={toggleSidebar} fold={toggleSidebar} />
        )}
        {sidebarFlown && (
          <Flyover side="left" width={Math.min(sizes.sidebar, sidebarRoom)} label={l10n.threadList} onClose={closeFlyout} closeOnPick>
            <Sidebar />
            <Splitter seam panel="sidebar" axis="x" grows={1} label={l10n.resizeThreadList} fold={closeFlyout} />
          </Flyover>
        )}
        {welcome ? <FirstRun /> : <CentrePage view={view} />}
      </div>
      {/* A border line over the terminal panel, so its resize seam can be seen. */}
      {terminalOpen && !terminalMax && <Splitter seam edge panel="terminal" axis="y" grows={-1} label={l10n.resizeTerminal} />}
      {terminalOpen && (
        <Sized height={terminalMax ? undefined : sizes.terminal} fill={terminalMax}>
          <TerminalPanel />
        </Sized>
      )}
      <BottomBar />
      {HOST_WINDOW && CAPABILITIES.voice && <CallBar />}
      <AppMenu />
      <NoticeToast />
      <StarPrompt />
      {settingsOpen && <Settings />}
      <FolderTrustQuestion />
      <OutsideApprovalQuestion />
      <OperatorConfirmQuestion />
      <MoveThreadQuestion />
      <PluginRuntimes />
      </div>
    </>
  );
}

/** The window's middle: the view's page, or the thread. */
function CentrePage(props: { view: string }) {
  const { view } = props;
  if (view === "team") return <TeamPanel />;
  const page = pageOfView(view);
  if (page) return <PluginPage key={view} {...page} />;
  return <ThreadPanel />;
}
