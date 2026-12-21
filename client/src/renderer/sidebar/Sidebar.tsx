// The thread list: the window's left column at its full height. Its top holds
// the title bar and any plugin pages; then every space in one scroll, in name
// order, each a head that folds on its own. In space focus ("Only this space")
// the scroll holds that space alone, and the others wait in a fold of their own
// just under the Archive, with what waits in them on its bar. The space on screen carries its
// teammates and its threads, as Settings >
// Appearance > Thread rows lays them out; another space open lists its threads,
// folded only what waits there. Each head is held at the top while its rows
// pass under it. Then the plugins its agents placed there, and under the
// scroll the Archive, a fold of its own. Then a foot with worktrees and the
// terminal panel's toggle on the left and Settings on the right, the update
// arrow before it while an update waits.
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, FolderPlus, FolderTree, LayoutList, PanelBottom, Settings, SquarePen, UserPlus } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";

import type { Teammate, ThreadGroup, ThreadRecord } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { useSidebarRows } from "../lib/settings.ts";
import { mateWaits } from "./rowStatus.ts";
import {
  archiveThread,
  askFor,
  createThreadGroup,
  deleteThreadGroup,
  hasThreadGroups,
  hasThreadsHome,
  hubDeckReadable,
  loadSpaceSharing,
  moveThreadGroup,
  moveThreadToProject,
  moveThreadToThreads,
  newTeammate,
  newThread,
  openFolder,
  openPalette,
  orderTeam,
  pinThread,
  renameThreadGroup,
  selectWorkspace,
  setSpaceSharing,
  setThreadGroup,
  showHubProject,
  showSettings,
  showView,
  showWorkspaceSettings,
  startEmptyThread,
  startProjectlessThread,
  toggleTerminalPanel,
  useStore,
  whyNotMovable,
  type Workspace,
} from "../store.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { Panel } from "../ui/Panel.tsx";
import { SurfaceMark } from "../ui/SurfaceMark.tsx";
import { Note } from "../ui/Text.tsx";
import { PluginNavRows } from "../plugins/_components/PluginNavRows.tsx";
import { showable, useUserPlugins } from "../plugins/_lib/userPlugins.ts";
import { formatBytes } from "../lib/bytes.ts";
import { UpdateArrow } from "../shell/_components/UpdateArrow.tsx";
import { useWorktreeUsage } from "../source-control/worktreeUsage.ts";
import { CleanUpSpaceDialog } from "../workspaces/CleanUpSpaceDialog.tsx";
import { RemoveWorkspaceDialog } from "../workspaces/RemoveWorkspaceDialog.tsx";
import { RepoChoiceDialog, type RepoChoice } from "../workspaces/RepoChoiceDialog.tsx";
import { changeRootChoice, chooseReposChoice } from "../workspaces/_lib/repoChoices.ts";
import styles from "./Sidebar.module.scss";
import { ArchiveThreadsDialog } from "./_components/ArchiveThreadsDialog.tsx";
import { CloseThreadsDialog } from "./_components/CloseThreadsDialog.tsx";
import { DropZone } from "./_components/DropZone.tsx";
import { GroupFold, type GroupReorder } from "./_components/GroupFold.tsx";
import { GroupNameField } from "./_components/GroupNameField.tsx";
import { MoveDrop, type MoveDrag } from "./_components/MoveDrop.tsx";
import { CreateProjectDialog } from "./_components/CreateProjectDialog.tsx";
import { MoveFilesDialog } from "./_components/MoveFilesDialog.tsx";
import { ThreadsSection } from "./_components/ThreadsSection.tsx";
import { groupDropIndex, groupedRows, groupOf, groupStep, movesInto, type GroupedRows, type GroupSection } from "./listGroups.ts";
import { ArchiveFold } from "./_components/ArchiveFold.tsx";
import { SidebarPlugins } from "./_components/SidebarPlugins.tsx";
import { TeamFold } from "./_components/TeamFold.tsx";
import { SidebarTop } from "./_components/SidebarTop.tsx";
import { SpaceHead, type SpaceActions } from "./_components/SpaceHead.tsx";
import { SpaceTeammateRow } from "./_components/SpaceRow.tsx";
import { clearMarks, markedIds, setDrawnOrder } from "./marks.ts";
import { SpaceFocusFold } from "./_components/SpaceFocusFold.tsx";
import {
  flatSubs,
  focusFollowing,
  focusStepped,
  focusOf,
  idleThreads,
  passes,
  reordered,
  rowId,
  rowThreadIds,
  SPACE_THREADS_SHOWN,
  spaceRows,
  spaceShown,
  spacesInOrder,
  spaceWaitCount,
  splitByFocus,
  threadsByMate,
  waitingOnly,
  waits,
  type AttemptRow,
  type MateThread,
  type ThreadState,
} from "./spaceList.ts";
import { AttemptFold } from "./_components/AttemptFold.tsx";
import { MateThreads } from "./_components/MateThreads.tsx";
import { useRowLayout } from "./rowLayout.ts";
import { archivedThreads, nestThreads, subtreeOf } from "./threadGroups.ts";
import { SubThreads } from "./SubThreadRow.tsx";
import { TeammateRow } from "./TeammateRow.tsx";
import { ThreadRow } from "./ThreadRow.tsx";

/** The spaces whose rows are folded away under their head, by folder. */
const SPACES_FOLDED = "cs.spacesFolded";
/** The spaces whose thread lists are opened out to every thread, by folder. */
const SPACES_EXPANDED = "cs.spacesExpanded";
/** The order the operator dragged the spaces into, by folder; unset, by name. */
const SPACE_ORDER = "cs.spaceOrder";
/** A space's head dragged to another place in the list. */
const SPACE_DRAG = "application/x-cs-space";
/** The spaces whose own threads are folded under their Threads bar, by folder. */
const THREADS_FOLDED = "cs.threadsFolded";
/** Whether the open space's bots are folded under their bar. */
const TEAM_FOLDED = "cs.teamFolded";
/** The bots whose threads are folded under their row, by id. */
const MATES_FOLDED = "cs.mateThreadsFolded";
/** The space in space focus ("Only this space"), by folder; unset, every space is listed. */
const SPACE_FOCUS = "cs.spaceFocus";
/** The operator's thread groups folded under their bar, by id. */
const GROUPS_FOLDED = "cs.threadGroupsFolded";
/** A thread group's bar dragged to another place among its space's groups. */
const GROUP_DRAG = "application/x-cs-thread-group";
/** Whether the Threads section (threads with no project) is folded under its head. */
const THREADS_SECTION_FOLDED = "cs.threadsSectionFolded";
/** A space with no groups of its own, one list for all. */
const NO_GROUPS: ThreadGroup[] = [];

/** A list of ids kept under [key]; anything unreadable is an empty one. */
function keptList(key: string): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(kept) ? kept.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
/** The digits 1 to 9 open the spaces in the list's order, through [enter], as a click on the head would. */
function useSpaceShortcuts(spaces: Workspace[], mac: boolean, enter: (dir: string) => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const held = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!held || event.altKey || event.shiftKey || !/^[1-9]$/.test(event.key)) return;
      const space = spaces[Number(event.key) - 1];
      if (!space) return;
      event.preventDefault();
      enter(space.workspaceDir);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [spaces, mac, enter]);
}

/** One space's threads and team as the list draws them, whichever space it is. */
type SpaceData = {
  threads: ThreadRecord[];
  team: Teammate[];
  stateOf: (thread: ThreadRecord) => ThreadState;
};

/** Every space's rows and states: the one on screen from its own live slices, the rest from their last read; the rows' details from every space. */
function useSpaceData(spaces: Workspace[], showsTeam: boolean): Map<string, SpaceData> {
  const onScreenDir = useStore((s) => s.workspaceDir);
  const threads = useStore((s) => s.threads);
  const team = useStore((s) => s.team);
  const threadRows = useStore((s) => s.threadRows);
  const spaceThreads = useStore((s) => s.spaceThreads);
  const spaceTeams = useStore((s) => s.spaceTeams);
  const spaceWorking = useStore((s) => s.spaceWorking);
  return useMemo(() => {
    const data = new Map<string, SpaceData>();
    for (const space of spaces) {
      const dir = space.workspaceDir;
      const onScreen = dir === onScreenDir;
      const working = new Set(spaceWorking[dir] ?? []);
      data.set(dir, {
        threads: onScreen ? threads : (spaceThreads[dir] ?? []),
        team: showsTeam ? (onScreen ? team : (spaceTeams[dir] ?? [])) : [],
        stateOf: (thread) => {
          const row = threadRows[thread.id];
          if (thread.needsYou || row?.waitingOnYou) return "needsYou";
          return row?.working || working.has(thread.id) ? "working" : "recent";
        },
      });
    }
    return data;
  }, [spaces, onScreenDir, threads, team, threadRows, spaceThreads, spaceTeams, spaceWorking, showsTeam]);
}

export function Sidebar() {
  const workspace = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir));
  const terminalOpen = useStore((s) => s.terminalOpen);
  const sidebarPlugins = useUserPlugins((s) => (s.plugins ?? []).filter((m) => m.placement === "sidebar" && showable(m)).length);
  const canInsights = useStore((s) => s.status?.capabilities?.includes("ins1") ?? false);
  const threads = useStore((s) => s.threads);
  const threadsError = useStore((s) => s.threadsError);
  const threadId = useStore((s) => s.threadId);
  const view = useStore((s) => s.view);
  const teammateId = useStore((s) => s.teammateId);
  const threadRows = useStore((s) => s.threadRows);
  const canPin = useStore((s) => s.status?.capabilities?.includes("thr2") ?? false);
  const canWriteTeam = useStore((s) => s.status?.capabilities?.includes("teamw1") ?? false);
  const deckReadable = useStore(hubDeckReadable);
  const workspaces = useStore((s) => s.workspaces);
  const workingDirs = useStore((s) => s.workingWorkspaces);
  const mac = useStore((s) => s.machine?.platform === "darwin");
  const showArchived = useStore((s) => s.showArchived);
  const showsTeam = useSidebarRows().includes("team");
  // One step for every row's spacing (Sidebar.module.scss), from Settings > Appearance > Thread rows.
  const density = useRowLayout().density;
  // By name, so opening one (which the engine lists first) does not move the list under the pointer.
  // Then in the order dragged into, a space added since after those.
  const [spaceOrder, setSpaceOrder] = useState<readonly string[]>(() => keptList(SPACE_ORDER));
  // The Threads home (home1) is no project: its threads are the Threads section above the projects, never a space of the list.
  const home = useMemo(() => workspaces.find((w) => w.threadsHome), [workspaces]);
  const spaces = useMemo(
    () =>
      spacesInOrder(
        workspaces.filter((w) => !w.threadsHome).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" })),
        spaceOrder,
      ),
    [workspaces, spaceOrder],
  );
  // Space focus: one space alone in the list, every space a chip in the strip under the Archive. It is its own state, kept by
  // folder apart from the spaces' folds, so leaving it brings every space back as it was. It ends when its space
  // is removed or one space is left; a space added meanwhile joins the strip, and focus follows a hidden space
  // opened from elsewhere (the palette, New space, a notice), so the space on screen is never hidden.
  const [keptFocus, setKeptFocus] = useState<string | null>(() => localStorage.getItem(SPACE_FOCUS));
  const spaceDirs = useMemo(() => spaces.map((s) => s.workspaceDir), [spaces]);
  const focus = focusOf(keptFocus, spaceDirs);
  const setFocus = useCallback((dir: string | null) => {
    if (dir === null) localStorage.removeItem(SPACE_FOCUS);
    else localStorage.setItem(SPACE_FOCUS, dir);
    setKeptFocus(dir);
  }, []);
  // Its space gone (once the spaces are read), focus is let go for good, not held for a space of that folder to come back.
  useEffect(() => {
    if (keptFocus !== null && spaceDirs.length > 0 && focus === null) setFocus(null);
  }, [keptFocus, spaceDirs, focus, setFocus]);
  const onScreen = useStore((s) => s.workspaceDir ?? undefined);
  const spaceDirsRef = useRef(spaceDirs);
  spaceDirsRef.current = spaceDirs;
  useEffect(() => {
    // On the space on screen changing alone: the focus set with it must not be undone here.
    setKeptFocus((was) => {
      const next = focusFollowing(was, onScreen, spaceDirsRef.current);
      if (next !== was && next !== null) localStorage.setItem(SPACE_FOCUS, next);
      return next;
    });
  }, [onScreen]);
  const { shown: listedSpaces } = useMemo(() => splitByFocus(spaces, focus), [spaces, focus]);
  // Whether each space shows on the paired computers: offered with a computer paired, on an engine that keeps
  // space settings (wset1), for a space of this computer's own (not one mirrored here). Each is read once.
  // The head's mark shows only while the space is visible on a connected (ready) computer: Enabled, or Auto
  // with its Run on that computer (showsOnComputer); the menu stays to set it ahead.
  const canShare = useStore((s) => s.environments.length > 0 && (s.status?.capabilities?.includes("wset1") ?? false));
  const readyKey = useStore((s) => s.environments.filter((e) => e.state === "ready").map((e) => e.id).join("\n"));
  const runOn = useStore((s) => s.spaceEnvironmentDefaults);
  const shownOnReady = (dir: string, value: boolean | null) =>
    readyKey !== "" && value !== false && (value === true || (dir in runOn && readyKey.split("\n").includes(runOn[dir]!)));
  const spaceSharing = useStore((s) => s.spaceSharing);
  const unreadSharing = canShare ? spaces.filter((s) => !s.mirroredFrom && !(s.workspaceDir in spaceSharing)).map((s) => s.workspaceDir) : [];
  const unreadKey = unreadSharing.join("\n");
  useEffect(() => {
    if (unreadKey) for (const dir of unreadKey.split("\n")) void loadSpaceSharing(dir);
  }, [unreadKey]);
  // The space whose head is being dragged, and the space it would land beside.
  const [draggingSpace, setDraggingSpace] = useState<string | null>(null);
  const [spaceDrop, setSpaceDrop] = useState<{ dir: string; after: boolean } | null>(null);
  const moveSpace = (moved: string, target: string, after: boolean) => {
    const dirs = spaces.map((s) => s.workspaceDir);
    const next = reordered(dirs, moved, target, after);
    if (next.every((d, i) => d === dirs[i])) return;
    localStorage.setItem(SPACE_ORDER, JSON.stringify(next));
    setSpaceOrder(next);
  };
  // What a space's section takes for its head to be dragged and other heads let go over it.
  const spaceDragProps = (dir: string) => ({
    "data-drop": spaceDrop?.dir === dir && draggingSpace !== dir ? (spaceDrop.after ? "after" : "before") : undefined,
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!draggingSpace || !e.dataTransfer.types.includes(SPACE_DRAG)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const box = e.currentTarget.getBoundingClientRect();
      const after = e.clientY > box.top + box.height / 2;
      if (spaceDrop?.dir !== dir || spaceDrop.after !== after) setSpaceDrop({ dir, after });
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setSpaceDrop(null),
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (!draggingSpace || !e.dataTransfer.types.includes(SPACE_DRAG)) return;
      e.preventDefault();
      moveSpace(draggingSpace, dir, spaceDrop?.after ?? false);
      setSpaceDrop(null);
      setDraggingSpace(null);
    },
  });
  // The list's empty ends take a dragged space: above the first space to the top, below the last to the bottom.
  const SPACE_SECTION = "section[data-space-section], section[data-space-top]";
  const endDrop = (e: DragEvent<HTMLElement>): { dir: string; after: boolean } | null => {
    if (!draggingSpace || !e.dataTransfer.types.includes(SPACE_DRAG) || (e.target as Element).closest(SPACE_SECTION)) return null;
    const first = e.currentTarget.querySelector(SPACE_SECTION);
    const top = listedSpaces[0]?.workspaceDir;
    const bottom = listedSpaces.at(-1)?.workspaceDir;
    if (!top || !bottom) return null;
    return first && e.clientY < first.getBoundingClientRect().top ? { dir: top, after: false } : { dir: bottom, after: true };
  };
  const spaceEndDrop = {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      const to = endDrop(e);
      if (!to) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (spaceDrop?.dir !== to.dir || spaceDrop.after !== to.after) setSpaceDrop(to);
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      const to = endDrop(e);
      if (!to || !draggingSpace) return;
      e.preventDefault();
      moveSpace(draggingSpace, to.dir, to.after);
      setSpaceDrop(null);
      setDraggingSpace(null);
    },
  };
  // A space's head picks the whole space up.
  const spaceHeadDrag = (dir: string) => ({
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      e.dataTransfer.setData(SPACE_DRAG, dir);
      e.dataTransfer.effectAllowed = "move";
      setDraggingSpace(dir);
    },
    onDragEnd: () => (setDraggingSpace(null), setSpaceDrop(null)),
  });
  const withHome = useMemo(() => (home ? [...spaces, home] : spaces), [spaces, home]);
  const data = useSpaceData(withHome, showsTeam);
  // Each space folds on its own; a folded one keeps its head and what waits there.
  const [foldedSpaces, setFoldedSpaces] = useState<ReadonlySet<string>>(() => new Set(keptList(SPACES_FOLDED)));
  const setSpaceFolded = useCallback(
    (dir: string, fold: boolean) =>
      setFoldedSpaces((was) => {
        if (was.has(dir) === fold) return was;
        const next = new Set(was);
        if (fold) next.add(dir);
        else next.delete(dir);
        localStorage.setItem(SPACES_FOLDED, JSON.stringify([...next]));
        return next;
      }),
    [],
  );
  // Folds or opens every space at once, from the list's right-click; opening them all leaves space focus too.
  const foldAll = (fold: boolean) => {
    const next = fold ? new Set(spaces.map((s) => s.workspaceDir)) : new Set<string>();
    localStorage.setItem(SPACES_FOLDED, JSON.stringify([...next]));
    setFoldedSpaces(next);
    if (!fold) setFocus(null);
  };
  // Space focus on [dir]: it alone in the list, opened out and on screen, every space a chip in the strip under the Archive.
  const onlySpace = (dir: string) => {
    setFocus(dir);
    enter(dir);
  };
  // Leaves space focus: every space back in the list, in its order and with its fold as it was.
  const leaveFocus = () => setFocus(null);
  const [listMenuAt, setListMenuAt] = useState<{ x: number; y: number } | null>(null);
  // The spaces whose thread lists are opened out past their first few.
  const [expandedSpaces, setExpandedSpaces] = useState<ReadonlySet<string>>(() => new Set(keptList(SPACES_EXPANDED)));
  const expandSpace = (dir: string, open: boolean) =>
    setExpandedSpaces((was) => {
      const next = new Set(was);
      if (open) next.add(dir);
      else next.delete(dir);
      localStorage.setItem(SPACES_EXPANDED, JSON.stringify([...next]));
      return next;
    });
  const capOf = (dir: string | undefined) => (dir !== undefined && expandedSpaces.has(dir) ? Infinity : SPACE_THREADS_SHOWN);
  const [threadsFolded, setThreadsFolded] = useState<ReadonlySet<string>>(() => new Set(keptList(THREADS_FOLDED)));
  const foldThreads = (dir: string, fold?: boolean) =>
    setThreadsFolded((was) => {
      if (fold !== undefined && was.has(dir) === fold) return was;
      const next = new Set(was);
      if (!next.delete(dir)) next.add(dir);
      localStorage.setItem(THREADS_FOLDED, JSON.stringify([...next]));
      return next;
    });
  // The operator's own groups of threads (tgrp1), each space's from the engine; none until one is made.
  const canGroup = useStore(hasThreadGroups);
  const allGroups = useStore((s) => s.threadGroups);
  const groupsOf = (dir: string | undefined): ThreadGroup[] => (canGroup && dir !== undefined ? (allGroups[dir] ?? NO_GROUPS) : NO_GROUPS);
  // The space a new group's name is being typed in, where its bar will stand.
  const [naming, setNaming] = useState<string | null>(null);
  // New thread makes an empty one at once and opens it on what to work on; in a group's menu, in that group.
  const startNew = (dir: string, groupId?: string) => {
    enter(dir);
    foldThreads(dir, false);
    void startEmptyThread(dir, groupId);
  };
  // New group opens the space and its threads, and asks for the name in place.
  const startNewGroup = (dir: string) => {
    enter(dir);
    foldThreads(dir, false);
    setNaming(dir);
  };
  const [foldedGroups, setFoldedGroups] = useState<ReadonlySet<string>>(() => new Set(keptList(GROUPS_FOLDED)));
  const foldGroup = (id: string) =>
    setFoldedGroups((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      localStorage.setItem(GROUPS_FOLDED, JSON.stringify([...next]));
      return next;
    });
  // The group whose bar is being dragged, and the group it would land beside.
  const [draggingGroup, setDraggingGroup] = useState<{ dir: string; id: string } | null>(null);
  const [groupDrop, setGroupDrop] = useState<{ id: string; after: boolean } | null>(null);
  // The group whose threads Archive all threads asks about.
  const [archivingGroup, setArchivingGroup] = useState<{ dir: string; name: string; threads: ThreadRecord[] } | null>(null);
  // A space's own threads under their Threads bar: how many, what waits there, and the rows while open.
  const threadsFold = (section: (typeof sections)[number], children: ReactNode) => {
    const dir = section.space.workspaceDir;
    const own = section.rows.filter((row): row is MateThread => row.kind === "thread" && !row.by);
    if (own.length === 0) return children;
    return (
      <TeamFold
        of="threads"
        open={!threadsFolded.has(dir)}
        count={own.length}
        waiting={waitCount(own)}
        onToggle={() => foldThreads(dir)}
        add={{ title: l10n.spaceMenu.newThread, run: () => startNew(dir) }}
        menu={[
          <MenuItem key="new" icon={<SquarePen size={14} />} data-action="threads-new-thread" onClick={() => startNew(dir)}>
            {l10n.spaceMenu.newThread}
          </MenuItem>,
          canGroup && (
            <MenuItem key="group" icon={<LayoutList size={14} />} data-action="threads-new-group" onClick={() => startNewGroup(dir)}>
              {l10n.threadGroup.newGroup}
            </MenuItem>
          ),
          <MenuItem key="fold" icon={threadsFolded.has(dir) ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />} data-action="threads-fold-toggle" onClick={() => foldThreads(dir)}>
            {threadsFolded.has(dir) ? l10n.threadsUnfold : l10n.threadsFold}
          </MenuItem>,
        ]}
      >
        {children}
      </TeamFold>
    );
  };
  // Each space's Bots bar folds alone, kept by space folder.
  const [teamFolded, setTeamFolded] = useState<ReadonlySet<string>>(() => new Set(keptList(TEAM_FOLDED)));
  const saveTeamFolded = (dir: string, next: boolean) =>
    setTeamFolded((was) => {
      if (was.has(dir) === next) return was;
      const kept = new Set(was);
      if (next) kept.add(dir);
      else kept.delete(dir);
      localStorage.setItem(TEAM_FOLDED, JSON.stringify([...kept]));
      return kept;
    });
  // The bots whose threads are folded away under their row.
  const [foldedMates, setFoldedMates] = useState<ReadonlySet<string>>(() => new Set(keptList(MATES_FOLDED)));
  const setMateFolded = (id: string, fold: boolean) =>
    setFoldedMates((was) => {
      if (was.has(id) === fold) return was;
      const next = new Set(was);
      if (fold) next.add(id);
      else next.delete(id);
      localStorage.setItem(MATES_FOLDED, JSON.stringify([...next]));
      return next;
    });
  const foldMate = (id: string) => setMateFolded(id, !foldedMates.has(id));
  // The thread row being dragged, which opens the places it can be let go.
  const [dragging, setDragging] = useState<string | null>(null);
  // Any thread row being dragged, from whichever space, for the moves onto another space's head (home1).
  const canMove = useStore(hasThreadsHome);
  const [moving, setMoving] = useState<MoveDrag | null>(null);
  const onMoveDrag = canMove ? setMoving : undefined;
  // Why the dragged thread cannot move, or null: the same rule its menu's Move to project says.
  const refusal = useMemo(() => {
    if (!moving) return null;
    const siblings = data.get(moving.workspaceDir)?.threads ?? [];
    const thread = siblings.find((t) => t.id === moving.threadId);
    return thread ? whyNotMovable(thread, siblings) : null;
  }, [moving, data]);
  const moveTo = (to: string) => (drag: MoveDrag) => (setMoving(null), void moveThreadToProject(drag.threadId, drag.workspaceDir, to));
  // A whole project, head and rows, takes a thread from anywhere else; the space's own rows still pin on its head.
  const moveDrop = (space: Workspace, whole: ReactNode) =>
    canMove ? (
      <MoveDrop to={space.workspaceDir} name={space.label} moving={moving} refusal={refusal} onMove={moveTo(space.workspaceDir)}>
        {whole}
      </MoveDrop>
    ) : (
      whole
    );
  const [threadsSectionFolded, setThreadsSectionFolded] = useState(() => localStorage.getItem(THREADS_SECTION_FOLDED) === "1");
  const foldThreadsSection = () =>
    setThreadsSectionFolded((was) => {
      if (was) localStorage.removeItem(THREADS_SECTION_FOLDED);
      else localStorage.setItem(THREADS_SECTION_FOLDED, "1");
      return !was;
    });
  // The teammate row being dragged, and the teammate it would land beside.
  const [draggingMate, setDraggingMate] = useState<string | null>(null);
  const [mateDrop, setMateDrop] = useState<{
    id: string;
    after: boolean;
  } | null>(null);
  // The threads a close-all asks about: the Archive's, or the marked rows.
  const [closing, setClosing] = useState<ThreadRecord[] | null>(null);
  const [choice, setChoice] = useState<RepoChoice | null>(null);
  const [removing, setRemoving] = useState<Workspace | null>(null);
  // The space Clean up space asks about; any space, not only the open one.
  const [cleaning, setCleaning] = useState<Workspace | null>(null);
  const engineUp = useStore((s) => s.status?.state === "ready");

  const { top, subThreads } = useMemo(() => nestThreads(threads), [threads]);
  const archived = useMemo(() => archivedThreads(top), [top]);
  const onScreenDir = workspace?.workspaceDir;

  // Every space's rows, for the open one's list and the others' waiting counts.
  const sections = useMemo(
    () =>
      spaces.map((space) => {
        const { threads: list, team, stateOf } = data.get(space.workspaceDir)!;
        return {
          space,
          onScreen: space.workspaceDir === onScreenDir,
          rows: spaceRows(list, team, stateOf),
          stateOf,
        };
      }),
    [spaces, data, onScreenDir],
  );
  // The Threads section's rows: the home's threads, newest and busiest first as any space's are; no team.
  const homeDir = home?.workspaceDir;
  const homeOnScreen = homeDir !== undefined && homeDir === onScreenDir;
  const homeRows = useMemo(() => {
    const homeData = homeDir ? data.get(homeDir) : undefined;
    return homeData ? spaceRows(homeData.threads, [], homeData.stateOf).filter((row): row is MateThread => row.kind === "thread") : [];
  }, [homeDir, data]);
  const here = sections.find((s) => s.onScreen);
  const folded = onScreenDir !== undefined && foldedSpaces.has(onScreenDir);
  // Folded, only a space's Bots bar is left.
  const teamOpen = (section: (typeof sections)[number]) => !teamFolded.has(section.space.workspaceDir);
  // The open space's thread rows (a bot's threads are never among them: they ride under the bot); each draws its sub-threads under it at any depth, its roll-up counting them.
  const matching = useMemo(() => (here?.rows ?? []).filter((row): row is MateThread => row.kind === "thread" && passes(row, "all")), [here]);
  // Its first few as every space shows them (spaceShown).
  const openThread = view === "thread" ? (threadId ?? undefined) : undefined;
  const hereCap = capOf(onScreenDir);
  // With groups of its own: the pinned rows, each group, then the ungrouped rest, which alone the cap applies to.
  const hereGroups = groupsOf(onScreenDir);
  const hereLaid = useMemo(() => groupedRows(matching, hereGroups), [matching, hereGroups]);
  const hereLoose = hereLaid ? hereLaid.rest : matching;
  const { shown, more: hereMore } = useMemo(() => spaceShown(hereLoose, hereCap, openThread), [hereLoose, hereCap, openThread]);

  // The open space's rows in the order drawn, so a Shift range reads the screen.
  useEffect(() => {
    const order: string[] = [];
    const above = hereLaid ? [...hereLaid.pinned, ...hereLaid.groups.filter((g) => !foldedGroups.has(g.group.id)).flatMap((g) => g.rows)] : [];
    if (!folded) for (const row of [...above, ...shown]) order.push(...rowThreadIds(row));
    if (showArchived) archived.forEach((t) => order.push(t.id, ...subtreeOf(t.id, subThreads).map((s) => s.id)));
    setDrawnOrder(order);
  }, [shown, hereLaid, foldedGroups, folded, archived, subThreads, showArchived]);
  // Delete or Backspace closes the marked rows behind one confirmation; Escape drops the marks.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
      if (e.key === "Escape") return clearMarks();
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const ids = markedIds();
      if (ids.length === 0) return;
      e.preventDefault();
      setClosing(threads.filter((t) => ids.includes(t.id)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [threads]);

  const isCurrentThread = (id: string) => view === "thread" && id === threadId;
  const isCurrentMate = (id: string) => view === "team" && id === teammateId;
  const dragged = threads.find((t) => t.id === dragging);
  const pinnable = canPin && dragged !== undefined && !dragged.pinned && !dragged.archivedAt;
  const quietly = (work: Promise<unknown>) => void work.catch(() => undefined);
  // Let go on its space's head, a thread is pinned: the gesture the Pinned heading used to take.
  const dropOnHead = (id: string) => (setDragging(null), quietly(pinThread(id, true)));
  const dropOnArchive = (id: string) => (setDragging(null), quietly(archiveThread(id, true)));
  // The group the dragged thread is in, if any; let go on the list, it leaves it.
  const draggedGroup = dragging !== null ? groupOf(hereGroups, dragging) : undefined;
  // A thread a group takes: one of the open space's own top-level rows (not a bot's, not a sub-thread, not archived).
  const groupable = canGroup && dragging !== null && matching.some((row) => row.thread.id === dragging);
  const dropOnList = (id: string) => {
    const thread = threads.find((t) => t.id === id);
    setDragging(null);
    if (thread?.archivedAt) quietly(archiveThread(id, false));
    else if (onScreenDir && groupOf(hereGroups, id)) quietly(setThreadGroup(onScreenDir, id, null));
    else if (thread?.pinned) quietly(pinThread(id, false));
  };
  const dropOnGroup = (groupId: string, id: string) => {
    setDragging(null);
    if (onScreenDir && movesInto(hereGroups, id, groupId)) quietly(setThreadGroup(onScreenDir, id, groupId));
  };

  // Whatever is started or opened in a space shows under its head, so the space opens unfolded where it stands.
  // [then] runs once the space is selected, for a switch clears the hub's project.
  const enter = useCallback(
    (dir: string, then?: () => void) => {
      setSpaceFolded(dir, false);
      selectWorkspace(dir);
      then?.();
    },
    [setSpaceFolded],
  );
  // The digits follow the list as drawn, so in space focus they skip the hidden spaces.
  useSpaceShortcuts(listedSpaces, mac, enter);
  // In space focus, Cmd+Left / Cmd+Right (Ctrl off macOS) move it along the strip; a text field keeps them for its caret.
  useEffect(() => {
    if (focus === null) return;
    const onKey = (event: KeyboardEvent) => {
      const held = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!held || event.altKey || event.shiftKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      if ((event.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='dialog']")) return;
      const next = focusStepped(focus, spaceDirs, event.key === "ArrowRight" ? 1 : -1);
      if (next === null || next === focus) return;
      event.preventDefault();
      setFocus(next);
      enter(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus, spaceDirs, mac, enter, setFocus]);
  const actionsFor = (space: Workspace): SpaceActions => {
    const dir = space.workspaceDir;
    const root = space.root;
    // Only the space on screen has a thread open; the close runs there, so another space is opened first.
    const rows = sections.find((s) => s.space.workspaceDir === dir)?.rows ?? [];
    const idle = idleThreads(rows, {
      current: dir === onScreenDir && view === "thread" ? (threadId ?? undefined) : undefined,
    });
    return {
      closeIdle: {
        count: idle.length,
        run: () => enter(dir, () => setClosing(idle)),
      },
      open: () => (enter(dir), showView("projects")),
      fold: () => setSpaceFolded(dir, !foldedSpaces.has(dir)),
      only: spaces.length > 1 ? (focus === dir ? { on: true, run: leaveFocus } : { on: false, run: () => onlySpace(dir) }) : undefined,
      newThread: () => startNew(dir),
      newGroup: canGroup ? () => startNewGroup(dir) : undefined,
      newTeammate: canWriteTeam && showsTeam ? () => (enter(dir), newTeammate()) : undefined,
      repos: space.folders,
      newThreadOn: (folder) => (enter(dir), newThread([folder])),
      showRepo: deckReadable ? (folder, surface) => enter(dir, () => (showView("projects"), showHubProject(folder, surface))) : undefined,
      chooseRepos: root ? () => void chooseReposChoice(space).then(setChoice) : undefined,
      changeRoot: () => void changeRootChoice(space).then((c) => c && setChoice(c)),
      reveal: root ? () => openFolder(root) : undefined,
      copyRoot: root ? () => void navigator.clipboard.writeText(root).catch(() => undefined) : undefined,
      settings: () => showWorkspaceSettings(dir),
      remove: () => setRemoving(space),
      cleanUp: engineUp ? () => setCleaning(space) : undefined,
      sharing:
        canShare && !space.mirroredFrom && dir in spaceSharing
          ? { value: spaceSharing[dir] ?? null, shown: shownOnReady(dir, spaceSharing[dir] ?? null), set: (next) => void setSpaceSharing(dir, next).catch(() => undefined) }
          : undefined,
    };
  };

  // What waits on the operator in a space: its teammates, and its threads that wait or have a sub-thread (at any depth) that does.
  const waitingIn = ({ rows }: (typeof sections)[number]) => rows.filter((row) => (row.kind === "teammate" ? mateWaits(row.mate) : waits(row)));
  // How many things wait in a space: each teammate, and each thread and sub-thread on its own (spaceWaitCount).
  const waitCount = spaceWaitCount;
  // Space focus's strip: every space, each with what waits there as its head would count it folded.
  const focusRows = spaces.map((space) => {
    const section = sections.find((s) => s.space.workspaceDir === space.workspaceDir);
    return { workspace: space, waiting: section ? spaceWaitCount(section.rows) : 0, working: workingDirs.includes(space.workspaceDir), actions: actionsFor(space) };
  });

  // A coordinator carries its group's roll-up as primitives, so its memoised row redraws only when they change.
  // Another space's row opens that space first ([dir], not on screen); its details come from that space's last read.
  // A task's attempts (try1) fold into one row, each drawn as its own thread row with its sub-threads once open.
  // Only the space on screen's: another space's task opens that space first, as its rows do.
  const threadRow = (row: MateThread, dir?: string) =>
    row.attempts && !dir ? (
      <AttemptFold
        row={row}
        current={view === "thread" ? (threadId ?? undefined) : undefined}
        attempt={(a) => (
          <>
            {plainThreadRow(a, undefined, true)}
            <SubThreads parent={a.thread.id} subs={a.subs} />
          </>
        )}
      />
    ) : (
      plainThreadRow(row, dir)
    );
  const plainThreadRow = (row: AttemptRow, dir?: string, asAttempt = false) => (
    <ThreadRow
      thread={row.thread}
      current={!dir && isCurrentThread(row.thread.id)}
      live={threadRows[row.thread.id]?.working ?? false}
      onDrag={setDragging}
      onMoveDrag={onMoveDrag}
      workspaceDir={dir}
      onScreen={!dir}
      groupSize={row.rollup.total}
      groupWorking={row.rollup.working}
      groupNeedsYou={row.rollup.needsYou}
      asAttempt={asAttempt}
    />
  );
  // Each space's teammates, above its threads.
  const matesOf = (section: (typeof sections)[number]) => section.rows.flatMap((row) => (row.kind === "teammate" ? [row.mate] : []));
  const mates = here ? matesOf(here) : [];
  // The threads each teammate started, by space, drawn under it.
  const mateThreadsBy = useMemo(() => new Map(sections.map((s) => [s.space.workspaceDir, threadsByMate(s.rows)])), [sections]);
  // A bot's right-click closes the idle threads it started, each with its whole subtree; on screen only, where the close runs.
  const closeIdleOf = (mateId: string) => {
    const idle = idleThreads(here?.rows ?? [], {
      by: mateId,
      current: view === "thread" ? (threadId ?? undefined) : undefined,
    });
    return { count: idle.length, run: () => setClosing(idle) };
  };
  // Any space's team: its bots, each with the threads it started under it. Only the one on screen reorders and closes idle threads.
  const teamOf = (section: (typeof sections)[number]) => {
    const dir = section.space.workspaceDir;
    const sectionMates = matesOf(section);
    const mateThreads = mateThreadsBy.get(dir) ?? new Map<string, MateThread[]>();
    if (sectionMates.length === 0) return null;
    // A teammate needs you, or one of the threads it started (or a sub-thread under one) does.
    const mateNeedsYou = (mate: Teammate) => mateWaits(mate) || (mateThreads.get(mate.id) ?? []).some(waits);
    return (
      <div data-space-team={section.space.name}>
        <TeamFold
          open={teamOpen(section)}
          count={sectionMates.length}
          waiting={sectionMates.filter(mateNeedsYou).length}
          onToggle={() => saveTeamFolded(dir, teamOpen(section))}
          add={canWriteTeam && showsTeam ? { title: l10n.spaceMenu.newTeammate, run: () => (enter(dir), newTeammate()) } : undefined}
          menu={[
            canWriteTeam && showsTeam && (
              <MenuItem key="new" icon={<UserPlus size={14} />} data-action="team-new-teammate" onClick={() => (enter(dir), newTeammate())}>
                {l10n.spaceMenu.newTeammate}
              </MenuItem>
            ),
            <MenuItem
              key="fold"
              icon={teamOpen(section) ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
              data-action="team-fold-toggle"
              onClick={() => saveTeamFolded(dir, teamOpen(section))}
            >
              {teamOpen(section) ? l10n.teamFold : l10n.teamUnfold}
            </MenuItem>,
          ]}
        >
          {sectionMates.map((mate) => mateSlot(section, mate, sectionMates, mateThreads))}
        </TeamFold>
      </div>
    );
  };
  const mateSlot = (section: (typeof sections)[number], mate: Teammate, sectionMates: Teammate[], mateThreads: Map<string, MateThread[]>) => {
    const dir = section.space.workspaceDir;
    const onScreen = section.onScreen;
    const started = mateThreads.get(mate.id) ?? [];
    return (
      <div
        key={mate.id}
        className={styles.mateSlot}
        data-drop={onScreen && mateDrop?.id === mate.id && draggingMate !== mate.id ? (mateDrop.after ? "after" : "before") : undefined}
        onDragOver={(e) => {
          if (!onScreen || !draggingMate) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const box = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > box.top + box.height / 2;
          if (mateDrop?.id !== mate.id || mateDrop.after !== after) setMateDrop({ id: mate.id, after });
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setMateDrop(null)}
        onDrop={(e) => {
          if (!onScreen || !draggingMate) return;
          e.preventDefault();
          const ids = sectionMates.map((m) => m.id);
          const next = reordered(ids, draggingMate, mate.id, mateDrop?.after ?? false);
          setMateDrop(null);
          if (next.some((id, i) => id !== ids[i])) quietly(orderTeam(next));
        }}
      >
        <div className={styles.mateHead}>
          <TeammateRow
            mate={mate}
            current={onScreen && isCurrentMate(mate.id)}
            foldable={started.length > 0}
            workspaceDir={onScreen ? undefined : dir}
            closeIdle={onScreen ? closeIdleOf(mate.id) : undefined}
            onDrag={
              onScreen
                ? (id) => {
                    setDraggingMate(id);
                    if (!id) setMateDrop(null);
                  }
                : undefined
            }
          />
          {started.length > 0 && (
            <button
              className={styles.mateFold}
              aria-expanded={!foldedMates.has(mate.id)}
              aria-label={foldedMates.has(mate.id) ? l10n.mateThreadsShow(mate.name) : l10n.mateThreadsHide(mate.name)}
              title={foldedMates.has(mate.id) ? l10n.mateThreadsShow(mate.name) : l10n.mateThreadsHide(mate.name)}
              data-action="fold-mate-threads"
              onClick={() => foldMate(mate.id)}
            >
              {foldedMates.has(mate.id) && <span className={styles.mateFoldCount}>{started.length}</span>}
              <ChevronDown size={14} />
            </button>
          )}
        </div>
        {/* Folded, the threads that wait on the operator still show. */}
        <MateThreads mateId={mate.id} rows={started} folded={foldedMates.has(mate.id)} workspaceDir={onScreen ? undefined : dir} />
      </div>
    );
  };
  const team = here && teamOf(here);
  // Under a space's threads: how many more there are past its first few, which opens the list out; opened out, Show less.
  const moreLine = (dir: string, more: number, total: number) => {
    const open = expandedSpaces.has(dir);
    if (open ? total <= SPACE_THREADS_SHOWN : more === 0) return null;
    return (
      <button className={styles.more} aria-expanded={open} data-action={open ? "space-threads-less" : "space-threads-more"} onClick={() => expandSpace(dir, !open)}>
        {open ? l10n.spaceThreadsLess : l10n.spaceThreadsMore(more)}
      </button>
    );
  };
  // A bot opened from a folded space's head: the space, its team and the bot's own threads open out where it lands.
  const openOutTo = (dir: string, mateId: string) => () => {
    setSpaceFolded(dir, false);
    saveTeamFolded(dir, false);
    setMateFolded(mateId, false);
  };
  const threadCount = here ? here.rows.length - mates.length : 0;
  // A thread row with its sub-threads under it; [dir] for another space's, as threadRow takes it.
  const rowWithSubs = (row: MateThread, dir?: string) => (
    <Fragment key={row.thread.id}>
      {threadRow(row, dir)}
      {dir ? <SubThreads parent={row.thread.id} subs={row.subs} workspaceDir={dir} onScreen={false} /> : <SubThreads parent={row.thread.id} subs={row.subs} />}
    </Fragment>
  );
  // A group's bar, dragged among its space's groups: it lands before or after the group it is let go on.
  const groupReorder = (dir: string, group: ThreadGroup, groups: ThreadGroup[]): GroupReorder => {
    const ours = (e: DragEvent<HTMLElement>) => draggingGroup?.dir === dir && e.dataTransfer.types.includes(GROUP_DRAG);
    return {
      drop: draggingGroup?.dir === dir && draggingGroup.id !== group.id && groupDrop?.id === group.id ? (groupDrop.after ? "after" : "before") : undefined,
      onDragStart: (e) => {
        e.stopPropagation();
        e.dataTransfer.setData(GROUP_DRAG, group.id);
        e.dataTransfer.effectAllowed = "move";
        setDraggingGroup({ dir, id: group.id });
      },
      onDragEnd: () => (setDraggingGroup(null), setGroupDrop(null)),
      onDragOver: (e) => {
        if (!ours(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        const box = e.currentTarget.getBoundingClientRect();
        const after = e.clientY > box.top + box.height / 2;
        if (groupDrop?.id !== group.id || groupDrop.after !== after) setGroupDrop({ id: group.id, after });
      },
      onDragLeave: (e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setGroupDrop(null),
      onDrop: (e) => {
        if (!ours(e) || !draggingGroup) return;
        e.preventDefault();
        e.stopPropagation();
        const to = groupDropIndex(groups, draggingGroup.id, group.id, groupDrop?.after ?? false);
        setGroupDrop(null);
        setDraggingGroup(null);
        if (to !== null) quietly(moveThreadGroup(dir, draggingGroup.id, to));
      },
    };
  };
  // One of a space's groups: its bar, and open, its rows. Only the space on screen's rows drag into it.
  const groupFold = (dir: string, onScreen: boolean, section: GroupSection, groups: ThreadGroup[]) => {
    const id = section.group.id;
    const up = groupStep(groups, id, -1);
    const down = groupStep(groups, id, 1);
    return (
      <GroupFold
        key={id}
        group={section.group}
        count={section.rows.length}
        working={section.working}
        waiting={section.waiting}
        open={!foldedGroups.has(id)}
        onToggle={() => foldGroup(id)}
        onNewThread={() => startNew(dir, id)}
        threadDrag={onScreen ? { active: groupable, moves: groupable && dragging !== null && movesInto(groups, dragging, id), onDrop: (thread) => dropOnGroup(id, thread) } : undefined}
        reorder={groupReorder(dir, section.group, groups)}
        onRename={(name) => quietly(renameThreadGroup(dir, id, name))}
        onDelete={() => quietly(deleteThreadGroup(dir, id))}
        onArchiveAll={section.rows.length > 0 ? () => setArchivingGroup({ dir, name: section.group.name, threads: section.rows.map((r) => r.thread) }) : undefined}
        onMoveUp={up === null ? undefined : () => quietly(moveThreadGroup(dir, id, up))}
        onMoveDown={down === null ? undefined : () => quietly(moveThreadGroup(dir, id, down))}
      >
        {section.rows.map((row) => rowWithSubs(row, onScreen ? undefined : dir))}
      </GroupFold>
    );
  };
  // New group's name, typed where its bar will stand: under the groups there are, else at the top of the threads.
  const nameField = (dir: string) =>
    naming === dir && (
      <GroupNameField
        key="naming"
        onDone={(name) => {
          setNaming(null);
          if (name) void createThreadGroup(dir, name);
        }}
      />
    );
  // With groups: the pinned rows, each group, a new one's name field, and while a grouped thread is dragged the
  // place that takes it out of its group. The ungrouped rest follows, as the list always drew it.
  const groupedHead = (dir: string, onScreen: boolean, laid: GroupedRows | null) =>
    laid ? (
      <>
        {laid.pinned.map((row) => rowWithSubs(row, onScreen ? undefined : dir))}
        <div className={styles.groups} data-thread-groups>
          {laid.groups.map((section) => groupFold(dir, onScreen, section, laid.groups.map((g) => g.group)))}
          {nameField(dir)}
        </div>
        {onScreen && draggedGroup && (
          <DropZone zone="ungroup" active onDrop={dropOnList} tint className={styles.ungroup}>
            <div className={styles.ungroupLabel}>{l10n.threadGroup.dropToList}</div>
          </DropZone>
        )}
      </>
    ) : (
      nameField(dir)
    );
  // The open space's threads, as the Thread rows settings lay them out.
  const body = here && (
    <div className={styles.spaceBody} data-space-section={here.space.name}>
      {threadsError && <Note>{threadsError}</Note>}
      {threadCount === 0 && !threadsError && <div className={styles.noThreads}>{l10n.spaceNoThreads}</div>}
      {groupedHead(here.space.workspaceDir, true, hereLaid)}
      {shown.map((row) => (
        <Fragment key={row.thread.id}>
          {threadRow(row)}
          <SubThreads parent={row.thread.id} subs={row.subs} />
        </Fragment>
      ))}
      {moreLine(here.space.workspaceDir, hereMore, hereLoose.length)}
    </div>
  );
  // A thread that can be archived is being dragged: the Archive's bar shows to take it.
  const archivable = dragged !== undefined && !dragged.archivedAt;
  // The space on screen: its head (held at the top while its rows scroll), and open, its teammates and threads.
  // A space's mod pages (Issues, Pipelines…), first under its head: each opens on that space, so another space's opens it first.
  const pagesOf = (section: (typeof sections)[number]) => (
    <div className={styles.spacePages} data-space-pages={section.space.name}>
      <PluginNavRows
        space={section.space.name}
        spaceDir={section.space.workspaceDir}
        onScreen={section.onScreen}
        onOpen={section.onScreen ? undefined : (target) => enter(section.space.workspaceDir, () => showView(target))}
      />
    </div>
  );
  const currentSpace = (section: (typeof sections)[number]) => (
    <section key={section.space.workspaceDir} className={styles.space} data-space-top={section.space.name} aria-current="true" {...spaceDragProps(section.space.workspaceDir)}>
      {moveDrop(
        section.space,
        <>
          <DropZone zone="pin-on-head" active={pinnable} onDrop={dropOnHead} tint className={styles.stickyHead}>
            <div {...spaceHeadDrag(section.space.workspaceDir)}>{headOf(section, folded ? waitCount(waitingIn(section)) : 0)}</div>
          </DropZone>
          {!folded && (
            <div className={styles.spaceInner}>
              {pagesOf(section)}
              {team}
              {threadsFold(section, body)}
            </div>
          )}
        </>,
      )}
    </section>
  );
  // Another space, drawn as the one on screen is: open, its team with each bot's threads, then every thread with its
  // sub-threads and details. Folded, only what waits there.
  const otherSpace = (section: (typeof sections)[number]) => {
    const dir = section.space.workspaceDir;
    const spaceFolded = foldedSpaces.has(dir);
    const waitingRows = waitingIn(section);
    const own = section.rows.filter((row): row is MateThread => row.kind === "thread" && !row.by);
    const laid = groupedRows(own, groupsOf(dir));
    const loose = laid ? laid.rest : own;
    const { shown: ownShown, more } = spaceShown(loose, capOf(dir));
    const whole = (
      <>
        <div className={styles.stickyHead} {...spaceHeadDrag(dir)}>
          {headOf(section, waitCount(waitingRows))}
        </div>
        {spaceFolded ? (
          waitingRows.length > 0 && (
            <div className={styles.spaceInner}>
              {waitingRows.map((row) =>
                row.kind === "teammate" ? (
                  <SpaceTeammateRow key={rowId(row)} workspaceDir={dir} onScreen={false} mate={row.mate} current={false} onOpen={openOutTo(dir, row.mate.id)} />
                ) : (
                  <Fragment key={rowId(row)}>
                    {threadRow(row, dir)}
                    <SubThreads parent={row.thread.id} subs={waitingOnly(row.subs)} workspaceDir={dir} onScreen={false} />
                  </Fragment>
                ),
              )}
            </div>
          )
        ) : (
          <div className={styles.spaceInner}>
            {pagesOf(section)}
            {teamOf(section)}
            {threadsFold(
              section,
              <div className={styles.spaceBody}>
                {own.length === 0 && <div className={styles.noThreads}>{l10n.spaceNoThreads}</div>}
                {groupedHead(dir, false, laid)}
                {ownShown.map((row) => (
                  <Fragment key={row.thread.id}>
                    {threadRow(row, dir)}
                    <SubThreads parent={row.thread.id} subs={row.subs} workspaceDir={dir} onScreen={false} />
                  </Fragment>
                ))}
                {moreLine(dir, more, loose.length)}
              </div>,
            )}
          </div>
        )}
      </>
    );
    return (
      <section key={dir} className={styles.space} data-space-section={section.space.name} {...spaceDragProps(dir)}>
        {moveDrop(section.space, whole)}
      </section>
    );
  };
  const headOf = (section: (typeof sections)[number], waits: number) => (
    <SpaceHead
      workspace={section.space}
      current={section.onScreen}
      working={workingDirs.includes(section.space.workspaceDir)}
      folded={foldedSpaces.has(section.space.workspaceDir)}
      waiting={waits}
      actions={actionsFor(section.space)}
    />
  );

  return (
    <Panel as="aside" className={styles.sidebar} data-density={density}>
      <SidebarTop />
      <div className={styles.card}>

      {/* Plugin pages sit under each space; with no space yet (threads with no project only), they are left up here. */}
      {spaces.length === 0 && (
        <div className={styles.pages} data-pages="no-space">
          <PluginNavRows />
        </div>
      )}

      {/* Every space in one scroll, in name order, each head held at the top while its rows pass under it; then the plugins.
          Let go on the list, a pinned thread is unpinned and an archived one comes back. A right-click where no row
          takes it offers a new space, and folding or opening every space. */}
      <div className={styles.listArea} onContextMenu={(e) => !e.defaultPrevented && (e.preventDefault(), setListMenuAt({ x: e.clientX, y: e.clientY }))} {...spaceEndDrop}>
        <DropZone zone="list" active={dragged !== undefined && Boolean(dragged.pinned || dragged.archivedAt || draggedGroup)} onDrop={dropOnList} className={styles.scroll}>
          {/* Threads with no project (home1), above every project, as a chat app lists its chats. */}
          {canMove && (
            <ThreadsSection
              homeDir={homeDir}
              count={homeRows.length}
              waiting={spaceWaitCount(homeRows)}
              open={!threadsSectionFolded}
              onToggle={foldThreadsSection}
              onNew={() => {
                if (threadsSectionFolded) foldThreadsSection();
                void startProjectlessThread();
              }}
              moving={moving}
              refusal={refusal}
              onMove={(drag) => (setMoving(null), void moveThreadToThreads(drag.threadId, drag.workspaceDir))}
            >
              {homeRows.map((row) => rowWithSubs(row, homeOnScreen ? undefined : homeDir))}
            </ThreadsSection>
          )}
          <div data-list="all-spaces" data-space-focus={focus === null ? undefined : focus}>
            {sections.filter((section) => listedSpaces.includes(section.space)).map((section) => (section.onScreen ? currentSpace(section) : otherSpace(section)))}
          </div>
          {sidebarPlugins > 0 && <SidebarPlugins />}
        </DropZone>
      </div>
      {listMenuAt && (
        <ContextMenu at={listMenuAt} onClose={() => setListMenuAt(null)} data-panel="space-list-menu">
          <MenuItem icon={<FolderPlus size={14} />} data-action="new-space" onClick={() => openPalette("newSpace")}>
            {l10n.spaceListMenu.newSpace}
          </MenuItem>
          {spaces.length > 0 && <MenuSeparator />}
          {spaces.length > 0 && (
            <MenuItem icon={<ChevronsDownUp size={14} />} data-action="fold-all-spaces" onClick={() => foldAll(true)}>
              {l10n.spaceListMenu.foldAll}
            </MenuItem>
          )}
          {spaces.length > 0 && (
            <MenuItem icon={<ChevronsUpDown size={14} />} data-action="unfold-all-spaces" onClick={() => foldAll(false)}>
              {l10n.spaceListMenu.unfoldAll}
            </MenuItem>
          )}
          {focus !== null && (
            <MenuItem icon={<ChevronsUpDown size={14} />} data-action="leave-space-focus" onClick={leaveFocus}>
              {l10n.spaceFocus.leave}
            </MenuItem>
          )}
        </ContextMenu>
      )}

      {/* The Archive, apart from the spaces: its own fold, and where a dragged thread goes to be archived. */}
      <ArchiveFold threads={archived} dragging={archivable} onDrop={dropOnArchive} onCloseAll={() => setClosing(archived)} subThreads={subThreads} onDrag={setDragging} />

      {/* Space focus's strip: every space as a chip, at the foot under the Archive. */}
      {focus !== null && <SpaceFocusFold spaces={focusRows} focus={focus} onFocus={onlySpace} onLeave={leaveFocus} />}

      {closing && closing.length > 0 && <CloseThreadsDialog threads={closing} onClose={() => (setClosing(null), clearMarks())} />}
      <MoveFilesDialog />
      <CreateProjectDialog />
      {archivingGroup && (
        <ArchiveThreadsDialog threads={archivingGroup.threads} groupName={archivingGroup.name} workspaceDir={archivingGroup.dir} onClose={() => setArchivingGroup(null)} />
      )}
      {choice && <RepoChoiceDialog choice={choice} onClose={() => setChoice(null)} />}
      {removing && <RemoveWorkspaceDialog workspace={removing} onClose={() => setRemoving(null)} />}
      {cleaning && (
        <CleanUpSpaceDialog
          workspace={cleaning}
          onClose={() => setCleaning(null)}
          // The Worktrees dialog reads the open space, so this one is opened first.
          onOpenWorktrees={() => (setCleaning(null), enter(cleaning.workspaceDir, () => askFor("worktrees")))}
        />
      )}

      <div className={styles.foot}>
        <WorktreesButton disabled={!workspace} />
        <IconButton title={l10n.menu.toggleTerminal} data-action="toggle-terminal" aria-pressed={terminalOpen} onClick={toggleTerminalPanel}>
          <PanelBottom size={17} />
        </IconButton>
        {canInsights && workspace && (
          <IconButton title={l10n.insights.title} aria-label={l10n.insights.title} aria-haspopup="dialog" data-action="insights" onClick={() => askFor("insights")}>
            <SurfaceMark surface="insights" size={17} />
          </IconButton>
        )}
        <div className={styles.footEnd}>
          <UpdateArrow />
          <IconButton title={l10n.settings} data-action="settings" onClick={() => showSettings(true)}>
            <Settings size={17} />
          </IconButton>
        </div>
      </div>
      </div>
    </Panel>
  );
}

/** Opens the Worktrees dialog, with how many the space has on its corner. */
function WorktreesButton(props: { disabled: boolean }) {
  const usage = useWorktreeUsage();
  const count = usage?.count ?? 0;
  return (
    <IconButton
      className={styles.badged}
      title={usage ? l10n.worktreesUsageTip(count, formatBytes(usage.bytes)) : l10n.worktreesButton}
      aria-label={usage ? l10n.worktreesUsageTip(count, formatBytes(usage.bytes)) : l10n.worktreesButton}
      data-action="worktrees"
      disabled={props.disabled}
      onClick={() => askFor("worktrees")}
    >
      <FolderTree size={17} />
      {count > 0 && (
        <span className={styles.badge} data-worktree-count={count}>
          {count > 99 ? "99+" : count}
        </span>
      )}
    </IconButton>
  );
}
