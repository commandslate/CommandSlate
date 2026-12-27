// The palette's rows, built from what the window holds: threads and bots of
// every space the sidebar lists (each wearing its space), the projects, views
// and commands, kind by kind in the board's order.
import { AlarmClock, AlarmClockOff, Archive, ArchiveRestore, BrushCleaning, Camera, CornerDownLeft, Eye, EyeOff, Folder, FolderPlus, FolderTree, Globe, Import, Layers, ListRestart, MessageSquare, Pin, PinOff, Play, Search, Settings, SquarePen, SquareTerminal, X } from "lucide-react";

import { SURFACES, widgetSurface } from "../../deck/_lib/layout.ts";
import { PluginIcon } from "../../plugins/_lib/iconSpec.tsx";
import { pluginsState, running } from "../../plugins/_lib/plugins.ts";
import { emitTo } from "../../plugins/_lib/runtime.ts";
import { offered, surfaces } from "../../deck/surfaces.ts";
import { bindingsOf, menuHint, SURFACE_KEYS, type KeyAction } from "../../lib/keybindings.ts";
import { leaf, within } from "../../lib/paths.ts";
import { toolStepsOf, type ToolSteps } from "../../lib/settings.ts";
import { l10n } from "../../l10n.ts";
import { showRunTools } from "../../run/_lib/runTools.ts";
import { wakeTime } from "../../lib/snoozeTimes.ts";
import { shelfOf, topThreadOf } from "../../sidebar/shelves.ts";
import { repoLine } from "../../sidebar/threadGroups.ts";
import {
  archiveThread,
  askFor,
  askSnooze,
  canShelve,
  CAPABILITIES,
  captureApp,
  closeFrontTab,
  deckShown,
  forWorkspace,
  hasThreadsHome,
  importsConversations,
  openAppInBrowser,
  openNewSpace,
  pinThread,
  selectThread,
  selectWorkspace,
  setSetting,
  showSurface,
  showView,
  snoozeThread,
  startProjectlessThread,
  tidyThread,
  type State,
  type Workspace,
} from "../../store.ts";
import { Face } from "../../team/_components/Face.tsx";
import { roleWords } from "../../team/_lib/draft.ts";
import { GlyphMark, SurfaceMark } from "../../ui/SurfaceMark.tsx";
import { WorkspaceTile } from "../../workspaces/_components/WorkspaceTile.tsx";
import { canMakeProjects } from "./pages.tsx";
import type { ThreadRecord } from "../../../engine/wire.ts";
import type { Action, Item } from "./rank.ts";

const ICON = 15;

const spaceOpen = (s: State) => s.workspaces.some((w) => w.workspaceDir === s.workspaceDir);

const quietly = (work: Promise<unknown>) => void work.catch(() => undefined);

/** A shortcut as this machine's menus write it. */
const chord = (mac: boolean, key: string, shift = false) => (mac ? `${shift ? "⇧" : ""}⌘${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`);

/** The spaces the sidebar lists: the one on screen first, the rest as the board last read them. */
function spaces(s: State): { workspace: Workspace | undefined; dir: string | null; here: boolean }[] {
  const here = s.workspaces.find((w) => w.workspaceDir === s.workspaceDir);
  return [{ workspace: here, dir: s.workspaceDir, here: true }, ...s.workspaces.filter((w) => w !== here).map((w) => ({ workspace: w, dir: w.workspaceDir, here: false }))];
}

/** A row's space, where the sidebar lists more than one. */
function spaceTag(s: State, workspace: Workspace | undefined): Item["space"] {
  if (!workspace || s.workspaces.length < 2) return undefined;
  return { label: workspace.label, tile: <WorkspaceTile workspace={workspace} size={14} /> };
}

/**
 * Every space's threads, as the sidebar lists them all: the space on screen's
 * first, then the others'; the open ones before any archive. One of another
 * space opens that space first.
 */
function threads(s: State): Item[] {
  const canPin = s.status?.capabilities?.includes("thr2") ?? false;
  const live = (id: string) => s.sessions.some((x) => x.running && x.kind === "pipe" && x.key.paneId.startsWith(`chat:${id}:`));
  const rows = spaces(s).flatMap(({ workspace, dir, here }) => (here ? s.threads : (s.spaceThreads[dir!] ?? [])).map((thread) => ({ thread, workspace, dir, here })));
  // The open ones lead, as the list has them above its archive.
  const ordered = [...rows.filter((r) => !r.thread.archivedAt), ...rows.filter((r) => r.thread.archivedAt)];
  return ordered.map(({ thread, workspace, dir, here }): Item => {
    const archived = Boolean(thread.archivedAt);
    // A thread on another computer has no session here: its host's word is in the space's working list.
    const working = (here && live(thread.id)) || (s.spaceWorking[dir ?? s.workspaceDir ?? ""] ?? []).includes(thread.id);
    const needsYou = Boolean(thread.needsYou);
    // The engine's calls take the space; the one on screen's is the default.
    const space = here ? undefined : dir!;
    const open = () => forWorkspace(here ? { kind: "thread", id: thread.id } : { kind: "thread", id: thread.id, workspaceDir: dir! });
    const top = topThreadOf(thread, here ? s.threads : (s.spaceThreads[dir!] ?? []));
    const shelf = shelfOf(top);
    const away = shelf === "snoozed" ? l10n.shelf.until(wakeTime(top.snoozed!.until)) : shelf && l10n.shelf.tidied;
    const actions: Action[] = [
      { label: l10n.paletteOpen, icon: <CornerDownLeft size={ICON} />, run: open },
      ...(canPin
        ? [{ label: thread.pinned ? l10n.threadUnpin : l10n.threadPin, icon: thread.pinned ? <PinOff size={ICON} /> : <Pin size={ICON} />, run: () => quietly(pinThread(thread.id, !thread.pinned, space)) }]
        : []),
      { label: archived ? l10n.unarchive : l10n.archive, icon: archived ? <ArchiveRestore size={ICON} /> : <Archive size={ICON} />, run: () => quietly(archiveThread(thread.id, !archived, space)) },
      ...(archived ? [] : shelfActions(s, top, space, false)),
    ];
    return {
      id: `thread:${thread.id}`,
      kind: "thread",
      label: thread.title?.trim() || thread.id,
      icon: <MessageSquare size={ICON} />,
      detail: repoLine(thread) || undefined,
      space: spaceTag(s, workspace),
      spaceDir: dir ?? undefined,
      state: needsYou ? l10n.groupNeedsYou : working ? l10n.groupWorking : archived ? l10n.paletteArchived : away,
      tone: needsYou ? "needsYou" : working ? "working" : "neutral",
      needsYou,
      run: open,
      actions,
    };
  });
}

/** What moves [top]'s group out of the list and back (shelf1); worded for "this thread" as commands. */
function shelfActions(s: State, top: ThreadRecord, space: string | undefined, asCommand: boolean): (Action & { id: string })[] {
  if (!canShelve(s, top.id)) return [];
  const words = l10n.shelf;
  const shelf = shelfOf(top);
  const snooze =
    shelf === "snoozed"
      ? { id: "unsnooze", label: asCommand ? words.unsnoozeThis : words.unsnooze, icon: <AlarmClockOff size={ICON} />, run: () => void snoozeThread(top.id, null, space) }
      : { id: "snooze", label: asCommand ? words.snoozeThis : words.snoozeOpen, icon: <AlarmClock size={ICON} />, run: () => void askSnooze(top.id, space) };
  if (shelf === "tidied") return [snooze, { id: "untidy", label: asCommand ? words.bringBackThis : words.bringBack, icon: <ListRestart size={ICON} />, run: () => void tidyThread(top.id, false, space) }];
  if (shelf || top.pinned) return [snooze];
  return [snooze, { id: "tidy", label: asCommand ? words.tidyThis : words.tidy, icon: <BrushCleaning size={ICON} />, run: () => void tidyThread(top.id, true, space) }];
}

/** Every space's bots, the space on screen's first; one of another space opens that space first. */
function teammates(s: State): Item[] {
  return spaces(s).flatMap(({ workspace, dir, here }) =>
    (here ? s.team : (s.spaceTeams[dir!] ?? [])).map(
      (mate): Item => ({
        id: `teammate:${mate.id}`,
        kind: "teammate",
        label: mate.name,
        icon: <Face face={mate.face} hue={mate.hue} size={16} state={mate.state} id={mate.id} />,
        detail: mate.caption || (mate.role ? roleWords(mate.role).name : undefined),
        space: spaceTag(s, workspace),
        spaceDir: dir ?? undefined,
        state: mate.state === "needsYou" ? l10n.groupNeedsYou : mate.state === "working" ? l10n.groupWorking : undefined,
        tone: mate.state === "needsYou" ? "needsYou" : mate.state === "working" ? "working" : "neutral",
        run: () => forWorkspace(here ? { kind: "teammate", id: mate.id } : { kind: "teammate", id: mate.id, workspaceDir: dir! }),
      }),
    ),
  );
}

function projects(s: State): Item[] {
  const workspace = s.workspaces.find((w) => w.workspaceDir === s.workspaceDir);
  return (workspace?.folders ?? []).map((folder): Item => {
    const open = () => forWorkspace({ kind: "projects" });
    const startThread = () => forWorkspace({ kind: "newThread", repos: [folder] });
    return {
      id: `project:${folder}`,
      kind: "project",
      label: leaf(folder),
      icon: <Folder size={ICON} />,
      detail: within(within(folder, workspace?.root), s.machine?.home),
      spaceDir: s.workspaceDir ?? undefined,
      run: open,
      runSecondary: startThread,
      actions: [
        { label: l10n.paletteOpen, icon: <CornerDownLeft size={ICON} />, run: open },
        { label: l10n.paletteNewThreadHere, icon: <SquarePen size={ICON} />, run: startThread },
      ],
    };
  });
}

function views(s: State): Item[] {
  const thread = s.threads.find((t) => t.id === s.threadId);
  return [
    { id: "surface:projects", kind: "surface", label: l10n.projects, icon: <SurfaceMark surface="projects" />, run: () => forWorkspace({ kind: "projects" }) },
    ...(s.status?.state === "ready" && s.status.capabilities?.includes("ins1")
      ? [{ id: "surface:insights", kind: "surface", label: l10n.insights.title, icon: <SurfaceMark surface="insights" />, run: () => forWorkspace({ kind: "view", view: "insights" }) } satisfies Item]
      : []),
    { id: "surface:team", kind: "surface", label: l10n.team, icon: <SurfaceMark surface="team" />, run: () => forWorkspace({ kind: "view", view: "team" }) },
    // The deck's surfaces belong to the open thread, which the row names; in
    // a popped window that is the window's own, so they open there.
    ...(thread
      ? // As the thread's deck offers them, whichever page is in front: picking one goes to the thread.
        SURFACES.filter((surface) => offered(surface, { ...s, view: "thread" })).map((surface): Item => {
          const { title, icon: Icon } = surfaces[surface];
          const action = SURFACE_KEYS[surface];
          return {
            id: `surface:side:${surface}`,
            kind: "surface",
            label: title,
            icon: <Icon size={ICON} />,
            detail: thread.title?.trim() || undefined,
            chord: action ? keyHint(s, action) : undefined,
            run: () => {
              selectThread(thread.id);
              showSurface(surface);
            },
          };
        })
      : []),
    { id: "surface:terminal", kind: "surface", label: l10n.terminal, icon: <SquareTerminal size={ICON} />, run: () => forWorkspace({ kind: "toggleTerminal" }) },
    ...(s.status?.capabilities?.includes("runt1") ? [{ id: "surface:runTools", kind: "surface" as const, label: l10n.runTools, icon: <Play size={ICON} />, run: showRunTools }] : []),
  ];
}

/** A rebindable action's live chord, as a row's hint. */
function keyHint(s: State, action: KeyAction): string {
  const stored = s.settings.keyBindings;
  const { chords } = bindingsOf(stored && typeof stored === "object" ? (stored as Record<string, unknown>) : null, s.machine?.platform === "darwin");
  return menuHint(chords[action], s.machine?.platform);
}

function commands(s: State): Item[] {
  const mac = s.machine?.platform === "darwin";
  const command = (id: string, label: string, icon: Item["icon"], run: () => void, keys?: string): Item => ({ id: `command:${id}`, kind: "command", label, icon, run, chord: keys });
  // The board's rebindable commands show their live chords.
  const keys = (action: KeyAction) => keyHint(s, action);
  const quiet = toolStepsOf(s.settings.chatToolSteps) === "quiet";
  const front = s.view === "thread" ? s.threads.find((t) => t.id === s.threadId) : undefined;
  return [
    // Quick search, Source Control, Close tab and the capture act on the window
    // the palette is over; the rest belong to the workspace window.
    // New thread and New project ask what on, on a page of the palette. With no space open there is nothing to ask.
    spaceOpen(s) ? { id: "command:newThread", kind: "command", label: l10n.newThread, icon: <SquarePen size={ICON} />, page: "newThread" } : command("newThread", l10n.newThread, <SquarePen size={ICON} />, () => forWorkspace({ kind: "newThread" })),
    // A plain chat with no project (home1), from anywhere, as a chat app starts one.
    ...(hasThreadsHome(s) ? [command("newProjectlessThread", l10n.projectless.paletteNewThread, <MessageSquare size={ICON} />, () => void startProjectlessThread())] : []),
    ...(canMakeProjects(s) ? [{ id: "command:newProject", kind: "command", label: l10n.newProject, icon: <FolderPlus size={ICON} />, page: "newProject" } satisfies Item] : []),
    // A new space's name, then its repos, in New space's own dialog.
    command("newSpace", l10n.newWorkspace, <Layers size={ICON} />, openNewSpace),
    command("quickSearch", l10n.menu.search, <Search size={ICON} />, () => askFor("search"), keys("quickSearch")),
    command("sourceControl", l10n.menu.sourceControl, surfaceIcon("git"), () => showSurface("git"), keys("toggleSourceControl")),
    command("projects", l10n.paletteShowProjects, <SurfaceMark surface="projects" />, () => forWorkspace({ kind: "projects" }), keys("showProjects")),
    // Only with a deck tab in front: the chat beside it is not a tab.
    ...(deckShown(s) ? [command("closeTab", l10n.keys.actions.closeTab, <X size={ICON} />, closeFrontTab, keys("closeTab"))] : []),
    // After the palette's fade, so the shot is of the board.
    // A browser tab cannot capture itself, and is already the browser.
    ...(CAPABILITIES.windows
      ? [
          command("captureScreenshot", l10n.keys.actions.captureScreenshot, <Camera size={ICON} />, () => void setTimeout(() => void captureApp(), 300), keys("captureScreenshot")),
          command("openInBrowser", l10n.paletteOpenInBrowser, <Globe size={ICON} />, () => void openAppInBrowser()),
        ]
      : []),
    // It asks about the open space, so there has to be one.
    ...(importsConversations(s) && s.workspaceDir && !s.workspaces.find((w) => w.workspaceDir === s.workspaceDir)?.modSpace
      ? [command("importConversations", l10n.importConversations.command, <Import size={ICON} />, () => forWorkspace({ kind: "importConversations" }))]
      : []),
    // On the thread in front, or the coordinator it is under.
    ...(front && !front.archivedAt ? shelfActions(s, topThreadOf(front, s.threads), undefined, true).map((a) => command(a.id, a.label, a.icon, a.run)) : []),
    command("newTerminal", l10n.menu.newTerminal, <SquareTerminal size={ICON} />, () => forWorkspace({ kind: "newTerminal" })),
    command("worktrees", l10n.worktreesButton, <FolderTree size={ICON} />, () => forWorkspace({ kind: "worktrees" })),
    command("settings", l10n.paletteOpenSettings, <Settings size={ICON} />, () => forWorkspace({ kind: "settings" }), chord(mac, ",")),
    command("quietMode", quiet ? l10n.paletteQuietOff : l10n.paletteQuietOn, quiet ? <Eye size={ICON} /> : <EyeOff size={ICON} />, () => toggleQuiet(s)),
  ];
}

// What Quiet mode was turned on over, which turning it off goes back to; the default where this window never turned it on.
let beforeQuiet: ToolSteps = "collapsed";

function toggleQuiet(s: State) {
  const now = toolStepsOf(s.settings.chatToolSteps);
  if (now !== "quiet") beforeQuiet = now;
  quietly(setSetting("chatToolSteps", now === "quiet" ? beforeQuiet : "quiet"));
}

function surfaceIcon(surface: (typeof SURFACES)[number]) {
  const Icon = surfaces[surface].icon;
  return <Icon size={ICON} />;
}

/** The running plugins' pages, deck widgets (beside the open thread) and commands. */
function plugins(s: State): Item[] {
  const thread = s.threads.find((t) => t.id === s.threadId);
  return running(pluginsState()).flatMap((p): Item[] => {
    const c = p.manifest.contributes ?? {};
    const id = p.manifest.id;
    return [
      ...(c.pages ?? []).map((page): Item => ({
        id: `surface:plugin:${id}/${page.id}`,
        kind: "surface",
        label: page.title,
        icon: page.glyph ? <GlyphMark glyph={page.glyph} size={ICON} /> : <PluginIcon icon={page.icon} size={ICON} />,
        run: () => showView(`plugin:${id}/${page.id}`),
      })),
      ...(thread
        ? (c.deckWidgets ?? []).map((w): Item => ({
            id: `surface:side:plugin:${id}/${w.id}`,
            kind: "surface",
            label: w.title,
            icon: <PluginIcon icon={w.icon} size={ICON} />,
            detail: thread.title?.trim() || undefined,
            run: () => {
              selectThread(thread.id);
              showSurface(widgetSurface(id, w.id));
            },
          }))
        : []),
      ...(c.commands ?? []).map((command): Item => ({
        id: `command:plugin:${id}/${command.id}`,
        kind: "command",
        label: command.title,
        detail: p.manifest.name,
        icon: <PluginIcon icon={command.icon} size={ICON} />,
        run: () => emitTo(id, "command", { command: command.id }),
      })),
    ];
  });
}

/**
 * The spaces, where the sidebar lists more than one: Enter narrows the search
 * to one, and its actions open it.
 */
function spaceRows(s: State): Item[] {
  // The Threads home is no project: its threads are listed, never it.
  const projects = s.workspaces.filter((w) => !w.threadsHome);
  if (projects.length < 2) return [];
  return projects.map((workspace): Item => {
    const dir = workspace.workspaceDir;
    return {
      id: `space:${dir}`,
      kind: "space",
      label: workspace.label,
      icon: <WorkspaceTile workspace={workspace} size={ICON} />,
      detail: l10n.paletteSearchIn,
      state: dir === s.workspaceDir ? l10n.paletteSpaceHere : undefined,
      scope: { dir, label: workspace.label, tile: <WorkspaceTile workspace={workspace} size={14} /> },
      actions: [{ label: l10n.paletteOpenSpace, icon: <CornerDownLeft size={ICON} />, run: () => selectWorkspace(dir) }],
    };
  });
}

export const paletteItems = (s: State): Item[] => [...threads(s), ...teammates(s), ...projects(s), ...views(s), ...plugins(s), ...commands(s), ...spaceRows(s)];
