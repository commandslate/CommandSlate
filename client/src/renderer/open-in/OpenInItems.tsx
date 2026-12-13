import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";

import type { OpenInApp } from "../../shared/bridge.ts";
import { l10n } from "../l10n.ts";
import { getState, isRemoteThread, keptCopyOf, newTerminal, openIn, type HostFile } from "../store.ts";
import { MenuItem } from "../ui/Menu.tsx";
import styles from "./OpenInItems.module.scss";

/**
 * A menu's "Open in" rows for some paths: one per app this machine has
 * (`apps`, the store's `openInApps`), each with the app's own icon, then the
 * OS's default app for a file. [done] runs after a choice, to shut the menu.
 * Returned as plain rows, not a component, so a menu maps them to native ones
 * (macOS). Disabled with a reason when the active thread runs on a remote host.
 */
export function openInItems(props: {
  apps: OpenInApp[];
  paths: string[];
  /** A file opens in an editor or its default app; a checkout in a terminal too. */
  file?: boolean;
  done?: () => void;
  /** The one file, of a thread on another computer (files1): opened as this computer's copy of it. */
  host?: HostFile | null;
}): ReactNode[] {
  const done = props.done ?? (() => undefined);
  const s = getState();
  const host = props.file ? (props.host ?? null) : null;
  const remoteReason = isRemoteThread(s, s.threadId) && !host ? l10n.environments.localOnlyAction(l10n.environments.thisComputer) : undefined;
  const open = (app: OpenInApp | null) => {
    done();
    if (!host) return void openIn(app, props.paths);
    void keptCopyOf(host).then((copy) => (copy ? openIn(app, [copy]) : undefined));
  };
  // The file manager has its own row wherever a folder is listed.
  const apps = props.apps.filter((app) => app.kind === "editor" || (!props.file && app.kind === "terminal"));
  const rows: ReactNode[] = apps.map((app) => (
    <MenuItem
      key={app.id}
      icon={app.icon ? <img className={styles.logo} src={app.icon} alt="" /> : <ExternalLink size={14} />}
      data-action={`open-in-${app.id}`}
      disabled={!!remoteReason}
      hint={remoteReason}
      onClick={() => open(app)}
    >
      {l10n.openIn(app.label)}
    </MenuItem>
  ));
  if (props.file) {
    rows.push(
      <MenuItem
        key="default"
        icon={<ExternalLink size={14} />}
        data-action="open-in-default"
        disabled={!!remoteReason}
        hint={remoteReason}
        onClick={() => open(null)}
      >
        {l10n.openInDefaultApp}
      </MenuItem>,
    );
  }
  // A checkout there opens in a terminal there: the panel's own, its shell on that computer.
  const thereName = s.threadId ? s.remoteThreadHosts[s.threadId]?.hostName : undefined;
  const folder = props.paths.length === 1 ? props.paths[0] : undefined;
  if (!props.file && thereName && folder)
    rows.unshift(
      <MenuItem key="terminal-there" icon={<ExternalLink size={14} />} data-action="open-terminal-there" onClick={() => (done(), void newTerminal(undefined, folder))}>
        {l10n.environments.terminalThere(thereName)}
      </MenuItem>,
    );
  return rows;
}
