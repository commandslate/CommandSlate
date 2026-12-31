// The app's menus: the system menu bar on macOS, the window's own bar
// elsewhere. An item that needs the page hands it a command; the standard
// ones (Quit, Hide, the clipboard, the window) are the platform's.
import { app, Menu, type MenuItemConstructorOptions } from "electron";

import { l10n } from "../renderer/l10n.ts";
import { CHANNEL, type MenuCommand, type MenuState } from "../shared/bridge.ts";
import { on, windowOf } from "./handlers.ts";
import { repositoriesMenu } from "./repositoriesMenu.ts";
import { checkForUpdatesFromMenu } from "./updates.ts";

type Item = MenuItemConstructorOptions;

const RULE: Item = { type: "separator" };

/** View > Open in Browser, which the main process carries out itself (`main.ts`). */
let openInBrowser: () => void = () => {};
export function setOpenInBrowser(run: () => void): void {
  openInBrowser = run;
}

/** Draws the menus for `state`; `run` carries a chosen item to the focused window. */
export function setAppMenu(state: MenuState, run: (command: MenuCommand) => void): void {
  const mac = process.platform === "darwin";
  const text = l10n.menu;
  const item = (label: string, kind: Exclude<MenuCommand["kind"], "workspace" | "repoSurface">, more: Item = {}): Item => ({ label, click: () => run({ kind }), ...more });

  const settings = item(text.settings, "settings", { accelerator: "CmdOrCtrl+," });
  const checkUpdates: Item = { label: text.checkForUpdates, click: () => void checkForUpdatesFromMenu() };

  const appMenu: Item = {
    label: l10n.appName,
    submenu: [{ role: "about" }, checkUpdates, RULE, settings, RULE, { role: "services" }, RULE, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, RULE, { role: "quit" }],
  };
  const file: Item = {
    label: text.file,
    submenu: [
      item(text.newWorkspace, "newWorkspace"),
      // Sharing a workspace is not in this client yet; the item says where it will be.
      { label: text.openShared, enabled: false },
      // Off the Mac there is no app menu, so its items live here.
      ...(mac ? [] : [RULE, settings, RULE, { role: "quit" } as Item]),
    ],
  };
  const edit: Item = {
    label: text.edit,
    submenu: [{ role: "undo" }, { role: "redo" }, RULE, { role: "cut" }, { role: "copy" }, { role: "paste" }, RULE, { role: "selectAll" }],
  };
  const view: Item = {
    label: text.view,
    submenu: [
      // Off the Mac the window answers these two chords itself, so a focused
      // terminal keeps Ctrl+K (kill-line) and Ctrl+P (history); the items only show them.
      item(text.palette, "palette", { accelerator: state.keys.palette, registerAccelerator: mac, enabled: state.board }),
      item(text.projects, "projects", { accelerator: state.keys.projects, registerAccelerator: mac, enabled: state.board }),
      item(text.search, "search", { accelerator: state.keys.search, enabled: state.board }),
      item(text.sourceControl, "sourceControl", { accelerator: state.keys.sourceControl, enabled: state.board }),
      item(text.explorer, "explorer", { accelerator: state.keys.explorer, enabled: state.board }),
      item(text.turnDiffs, "turnDiffs", { accelerator: state.keys.turnDiffs, enabled: state.board }),
      item(text.browser, "browser", { accelerator: state.keys.browser, enabled: state.board }),
      // Off the Mac the window answers it, so a focused terminal keeps Ctrl+J.
      item(text.deckTerminal, "deckTerminal", { accelerator: state.keys.deckTerminal, registerAccelerator: mac, enabled: state.board }),
      RULE,
      item(text.worktrees, "worktrees", { enabled: state.board }),
      RULE,
      item(text.captureScreenshot, "capture", { accelerator: state.keys.capture }),
      RULE,
      item(text.scaleReset, "scaleReset", { accelerator: "CmdOrCtrl+0" }),
      item(text.scaleUp, "scaleUp", { accelerator: "CmdOrCtrl+Plus" }),
      // The same key without Shift, which is what most people press.
      item(text.scaleUp, "scaleUp", { accelerator: "CmdOrCtrl+=", visible: false }),
      item(text.scaleDown, "scaleDown", { accelerator: "CmdOrCtrl+-" }),
      RULE,
      { label: text.openInBrowser, click: () => openInBrowser() },
    ],
  };
  const terminal: Item = {
    label: text.terminal,
    submenu: [item(text.newTerminal, "newTerminal"), item(text.toggleTerminal, "toggleTerminal")],
  };
  const workspaces: Item = {
    label: text.workspaces,
    submenu: [
      ...(state.workspaces.length > 0
        ? state.workspaces.map(
            (workspace): Item => ({
              label: workspace.name,
              type: "checkbox",
              checked: workspace.active,
              click: () => run({ kind: "workspace", dir: workspace.dir }),
            }),
          )
        : [{ label: text.noWorkspaces, enabled: false } as Item]),
      RULE,
      item(text.addWorkspace, "newWorkspace"),
      { label: text.share, enabled: false },
    ],
  };
  const repositories = repositoriesMenu(state, run);
  const window: Item = {
    label: text.window,
    submenu: [{ role: "minimize" }, { role: "zoom" }, RULE, { role: "front" }],
  };
  const help: Item = {
    label: text.help,
    submenu: [{ label: text.about, click: () => app.showAboutPanel() }, checkUpdates],
  };

  Menu.setApplicationMenu(Menu.buildFromTemplate([...(mac ? [appMenu] : []), file, edit, view, ...(state.board ? [terminal] : []), workspaces, ...(repositories ? [repositories] : []), window, help]));
}

/**
 * Linux and Windows hide the menu bar under the app's own title bar (`titleBar.ts`), so
 * the sidebar's Menu button opens the same menus as one popup under it.
 */
export function serveMenuButton(): void {
  on(CHANNEL.popupMenu, (caller, x: unknown, y: unknown) => {
    if ((process.platform !== "linux" && process.platform !== "win32") || typeof x !== "number" || typeof y !== "number") return;
    // A browser tab has no window for the menu to open over.
    const window = windowOf(caller);
    const menu = Menu.getApplicationMenu();
    if (!window || caller.kind !== "window" || !menu) return;
    // The page measures in its own pixels; the popup wants the window's, which differ when zoomed.
    const zoom = caller.sender.getZoomFactor();
    menu.popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom) });
  });
}
