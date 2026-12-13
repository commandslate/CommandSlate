import { AppWindow, BrushCleaning, ChevronDown, ChevronRight, ChevronsUpDown, CircleCheckBig, Copy, Ellipsis, Focus, Folder, FolderCog, FolderGit2, FolderInput, FolderOpen, GitFork, GitPullRequest, LayoutGrid, LayoutList, Monitor, MonitorCheck, MonitorDown, Plus, Puzzle, Settings2, Sparkles, SquarePen, Trash2, UserPlus } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { OpenInApp, RepoSurface } from "../../../shared/bridge.ts";
import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { useSpacePageSwitches, type NavPage } from "../../plugins/_components/PluginNavRows.tsx";
import { setPluginPageShownIn } from "../../plugins/_lib/switches.ts";
import { openFolder, openIn, useStore, type Workspace } from "../../store.ts";
import { Dot } from "../../ui/Dot.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, Menu, MenuItem, MenuSeparator, MenuSub } from "../../ui/Menu.tsx";
import { WorkspaceTile } from "../../workspaces/_components/WorkspaceTile.tsx";
import styles from "./SpaceHead.module.scss";

const ICON = 14;

/** What a space's head can do; an absent one is not offered. */
export type SpaceActions = {
  open: () => void;
  /** Folds its rows away, or opens them again. */
  fold?: () => void;
  /** Starts space focus on this space (the rest hidden in a fold above the Archive), or, [on] (it is the focus), leaves it; absent with one space. */
  only?: { on: boolean; run: () => void };
  newThread: () => void;
  /** Opens the space and asks for a new thread group's name in its list (tgrp1); absent on an engine without groups. */
  newGroup?: () => void;
  newTeammate?: () => void;
  /** Its repos' folders, each a submenu under Repositories; none leaves Repositories off. */
  repos: string[];
  /** Opens the space and starts a thread on [folder] alone. */
  newThreadOn: (folder: string) => void;
  /** Opens the space's hub with [folder]'s deck on [surface]; absent when the engine cannot read a folder with no thread. */
  showRepo?: (folder: string, surface: RepoSurface) => void;
  /** Absent for a space with no root folder. */
  chooseRepos?: () => void;
  changeRoot: () => void;
  reveal?: () => void;
  copyRoot?: () => void;
  settings: () => void;
  remove: () => void;
  /** How many of its threads are idle (spaceList's idleThreads), and the question that closes them; disabled at none. */
  closeIdle?: { count: number; run: () => void };
  /** Opens the question that frees the space's worktrees; absent while the engine is not up. */
  cleanUp?: () => void;
  /**
   * Whether the space shows on paired computers: true or false as chosen, null for Auto (the Run on pick).
   * Absent with no computer paired, in a space mirrored from another computer, or before it is read.
   * [shown]: the space is visible on a connected paired computer now; the row's mark shows only then, the menu always.
   */
  sharing?: { value: boolean | null; shown: boolean; set: (next: boolean | null) => void };
};

/** A mod page's row under this space, ticked while it shows there; [toggle] shows or hides it in this space alone. */
type ModSwitch = { page: NavPage; shown: boolean; toggle: () => void };

/** What the repo rows need from this machine: the apps a folder opens in, and the file manager's name. */
type Machine = { apps: OpenInApp[]; platform: string | undefined };

/**
 * The space's menu, the same from its … button and its right-click; [done] shuts it first. Called as a
 * function, not drawn as a component, so the right-click menu holds the MenuItems themselves: a native
 * menu (macOS) maps only those.
 */
function spaceMenuItems(a: SpaceActions, machine: Machine, done: (run: () => void) => () => void, mods: ModSwitch[]) {
  const item = (action: string, icon: ReactNode, label: string, run: (() => void) | undefined, danger?: boolean, key?: string) =>
    run && (
      <MenuItem key={key} icon={icon} data-action={action} danger={danger} onClick={done(run)}>
        {label}
      </MenuItem>
    );
  const m = l10n.spaceMenu;
  const p = l10n.pathMenu;
  // A folder opens in an editor or a terminal, as a project's own right-click (`pathItems`).
  const apps = machine.apps.filter((app) => app.kind === "editor" || app.kind === "terminal");
  const showRepo = a.showRepo;
  const sharing = a.sharing;
  return (
    <>
      {item("open-space", <LayoutGrid size={ICON} />, m.openHub, a.open)}
      {item("space-new-thread", <SquarePen size={ICON} />, m.newThread, a.newThread)}
      {item("space-new-group", <LayoutList size={ICON} />, l10n.threadGroup.newGroup, a.newGroup)}
      {item("space-new-teammate", <UserPlus size={ICON} />, m.newTeammate, a.newTeammate)}
      {a.only &&
        (a.only.on
          ? item("leave-space-focus",<ChevronsUpDown size={ICON} />, m.showAll, a.only.run)
          : item("only-this-space", <Focus size={ICON} />, m.only, a.only.run))}
      <MenuSeparator />
      {a.repos.length > 0 && (
        <MenuSub icon={<FolderGit2 size={ICON} />} label={m.repos} data-action="space-repos">
          {a.repos.map((folder) => (
            <MenuSub key={folder} icon={<Folder size={ICON} />} label={leaf(folder)} data-action="space-repo">
              {item("repo-new-thread", <SquarePen size={ICON} />, m.newThread, () => a.newThreadOn(folder))}
              <MenuSeparator />
              {showRepo && (
                <>
                  {item("repo-source-control", <GitFork size={ICON} />, l10n.menu.repoSourceControl, () => showRepo(folder, "git"))}
                  {item("repo-checks", <CircleCheckBig size={ICON} />, l10n.menu.repoChecks, () => showRepo(folder, "checks"))}
                  {item("repo-pull-requests", <GitPullRequest size={ICON} />, l10n.menu.repoPullRequests, () => showRepo(folder, "prs"))}
                  <MenuSeparator />
                </>
              )}
              {apps.map((app) => item(`open-in-${app.id}`, <AppWindow size={ICON} />, p.openIn(app.label), () => void openIn(app, [folder]), false, app.id))}
              {item("repo-reveal", <FolderOpen size={ICON} />, p.openFolder(machine.platform), () => openFolder(folder))}
              {item("repo-copy-path", <Copy size={ICON} />, p.copyPath, () => void navigator.clipboard.writeText(folder).catch(() => undefined))}
            </MenuSub>
          ))}
        </MenuSub>
      )}
      {mods.length > 0 && (
        <MenuSub icon={<Puzzle size={ICON} />} label={m.mods} data-action="space-mods">
          {mods.map(({ page, shown, toggle }) => (
            <MenuItem key={page.target} checked={shown} data-action="space-mod-page" onClick={done(toggle)}>
              {page.page.title}
            </MenuItem>
          ))}
        </MenuSub>
      )}
      {sharing && (
        <MenuSub icon={<Monitor size={ICON} />} label={m.sharing} data-action="space-sharing">
          {(
            [
              [true, m.sharingOn, m.sharingOnHint, "on"],
              [false, m.sharingOff, m.sharingOffHint, "off"],
              [null, m.sharingAuto, m.sharingAutoHint, "auto"],
            ] as const
          ).map(([value, label, hint, key]) => (
            <MenuItem key={key} checked={sharing.value === value} hint={hint} data-action={`space-sharing-${key}`} onClick={done(() => sharing.set(value))}>
              {label}
            </MenuItem>
          ))}
        </MenuSub>
      )}
      {item("choose-repos", <FolderCog size={ICON} />, m.chooseRepos, a.chooseRepos)}
      {item("change-root", <FolderInput size={ICON} />, m.changeRoot, a.changeRoot)}
      {item("reveal-root", <FolderOpen size={ICON} />, m.reveal, a.reveal)}
      {item("copy-root", <Copy size={ICON} />, m.copyRoot, a.copyRoot)}
      <MenuSeparator />
      {a.closeIdle && (
        <MenuItem
          icon={<BrushCleaning size={ICON} />}
          data-action="close-idle-threads"
          disabled={a.closeIdle.count === 0}
          hint={a.closeIdle.count === 0 ? m.closeIdleNone : undefined}
          onClick={done(a.closeIdle.run)}
        >
          {m.closeIdle(a.closeIdle.count)}
        </MenuItem>
      )}
      {item("clean-up-space", <Sparkles size={ICON} />, m.cleanUp, a.cleanUp)}
      {item("workspace-settings", <Settings2 size={ICON} />, m.settings, a.settings)}
      {item("remove-workspace", <Trash2 size={ICON} />, m.remove, a.remove, true)}
    </>
  );
}

/**
 * A space's head in the list: its tile, name and working light, which open
 * the space and its projects hub. A closed space counts what waits on the
 * operator there. While pointed at, an add (new thread or teammate there) and
 * a … with the rest of its menu, which a right-click opens too. Only the space
 * on screen is open, highlighted, with a fold that shows on hover or while
 * folded.
 */
/** What the space's menu reads from the machine and the plugins, for [workspace]. */
function useSpaceMenu(workspace: Workspace): { machine: Machine; mods: ModSwitch[] } {
  const apps = useStore((s) => s.openInApps);
  const platform = useStore((s) => s.machine?.platform);
  const mods: ModSwitch[] = useSpacePageSwitches(workspace.name).map(({ page, shown }) => ({
    page,
    shown,
    toggle: () => void setPluginPageShownIn(page.plugin, page.page.id, workspace.name, !shown).catch(() => undefined),
  }));
  return { machine: { apps, platform }, mods };
}

/** A space's usual menu as a right-click at [at], for a row that is not its head (the space focus fold's). */
export function SpaceContextMenu(props: { workspace: Workspace; actions: SpaceActions; at: { x: number; y: number }; onClose: () => void }) {
  const { machine, mods } = useSpaceMenu(props.workspace);
  return (
    <ContextMenu at={props.at} onClose={props.onClose} data-panel="space-menu">
      {spaceMenuItems(props.actions, machine, (run) => run, mods)}
    </ContextMenu>
  );
}

export function SpaceHead(props: { workspace: Workspace; current: boolean; working: boolean; folded: boolean; waiting: number; actions: SpaceActions }) {
  const { workspace, actions } = props;
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const { machine, mods } = useSpaceMenu(workspace);
  return (
    <div
      className={styles.head}
      aria-current={props.current}
      data-folded={props.folded ? "" : undefined}
      data-menu={menuAt ? "" : undefined}
      data-space={workspace.name}
      onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
    >
      <button className={styles.open} title={l10n.spaceOpenHub(workspace.label)} data-action="open-space" onClick={actions.open}>
        <WorkspaceTile workspace={workspace} size={20} />
        <span className={styles.name}>{workspace.label}</span>
        {workspace.mirroredFrom && (
          <span className={styles.sharedFrom} title={l10n.spaceMenu.sharedFrom(workspace.mirroredFrom)} data-space-shared-from={workspace.mirroredFrom}>
            <MonitorDown size={13} />
          </span>
        )}
        {actions.sharing?.shown && (
          <span className={styles.sharing} title={l10n.spaceMenu.sharingShown} data-space-sharing="on">
            <MonitorCheck size={13} />
          </span>
        )}
        {props.working && <Dot state="working" />}
        {props.waiting > 0 && (
          <span className={styles.waiting} title={l10n.spaceWaiting(props.waiting)} data-space-waiting={props.waiting}>
            {props.waiting}
          </span>
        )}
      </button>
      <span className={styles.actions}>
        {actions.newTeammate ? (
          <Menu
            right
            trigger={(opened, toggle) => (
              <IconButton title={l10n.spaceAdd(workspace.label)} aria-expanded={opened} data-action="space-add" onClick={toggle}>
                <Plus size={15} />
              </IconButton>
            )}
          >
            {(shut) => (
              <>
                <MenuItem icon={<SquarePen size={ICON} />} data-action="space-new-thread" onClick={() => (shut(), actions.newThread())}>
                  {l10n.spaceMenu.newThread}
                </MenuItem>
                <MenuItem icon={<UserPlus size={ICON} />} data-action="space-new-teammate" onClick={() => (shut(), actions.newTeammate?.())}>
                  {l10n.spaceMenu.newTeammate}
                </MenuItem>
              </>
            )}
          </Menu>
        ) : (
          <IconButton title={l10n.spaceNewThread(workspace.label)} data-action="space-new-thread" onClick={actions.newThread}>
            <Plus size={15} />
          </IconButton>
        )}
        <Menu
          right
          trigger={(opened, toggle) => (
            <IconButton title={l10n.spaceMore(workspace.label)} aria-expanded={opened} data-action="space-more" onClick={toggle}>
              <Ellipsis size={15} />
            </IconButton>
          )}
        >
          {(shut) => spaceMenuItems(actions, machine, (run) => () => (shut(), run()), mods)}
        </Menu>
      </span>
      {actions.fold && (
        <IconButton className={styles.fold} title={props.folded ? l10n.spaceUnfold(workspace.label) : l10n.spaceFold(workspace.label)} aria-expanded={!props.folded} data-action="fold-space" onClick={actions.fold}>
          {props.folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        </IconButton>
      )}
      {/* The context menu shuts itself on any click inside it. */}
      {menuAt && <SpaceContextMenu workspace={workspace} actions={actions} at={menuAt} onClose={() => setMenuAt(null)} />}
    </div>
  );
}
