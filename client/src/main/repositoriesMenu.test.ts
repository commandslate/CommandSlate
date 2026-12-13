import assert from "node:assert/strict";
import { test } from "node:test";

import type { MenuItemConstructorOptions } from "electron";

import { l10n } from "../renderer/l10n.ts";
import type { MenuCommand, MenuState } from "../shared/bridge.ts";
import { repoNames } from "../shared/repoNames.ts";
import { repositoriesMenu } from "./repositoriesMenu.ts";

const state = (more: Partial<MenuState> = {}): MenuState => ({ keys: {}, board: true, workspaces: [], repos: [], ...more });
const submenu = (item: MenuItemConstructorOptions | null) => (item?.submenu ?? []) as MenuItemConstructorOptions[];
const click = (item: MenuItemConstructorOptions) => (item.click as () => void)();

test("with no workspace open there is no Repositories menu", () => {
  assert.equal(repositoriesMenu(state({ board: false, repos: repoNames(["/code/api"]) }), () => {}), null);
});

test("a workspace with no folders says so on a row that does nothing", () => {
  const menu = repositoriesMenu(state(), () => {});
  assert.equal(menu?.label, l10n.menu.repositories);
  assert.deepEqual(
    submenu(menu).map((row) => [row.label, row.enabled]),
    [[l10n.menu.noRepositories, false]],
  );
});

test("each repo, one alone too, opens on the hub's four tabs in workspace order", () => {
  const ran: MenuCommand[] = [];
  const menu = repositoriesMenu(state({ repos: repoNames(["/code/web", "/code/api"]) }), (command) => ran.push(command));
  const repos = submenu(menu);
  assert.deepEqual(
    repos.map((row) => row.label),
    ["web", "api"],
  );
  for (const repo of repos) {
    assert.deepEqual(
      submenu(repo).map((row) => row.label),
      [l10n.menu.repoSourceControl, l10n.menu.repoChecks, l10n.menu.repoPullRequests, l10n.menu.repoFiles],
    );
    for (const row of submenu(repo)) click(row);
  }
  assert.deepEqual(ran, [
    { kind: "repoSurface", folder: "/code/web", surface: "git" },
    { kind: "repoSurface", folder: "/code/web", surface: "checks" },
    { kind: "repoSurface", folder: "/code/web", surface: "prs" },
    { kind: "repoSurface", folder: "/code/web", surface: "files" },
    { kind: "repoSurface", folder: "/code/api", surface: "git" },
    { kind: "repoSurface", folder: "/code/api", surface: "checks" },
    { kind: "repoSurface", folder: "/code/api", surface: "prs" },
    { kind: "repoSurface", folder: "/code/api", surface: "files" },
  ]);

  const one = submenu(repositoriesMenu(state({ repos: repoNames(["/code/api"]) }), () => {}));
  assert.equal(one.length, 1);
  assert.equal(submenu(one[0]!).length, 4);
});

test("repos are named by their folder, and ones sharing a name by their parent too", () => {
  assert.deepEqual(repoNames(["/work/api", "/code/web/", "/oss/api", "C:\\src\\tools"]), [
    { folder: "/work/api", name: "work/api" },
    { folder: "/code/web/", name: "web" },
    { folder: "/oss/api", name: "oss/api" },
    { folder: "C:\\src\\tools", name: "tools" },
  ]);
});
