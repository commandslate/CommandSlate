// The Repositories menu: each of the open workspace's repos, and under it the
// Projects hub's deck tabs to open it on. Kept apart from `menu.ts`, which
// needs Electron, so the template can be tested on its own.
import type { MenuItemConstructorOptions } from "electron";

import { l10n } from "../renderer/l10n.ts";
import type { MenuCommand, MenuState, RepoSurface } from "../shared/bridge.ts";

type Item = MenuItemConstructorOptions;

/** The hub's tabs in the order a repo's submenu lists them. */
export const REPO_SURFACES: readonly RepoSurface[] = ["git", "checks", "prs", "files"];

const surfaceLabel = (surface: RepoSurface): string => {
  const text = l10n.menu;
  switch (surface) {
    case "git":
      return text.repoSourceControl;
    case "checks":
      return text.repoChecks;
    case "prs":
      return text.repoPullRequests;
    case "files":
      return text.repoFiles;
  }
};

/** Repositories > repo > Source Control | Checks | Pull Requests | Files; null with no workspace open. */
export function repositoriesMenu(state: MenuState, run: (command: MenuCommand) => void): Item | null {
  if (!state.board) return null;
  const submenu: Item[] =
    state.repos.length > 0
      ? state.repos.map(({ folder, name }) => ({
          label: name,
          submenu: REPO_SURFACES.map((surface): Item => ({ label: surfaceLabel(surface), click: () => run({ kind: "repoSurface", folder, surface }) })),
        }))
      : [{ label: l10n.menu.noRepositories, enabled: false }];
  return { label: l10n.menu.repositories, submenu };
}
