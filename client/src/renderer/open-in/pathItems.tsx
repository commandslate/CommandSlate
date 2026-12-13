import type { ReactNode } from "react";

import type { OpenInApp } from "../../shared/bridge.ts";
import { parent } from "../lib/paths.ts";
import { l10n } from "../l10n.ts";
import { getState, isRemoteThread, keptCopyOf, newTerminal, openFolder, openIn, saveHostCopy, type HostFile } from "../store.ts";
import { MenuItem, MenuSeparator } from "../ui/Menu.tsx";

/**
 * A right-click menu's rows for a file or folder on this machine: open it in
 * one of the machine's apps, show it in the file manager, copy its path.
 * Returned as plain rows, not a component, so a `ContextMenu` maps them to
 * native ones. `abs` is null when the checkout is not on this machine: only
 * the relative path is offered then. A file of a thread on another computer
 * ([host], files1) is copied here first and opened or shown as that copy,
 * and can be saved here; its folders stay there.
 */
export function pathItems(props: { abs: string | null; relative: string; dir: boolean; apps: OpenInApp[]; platform: string | undefined; host?: HostFile | null }): ReactNode[] {
  const { abs, relative, dir } = props;
  const s = getState();
  const host = !dir ? (props.host ?? null) : null;
  const remoteReason = isRemoteThread(s, s.threadId) && !host ? l10n.environments.localOnlyAction(l10n.environments.thisComputer) : undefined;
  // A path here, or this computer's copy of the file there.
  const here = async (): Promise<string | null> => (host ? keptCopyOf(host) : abs);
  const openWith = (app: OpenInApp | null) => void here().then((path) => (path ? openIn(app, [path]) : undefined));
  const rows: ReactNode[] = [];
  const thereName = s.threadId ? s.remoteThreadHosts[s.threadId]?.hostName : undefined;
  // A folder there opens in a terminal there: the panel's own, its shell on that computer.
  if (abs && dir && thereName)
    rows.push(
      <MenuItem key="terminal-there" data-action="open-terminal-there" onClick={() => void newTerminal(undefined, abs)}>
        {l10n.environments.terminalThere(thereName)}
      </MenuItem>,
    );
  if (abs) {
    // A file opens in an editor or its default app; a folder in an editor or a terminal.
    for (const app of props.apps.filter((a) => a.kind === "editor" || (dir && a.kind === "terminal"))) {
      rows.push(
        <MenuItem key={`app-${app.id}`} data-action={`open-in-${app.id}`} disabled={!!remoteReason} hint={remoteReason} onClick={() => openWith(app)}>
          {l10n.pathMenu.openIn(app.label)}
        </MenuItem>,
      );
    }
    if (!dir)
      rows.push(
        <MenuItem key="default" data-action="open-in-default" disabled={!!remoteReason} hint={remoteReason} onClick={() => openWith(null)}>
          {l10n.pathMenu.openInDefaultApp}
        </MenuItem>,
      );
    const folder = dir ? abs : parent(abs);
    if (folder)
      rows.push(
        <MenuItem
          key="reveal"
          data-action="reveal"
          disabled={!!remoteReason}
          hint={remoteReason}
          onClick={() => void (host ? keptCopyOf(host).then((copy) => copy && openFolder(parent(copy) ?? copy)) : openFolder(folder))}
        >
          {dir ? l10n.pathMenu.openFolder(props.platform) : l10n.pathMenu.reveal(props.platform)}
        </MenuItem>,
      );
    if (host)
      rows.push(
        <MenuItem key="save-copy" data-action="save-copy-here" onClick={() => void saveHostCopy(host)}>
          {l10n.environments.saveCopyHere}
        </MenuItem>,
      );
    rows.push(<MenuSeparator key="sep" />);
    rows.push(
      <MenuItem key="copy-path" data-action="copy-path" onClick={() => void navigator.clipboard.writeText(abs)}>
        {l10n.pathMenu.copyPath}
      </MenuItem>,
    );
  }
  if (relative)
    rows.push(
      <MenuItem key="copy-relative" data-action="copy-relative-path" onClick={() => void navigator.clipboard.writeText(relative)}>
        {l10n.pathMenu.copyRelativePath}
      </MenuItem>,
    );
  return rows;
}
