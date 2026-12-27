// The thread list: the window's left column at its full height. Its top holds
// the title bar. Under it the space rail holds every space as a tile, and
// beside the rail is the list of the one on screen alone: its head, held at the
// top while its rows pass under it, its plugin pages, its teammates and its
// threads, as Settings > Sidebar > Thread rows lays them out (or, from the
// rail's first tile, the threads with no project). Then the plugins its agents
// placed there, and under the scroll the Archive, a fold of its own. Then a
// foot with worktrees and the terminal panel's toggle.
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, FolderTree, LayoutList, PanelBottom, SquarePen, UserPlus } from "lucide-react";
import { Fragment, useEffect, useMemo, useState, type DragEvent } from "react";

import type { Teammate, ThreadGroup, ThreadRecord } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { useSidebarRows } from "../lib/settings.ts";
import { heldBy } from "./attemptsSay.ts";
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
  importsConversations,
  newThread,
  openFolder,
  openPalette,
  openThreadsHome,
  orderTeam,
  pinThread,
  snoozeThread,
  tidyThread,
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
import { ContextMenu, MenuItem } from "../ui/Menu.tsx";
import { Panel } from "../ui/Panel.tsx";
import { SurfaceMark } from "../ui/SurfaceMark.tsx";
import { Note } from "../ui/Text.tsx";
import { PluginNavRows } from "../plugins/_components/PluginNavRows.tsx";
import { showable, useUserPlugins } from "../plugins/_lib/userPlugins.ts";
import { formatBytes } from "../lib/bytes.ts";
import { wakeTime } from "../lib/snoozeTimes.ts";
import { since } from "../lib/time.ts";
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
import type { MoveDrag } from "./_components/MoveDrop.tsx";
import { CreateProjectDialog } from "./_components/CreateProjectDialog.tsx";
import { MoveFilesDialog } from "./_components/MoveFilesDialog.tsx";
import { ThreadsSection } from "./_components/ThreadsSection.tsx";
import { groupDropIndex, groupedRows, groupOf, groupStep, movesInto, type GroupedRows, type GroupSection } from "./listGroups.ts";
import { ArchiveFold } from "./_components/ArchiveFold.tsx";
import { ShelfFold } from "./_components/ShelfFold.tsx";
import { SidebarPlugins } from "./_components/SidebarPlugins.tsx";
import { TeamFold } from "./_components/TeamFold.tsx";
import { SidebarTop } from "./_components/SidebarTop.tsx";
import { SpaceHead, type SpaceActions } from "./_components/SpaceHead.tsx";
import { SpaceRail } from "./_components/SpaceRail.tsx";
import { clearMarks, markedIds, setDrawnOrder } from "./marks.ts";
import { NewSection } from "./newSection.ts";
import {
  idleThreads,
  passes,
  reordered,
  rowThreadIds,
  spaceRows,
  spacesInOrder,
  spaceStepped,
  spaceWaitCount,
  threadsByMate,
  waits,
  type MateThread,
  type SpaceRow,
  type ThreadState,
} from "./spaceList.ts";
import { AttemptFold } from "./_components/AttemptFold.tsx";
import { MateThreads } from "./_components/MateThreads.tsx";
import { useRowLayout } from "./rowLayout.ts";
import { archivedThreads, nestThreads, subtreeOf } from "./threadGroups.ts";
import { shelfOf, shelfOrder, shelve, tidiedWhy, topThreadOf } from "./shelves.ts";
import { SubThreads } from "./SubThreadRow.tsx";
import { TeammateRow } from "./TeammateRow.tsx";
import { ThreadRow } from "./ThreadRow.tsx";

/** The order the operator dragged the spaces into, by folder; unset, by name. */
const SPACE_ORDER = "cs.spaceOrder";
/** Whether the open space's bots are folded under their bar. */
const TEAM_FOLDED = "cs.teamFolded";
/** The bots whose threads are folded under their row, by id. */
const MATES_FOLDED = "cs.mateThreadsFolded";
/** The operator's thread groups folded under their bar, by id. */
const GROUPS_FOLDED = "cs.threadGroupsFolded";
/** A thread group's bar dragged to another place among its space's groups. */
const GROUP_DRAG = "application/x-cs-thread-group";
/** A space with no groups of its own, one list for all. */
const NO_GROUPS: ThreadGroup[] = [];

/** The rows of threads with no team above them. */
const onlyThreads = (threads: ThreadRecord[], stateOf: SpaceData["stateOf"]): MateThread[] =>
  spaceRows(threads, [], stateOf).filter((row): row is MateThread => row.kind === "thread");

/** What a row on a shelf (shelf1) says of it: when it comes back, or why it was moved; nothing for one in the list. */
function shelfWords(thread: ThreadRecord): { shelfSays?: string; shelfTitle?: string } {
  if (thread.snoozed) return { shelfSays: l10n.shelf.until(wakeTime(thread.snoozed.until)) };
  if (!thread.tidied) return {};
  const { unit, count } = since(thread.tidied.at);
  return { shelfSays: tidiedWhy(thread), shelfTitle: l10n.shelf.tidiedAt(l10n.ago(unit, count)) };
}

/** A list of ids kept under [key]; anything unreadable is an empty one. */
function keptList(key: string): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(kept) ? kept.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/**
 * With Cmd (Ctrl off macOS), the digits 1 to 9 open the spaces in the rail's
 * order, and Left and Right step from [current] to its neighbour; a text field
 * keeps the arrows for its caret.
 */
function useSpaceShortcuts(spaces: Workspace[], current: string | undefined, mac: boolean): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const held = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!held || event.altKey || event.shiftKey) return;
      const dirs = spaces.map((s) => s.workspaceDir);
      let to: string | null | undefined;
      if (/^[1-9]$/.test(event.key)) to = dirs[Number(event.key) - 1];
      else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if ((event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='dialog']")) return;
        to = current && spaceStepped(current, dirs, event.key === "ArrowRight" ? 1 : -1);
      }
      if (!to) return;
      event.preventDefault();
      selectWorkspace(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [spaces, current, mac]);
}

/** One space with its rows, as the list draws them and the rail counts them. */
type Section = { space: Workspace; rows: SpaceRow[] };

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
  const openShelf = useStore((s) => s.openShelf);
  const showsTeam = useSidebarRows().includes("team");
  // One step for every row's spacing (Sidebar.module.scss), from Settings > Sidebar > Thread rows.
  const density = useRowLayout().density;
  // By name, so opening one (which the engine lists first) does not move the list under the pointer.
  // Then in the order dragged into, a space added since after those.
  const [spaceOrder, setSpaceOrder] = useState<readonly string[]>(() => keptList(SPACE_ORDER));
  // The Threads home (home1) is no project: it has the rail's first tile, never a space's.
  const home = useMemo(() => workspaces.find((w) => w.threadsHome), [workspaces]);
  const spaces = useMemo(
    () =>
      spacesInOrder(
        workspaces.filter((w) => !w.threadsHome).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" })),
        spaceOrder,
      ),
    [workspaces, spaceOrder],
  );
  // Whether each space shows on the paired computers: offered with a computer paired, on an engine that keeps
  // space settings (wset1), for a space of this computer's own (not one mirrored here). Each is read once.
  // The head's mark shows only while the space is visible on a connected (ready) computer: Enabled, or Auto
  // with its Run on that computer (showsOnComputer); the menu stays to set it ahead.
  const canImport = useStore(importsConversations);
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
  const moveSpace = (moved: string, target: string, after: boolean) => {
    const dirs = spaces.map((s) => s.workspaceDir);
    const next = reordered(dirs, moved, target, after);
    if (next.every((d, i) => d === dirs[i])) return;
    localStorage.setItem(SPACE_ORDER, JSON.stringify(next));
    setSpaceOrder(next);
  };
  const withHome = useMemo(() => (home ? [...spaces, home] : spaces), [spaces, home]);
  const data = useSpaceData(withHome, showsTeam);
  // The operator's own groups of threads (tgrp1), each space's from the engine; none until one is made.
  const canGroup = useStore(hasThreadGroups);
  const allGroups = useStore((s) => s.threadGroups);
  const groupsOf = (dir: string | undefined): ThreadGroup[] => (canGroup && dir !== undefined ? (allGroups[dir] ?? NO_GROUPS) : NO_GROUPS);
  // The space a new group's name is being typed in, where its bar will stand.
  const [naming, setNaming] = useState<string | null>(null);
  // New thread makes an empty one at once and opens it on what to work on; in a group's menu, in that group.
  const startNew = (dir: string, groupId?: string) => {
    enter(dir);
    void startEmptyThread(dir, groupId);
  };
  // New section opens the space, and asks for the name in place.
  const startNewGroup = (dir: string) => {
    enter(dir);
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
  const foldMate = (id: string) =>
    setFoldedMates((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      localStorage.setItem(MATES_FOLDED, JSON.stringify([...next]));
      return next;
    });
  // The thread row being dragged, which opens the places it can be let go.
  const [dragging, setDragging] = useState<string | null>(null);
  // Any thread row being dragged, for the moves onto another space's tile on the rail (home1).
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
      spaces.map((space): Section => {
        const { threads: list, team, stateOf } = data.get(space.workspaceDir)!;
        return { space, rows: spaceRows(shelve(list).listed, team, stateOf) };
      }),
    [spaces, data],
  );
  // The Threads page's rows: the home's threads, newest and busiest first as any space's are; no team.
  const homeDir = home?.workspaceDir;
  const homeOnScreen = homeDir !== undefined && homeDir === onScreenDir;
  const homeRows = useMemo(() => {
    const homeData = homeDir ? data.get(homeDir) : undefined;
    return homeData ? onlyThreads(shelve(homeData.threads).listed, homeData.stateOf) : [];
  }, [homeDir, data]);
  const here = sections.find((s) => s.space.workspaceDir === onScreenDir);
  // Snoozed and Tidied away (shelf1), of the space on screen or the threads with no project.
  const shelfDir = here ? undefined : homeOnScreen ? undefined : homeDir;
  const shelves = useMemo(() => {
    const listed = data.get((here ? onScreenDir : homeDir) ?? "");
    const away = listed ? shelve(listed.threads) : { snoozed: [], tidied: [] };
    const rows = (threads: ThreadRecord[]) => (listed ? onlyThreads(threads, listed.stateOf).sort((a, b) => shelfOrder(a.thread, b.thread)) : []);
    return { snoozed: rows(away.snoozed), tidied: rows(away.tidied) };
  }, [data, here, onScreenDir, homeDir]);
  // Every right-click in the open space's list offers New section; one on nothing with a menu of its own opens [menuAt]'s.
  const newSection = canGroup && here ? () => startNewGroup(here.space.workspaceDir) : undefined;
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  // The Threads page: the home on screen, or nothing yet.
  const showsHome = canMove && !here;
  // Folded, only a space's Bots bar is left.
  const teamOpen = (section: Section) => !teamFolded.has(section.space.workspaceDir);
  // The open space's thread rows (a bot's threads are never among them: they ride under the bot); each draws its sub-threads under it at any depth, its roll-up counting them.
  const matching = useMemo(() => (here?.rows ?? []).filter((row): row is MateThread => row.kind === "thread" && passes(row, "all")), [here]);
  // With groups of its own: the new and pinned rows, each group, then the ungrouped rest.
  const hereGroups = groupsOf(onScreenDir);
  const hereLaid = useMemo(() => groupedRows(matching, hereGroups), [matching, hereGroups]);
  const hereLoose = hereLaid ? hereLaid.rest : matching;

  // The open space's rows in the order drawn, so a Shift range reads the screen.
  useEffect(() => {
    const order: string[] = [];
    const above = hereLaid ? [...hereLaid.lead, ...hereLaid.groups.filter((g) => !foldedGroups.has(g.group.id)).flatMap((g) => g.rows)] : [];
    for (const row of [...above, ...hereLoose]) order.push(...rowThreadIds(row));
    if (openShelf) for (const row of shelves[openShelf]) order.push(...rowThreadIds(row));
    if (showArchived) archived.forEach((t) => order.push(t.id, ...subtreeOf(t.id, subThreads).map((s) => s.id)));
    setDrawnOrder(order);
  }, [hereLoose, hereLaid, foldedGroups, archived, subThreads, showArchived, shelves, openShelf]);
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
  // A dragged thread that is snoozed or tidied away comes back to the list where it is let go on it.
  const draggedTop = dragged && topThreadOf(dragged, threads);
  const draggedShelf = draggedTop && shelfOf(draggedTop);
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
    else if (draggedTop && draggedShelf) void (draggedShelf === "snoozed" ? snoozeThread(draggedTop.id, null) : tidyThread(draggedTop.id, false));
    else if (onScreenDir && groupOf(hereGroups, id)) quietly(setThreadGroup(onScreenDir, id, null));
    else if (thread?.pinned) quietly(pinThread(id, false));
  };
  const dropOnGroup = (groupId: string, id: string) => {
    setDragging(null);
    if (onScreenDir && movesInto(hereGroups, id, groupId)) quietly(setThreadGroup(onScreenDir, id, groupId));
  };

  // [then] runs once the space is selected, for a switch clears the hub's project.
  const enter = (dir: string, then?: () => void) => {
    selectWorkspace(dir);
    then?.();
  };
  useSpaceShortcuts(spaces, onScreenDir, mac);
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
      // They are this computer's, so not for a space whose threads run on another.
      importConversations: canImport && !space.mirroredFrom ? () => enter(dir, () => askFor("importConversations")) : undefined,
      sharing:
        canShare && !space.mirroredFrom && dir in spaceSharing
          ? { value: spaceSharing[dir] ?? null, shown: shownOnReady(dir, spaceSharing[dir] ?? null), set: (next) => void setSpaceSharing(dir, next).catch(() => undefined) }
          : undefined,
    };
  };

  // A coordinator carries its group's roll-up as primitives, so its memoised row redraws only when they change.
  // With [dir], a row of the Threads home while nothing is on screen: it opens the home first, and its details come from the last read.
  // A task's attempts (try1) are one row, with any sub-threads of theirs under it; on screen only, as opening one needs its space.
  const threadRow = (row: MateThread, dir?: string) =>
    row.attempts && !dir ? (
      <>
        <AttemptFold row={row} current={view === "thread" ? (threadId ?? undefined) : undefined} />
        {row.attempts.map((a) => (
          <SubThreads key={a.thread.id} parent={a.thread.id} subs={a.subs} />
        ))}
      </>
    ) : (
      <>
        {plainThreadRow(row, dir)}
        {!dir && row.asked?.map((a) => <SubThreads key={a.thread.id} parent={a.thread.id} subs={a.subs} />)}
      </>
    );
  const plainThreadRow = (row: MateThread, dir?: string) => (
    <ThreadRow
      thread={row.thread}
      current={!dir && [row, ...(row.asked ?? [])].some((a) => isCurrentThread(a.thread.id))}
      live={threadRows[row.thread.id]?.working ?? false}
      onDrag={setDragging}
      onMoveDrag={onMoveDrag}
      workspaceDir={dir}
      onScreen={!dir}
      {...shelfWords(row.thread)}
      {...heldBy(row)}
    />
  );
  // A bot's right-click closes the idle threads it started, each with its whole subtree.
  const closeIdleOf = (mateId: string) => {
    const idle = idleThreads(here?.rows ?? [], {
      by: mateId,
      current: view === "thread" ? (threadId ?? undefined) : undefined,
    });
    return { count: idle.length, run: () => setClosing(idle) };
  };
  // The space's team, above its threads: its bots, each with the threads it started under it.
  const teamOf = (section: Section) => {
    const dir = section.space.workspaceDir;
    const sectionMates = section.rows.flatMap((row) => (row.kind === "teammate" ? [row.mate] : []));
    const mateThreads = threadsByMate(section.rows);
    if (sectionMates.length === 0) return null;
    // A teammate needs you, or one of the threads it started (or a sub-thread under one) does.
    const mateNeedsYou = (mate: Teammate) => mateWaits(mate) || (mateThreads.get(mate.id) ?? []).some(waits);
    return (
      <div className={styles.team} data-space-team={section.space.name}>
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
            newSection && (
              <MenuItem key="section" icon={<LayoutList size={14} />} data-action="new-section" onClick={newSection}>
                {l10n.threadGroup.newSection}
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
          {sectionMates.map((mate) => mateSlot(mate, sectionMates, mateThreads))}
        </TeamFold>
      </div>
    );
  };
  const mateSlot = (mate: Teammate, sectionMates: Teammate[], mateThreads: Map<string, MateThread[]>) => {
    const started = mateThreads.get(mate.id) ?? [];
    return (
      <div
        key={mate.id}
        className={styles.mateSlot}
        data-drop={mateDrop?.id === mate.id && draggingMate !== mate.id ? (mateDrop.after ? "after" : "before") : undefined}
        onDragOver={(e) => {
          if (!draggingMate) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const box = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > box.top + box.height / 2;
          if (mateDrop?.id !== mate.id || mateDrop.after !== after) setMateDrop({ id: mate.id, after });
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setMateDrop(null)}
        onDrop={(e) => {
          if (!draggingMate) return;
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
            current={isCurrentMate(mate.id)}
            foldable={started.length > 0}
            closeIdle={closeIdleOf(mate.id)}
            onDrag={(id) => {
              setDraggingMate(id);
              if (!id) setMateDrop(null);
            }}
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
        <MateThreads mateId={mate.id} rows={started} folded={foldedMates.has(mate.id)} />
      </div>
    );
  };
  const threadCount = here ? here.rows.filter((row) => row.kind === "thread").length : 0;
  // A thread row with its sub-threads under it; [dir] as threadRow takes it.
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
  // One of the space's groups: its bar, and open, its rows.
  const groupFold = (dir: string, section: GroupSection, groups: ThreadGroup[]) => {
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
        threadDrag={{ active: groupable, moves: groupable && dragging !== null && movesInto(groups, dragging, id), onDrop: (thread) => dropOnGroup(id, thread) }}
        reorder={groupReorder(dir, section.group, groups)}
        onRename={(name) => quietly(renameThreadGroup(dir, id, name))}
        onDelete={() => quietly(deleteThreadGroup(dir, id))}
        onArchiveAll={section.rows.length > 0 ? () => setArchivingGroup({ dir, name: section.group.name, threads: section.rows.map((r) => r.thread) }) : undefined}
        onMoveUp={up === null ? undefined : () => quietly(moveThreadGroup(dir, id, up))}
        onMoveDown={down === null ? undefined : () => quietly(moveThreadGroup(dir, id, down))}
      >
        {section.rows.map((row) => rowWithSubs(row))}
      </GroupFold>
    );
  };
  // New section's name, typed where its bar will stand: under the groups there are, else at the top of the threads.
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
  // With groups: the new and pinned rows, each group, a new one's name field, and while a grouped thread is dragged the
  // place that takes it out of its group. The ungrouped rest follows, as the list always drew it.
  const groupedHead = (dir: string, laid: GroupedRows | null) =>
    laid ? (
      <>
        {laid.lead.map((row) => rowWithSubs(row))}
        <div className={styles.groups} data-thread-groups>
          {laid.groups.map((section) => groupFold(dir, section, laid.groups.map((g) => g.group)))}
          {nameField(dir)}
        </div>
        {draggedGroup && (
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
      {groupedHead(here.space.workspaceDir, hereLaid)}
      {hereLoose.map((row) => rowWithSubs(row))}
    </div>
  );
  // A thread that can be archived is being dragged: the Archive's bar shows to take it.
  const archivable = dragged !== undefined && !dragged.archivedAt;
  // The space on screen: its head (held at the top while its rows scroll), its mod pages (Issues, Pipelines…), its teammates and its threads.
  const currentSpace = (section: Section) => (
    <section key={section.space.workspaceDir} className={styles.space} data-space-top={section.space.name} aria-current="true">
      <DropZone zone="pin-on-head" active={pinnable} onDrop={dropOnHead} tint className={styles.stickyHead}>
        <SpaceHead workspace={section.space} working={workingDirs.includes(section.space.workspaceDir)} actions={actionsFor(section.space)} />
      </DropZone>
      <div className={styles.spacePages} data-space-pages={section.space.name}>
        <PluginNavRows space={section.space.name} spaceDir={section.space.workspaceDir} />
      </div>
      {teamOf(section)}
      {body}
    </section>
  );
  const nextBack = shelves.snoozed[0]?.thread.snoozed?.until;
  const railSpaces = sections.map(({ space, rows }) => ({
    workspace: space,
    waiting: spaceWaitCount(rows),
    working: workingDirs.includes(space.workspaceDir),
    actions: actionsFor(space),
  }));

  return (
    <NewSection value={newSection}>
    <Panel as="aside" className={styles.sidebar} data-density={density}>
      <SidebarTop />
      <div
        className={styles.columns}
        onContextMenu={(e) => {
          const at = e.target as HTMLElement;
          // Not a row's own menu, a text field's, or a dialog's or open menu's, which bubble here from outside.
          if (!here || e.defaultPrevented || !e.currentTarget.contains(at) || at.closest("input, textarea")) return;
          e.preventDefault();
          setMenuAt({ x: e.clientX, y: e.clientY });
        }}
      >
        {menuAt && here && (
          <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="list-menu">
            <MenuItem icon={<SquarePen size={14} />} data-action="list-new-thread" onClick={() => startNew(here.space.workspaceDir)}>
              {l10n.spaceMenu.newThread}
            </MenuItem>
            {newSection && (
              <MenuItem icon={<LayoutList size={14} />} data-action="new-section" onClick={newSection}>
                {l10n.threadGroup.newSection}
              </MenuItem>
            )}
          </ContextMenu>
        )}
        <SpaceRail
          spaces={railSpaces}
          current={onScreenDir}
          onOpen={selectWorkspace}
          threads={
            canMove
              ? {
                  dir: homeDir,
                  current: showsHome,
                  waiting: spaceWaitCount(homeRows),
                  working: homeDir !== undefined && workingDirs.includes(homeDir),
                  onOpen: () => void openThreadsHome(),
                }
              : undefined
          }
          onReorder={moveSpace}
          onNew={() => openPalette("newSpace")}
          onSettings={() => showSettings(true)}
          moving={moving}
          refusal={refusal}
          onMove={(drag, to) => {
            setMoving(null);
            if (to === undefined) void moveThreadToThreads(drag.threadId, drag.workspaceDir);
            else void moveThreadToProject(drag.threadId, drag.workspaceDir, to);
          }}
        />
        <div className={styles.card}>
          {/* Plugin pages sit under a space's head; with no space yet (threads with no project only), they are left up here. */}
          {spaces.length === 0 && (
            <div className={styles.pages} data-pages="no-space">
              <PluginNavRows />
            </div>
          )}

          {/* The space on screen, or the threads with no project, then the plugins. Let go on the list, a pinned
              thread is unpinned and an archived one comes back. */}
          <DropZone zone="list" active={dragged !== undefined && Boolean(dragged.pinned || dragged.archivedAt || draggedGroup || draggedShelf)} onDrop={dropOnList} className={styles.scroll}>
            {showsHome && (
              <ThreadsSection count={homeRows.length} onNew={() => void startProjectlessThread()}>
                {homeRows.map((row) => rowWithSubs(row, homeOnScreen ? undefined : homeDir))}
              </ThreadsSection>
            )}
            {here && currentSpace(here)}
            {sidebarPlugins > 0 && <SidebarPlugins />}
          </DropZone>

          <ShelfFold shelf="snoozed" count={shelves.snoozed.length} note={nextBack === undefined ? undefined : l10n.shelf.next(wakeTime(nextBack))}>
            {shelves.snoozed.map((row) => rowWithSubs(row, shelfDir))}
          </ShelfFold>
          <ShelfFold shelf="tidied" count={shelves.tidied.length}>
            {shelves.tidied.map((row) => rowWithSubs(row, shelfDir))}
          </ShelfFold>
          {/* The Archive: its own fold, and where a dragged thread goes to be archived. */}
          <ArchiveFold threads={archived} dragging={archivable} onDrop={dropOnArchive} onCloseAll={() => setClosing(archived)} subThreads={subThreads} onDrag={setDragging} />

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
          </div>
        </div>
      </div>
    </Panel>
    </NewSection>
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
