// What the palette lists under its search in place of the board's rows: one
// row's actions, what a new thread starts on, and where a new project comes
// from. Each is the rows for what is typed, which on the link and name pages
// is the answer itself rather than a filter.
import { BookMarked, Folder, FolderInput, FolderPlus, Link, Lock, MessageSquare, SquarePen } from "lucide-react";

import type { HostRepoSource } from "../../../engine/wire.ts";
import { leaf, within } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { canMoveFoldersIn, cloneRepo, forWorkspace, hasThreadsHome, linkProject, makeProject, moveProjectIn, notify, startProjectlessThread, type State } from "../../store.ts";
import { isRepoLink, nameFromLink } from "../../workspaces/_components/CloneDialog.tsx";
import { rank, type Item, type PageId } from "./rank.ts";

const ICON = 15;

export type Level = { page: PageId } | { actionsFor: Item };

/** What the signed-in host CLIs listed: undefined while they are read, null when they could not be. */
export type Sources = HostRepoSource[] | null | undefined;

export type LevelView = {
  placeholder: string;
  rows: Item[];
  /** Lines over the rows: a host CLI that could not list its repos. */
  notes: string[];
  /** What is said with no rows; empty when the notes have said it. */
  empty: string;
};

const spaceOf = (s: State) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir);

/** Whether a project can be made here: only a space with a root folder has somewhere to put one. */
export const canMakeProjects = (s: State): boolean => Boolean(spaceOf(s)?.root);

/** A project's folder as it will read once made: the space's folder, then its own. */
const landsIn = (s: State, name: string) => `${leaf(spaceOf(s)?.root ?? "")}/${name}`;

function actionsOf(item: Item): Item[] {
  return (item.actions ?? []).map((action, i) => ({ id: `${item.id}:action:${i}`, kind: item.kind, label: action.label, icon: action.icon, destructive: action.destructive, run: action.run }));
}

function threadStarts(s: State): Item[] {
  const space = spaceOf(s);
  return [
    // No project at all (home1): a plain chat, movable into a project later.
    ...(hasThreadsHome(s) ? [{ id: "newThread:projectless", kind: "command", label: l10n.projectless.paletteNewThread, icon: <MessageSquare size={ICON} />, detail: l10n.projectless.newThreadHint, run: () => void startProjectlessThread() } satisfies Item] : []),
    ...(space?.folders ?? []).map((folder): Item => {
      const shown = within(within(folder, space?.root), s.machine?.home);
      return {
        id: `newThread:${folder}`,
        kind: "project",
        label: leaf(folder),
        icon: <Folder size={ICON} />,
        // Straight in the space's folder its path is its name again.
        detail: shown === leaf(folder) ? undefined : shown,
        run: () => forWorkspace({ kind: "newThread", repos: [folder] }),
      };
    }),
    ...(canMakeProjects(s) ? [{ id: "newThread:newProject", kind: "command", label: l10n.newProject, icon: <FolderPlus size={ICON} />, detail: l10n.paletteNewProjectDetail, page: "newProject" } satisfies Item] : []),
    // The idea box as it stands, for a thread on several projects or on none.
    { id: "newThread:none", kind: "command", label: l10n.paletteNoProjectYet, icon: <SquarePen size={ICON} />, detail: l10n.paletteNoProjectYetDetail, run: () => forWorkspace({ kind: "newThread" }) },
  ];
}

const projectSources = (s: State): Item[] => [
  { id: "newProject:repos", kind: "command", label: l10n.paletteSourceRepos, icon: <BookMarked size={ICON} />, detail: l10n.paletteSourceReposDetail, page: "repos" },
  { id: "newProject:link", kind: "command", label: l10n.paletteSourceLink, icon: <Link size={ICON} />, detail: l10n.paletteSourceLinkDetail, page: "link" },
  { id: "newProject:name", kind: "command", label: l10n.paletteSourceName, icon: <FolderPlus size={ICON} />, detail: l10n.paletteSourceNameDetail, page: "name" },
  ...(canMoveFoldersIn(s)
    ? [
        {
          id: "newProject:folder",
          kind: "command",
          label: l10n.paletteSourceFolder,
          icon: <FolderInput size={ICON} />,
          detail: l10n.paletteSourceFolderDetail(`${leaf(spaceOf(s)?.root ?? "")}/`),
          make: { busy: l10n.moveIn.choosing, work: moveProjectIn },
        } satisfies Item,
      ]
    : []),
];

/** Clones [url] into the open space and lists it there. A clone that could not be listed is said and left on disk. */
async function cloneIntoSpace(workspaceDir: string, url: string, name: string): Promise<string | null> {
  const path = await cloneRepo({ workspaceDir }, url, { name });
  try {
    await linkProject(path);
    return path;
  } catch (e) {
    notify("error", [l10n.newProjectNotLinked(leaf(path)), (e as Error).message]);
    return null;
  }
}

const cloning = (s: State, url: string, name: string) => ({ busy: l10n.paletteCloning(name), work: () => cloneIntoSpace(s.workspaceDir ?? "", url, name) });

function hostRepoRows(s: State, sources: HostRepoSource[]): Item[] {
  return sources.flatMap((source) =>
    source.repos.map((repo): Item => {
      // The link its CLI's git_protocol names.
      const url = source.preferSsh ? repo.sshUrl : repo.httpsUrl;
      return {
        id: `repo:${source.host}:${repo.fullName}`,
        make: cloning(s, url, leaf(repo.fullName)),
        kind: "project",
        label: repo.fullName,
        icon: repo.private ? <Lock size={ICON} /> : <BookMarked size={ICON} />,
        detail: repo.description ?? undefined,
        state: repo.private ? l10n.clonePrivate : undefined,
      };
    }),
  );
}

function reposView(s: State, typed: string, sources: Sources): LevelView {
  const listed = hostRepoRows(s, sources ?? []);
  const notes = (sources ?? []).filter((source) => source.error).map((source) => l10n.cloneSourceError(source.cli, source.error!));
  const empty =
    sources === undefined ? l10n.cloneReadingRepos : !sources || sources.length === 0 ? l10n.cloneSignInHint : listed.length > 0 ? l10n.cloneNoMatch : notes.length > 0 ? "" : l10n.cloneNoRepos;
  return { placeholder: l10n.cloneFilterRepos, rows: rank(listed, typed, []), notes, empty };
}

function linkView(s: State, typed: string): LevelView {
  const url = typed.trim();
  const name = nameFromLink(url);
  const rows: Item[] =
    isRepoLink(url) && name ? [{ id: "newProject:clone", kind: "command", label: l10n.paletteClone(name), icon: <Link size={ICON} />, detail: l10n.cloneInto(landsIn(s, name)), make: cloning(s, url, name) }] : [];
  return { placeholder: l10n.wsCloneLink, rows, notes: [], empty: l10n.paletteLinkHint };
}

function nameView(s: State, typed: string): LevelView {
  const name = typed.trim();
  const rows: Item[] = name
    ? [
        {
          id: "newProject:create",
          kind: "command",
          label: l10n.paletteCreate(name),
          icon: <FolderPlus size={ICON} />,
          detail: l10n.newProjectInto(landsIn(s, name)),
          make: { busy: l10n.paletteCreating(name), work: () => makeProject(name) },
        },
      ]
    : [];
  return { placeholder: l10n.paletteNamePlaceholder, rows, notes: [], empty: l10n.paletteNameHint };
}

/** The rows of [level] for what is typed, over the board as the palette opened on it. */
export function levelView(level: Level, s: State, typed: string, sources: Sources): LevelView {
  const filtered = (placeholder: string, items: Item[]): LevelView => ({ placeholder, rows: rank(items, typed, []), notes: [], empty: l10n.searchNoMatches });
  if ("actionsFor" in level) return filtered(l10n.paletteActionsFor(level.actionsFor.label), actionsOf(level.actionsFor));
  switch (level.page) {
    case "newThread":
      return filtered(l10n.paletteNewThreadPlaceholder, threadStarts(s));
    case "newProject":
      return filtered(l10n.paletteNewProjectPlaceholder, projectSources(s));
    case "repos":
      return reposView(s, typed, sources);
    case "link":
      return linkView(s, typed);
    case "name":
      return nameView(s, typed);
  }
}
