// The project's folders, opened from the hub's foot: a row each, with its
// sync warnings, Fetch all over them, and a click that opens its deck.
import { RefreshCw } from "lucide-react";
import { useEffect, useRef } from "react";

import type { RemoteSyncedReply } from "../../../engine/wire.ts";
import { within } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { deckShown, hubDeckReadable, showHubProject, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { fixWithAgent, syncAllRemotes, syncRemote, syncWarnings, useRemoteSync } from "../_lib/remoteSync.ts";
import styles from "./FoldersDialog.module.scss";
import { ProjectRow } from "./ProjectRow.tsx";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A repo with a remote, as its last sync read it; before one, it may be. */
const syncable = (report: RemoteSyncedReply | undefined) => !report || (report.isRepo && report.hasRemote);

export function FoldersDialog(props: { title: string; folders: string[]; root?: string; onClose: () => void }) {
  const { onClose } = props;
  const threads = useStore((s) => s.threads);
  const home = useStore((s) => s.machine?.home);
  const canSync = useStore((s) => s.status?.capabilities?.includes("sync1") ?? false);
  const sync = useRemoteSync((s) => s);
  const deckReadable = useStore(hubDeckReadable);
  const hubFolder = useStore((s) => s.hubFolder);
  const deckOpen = useStore(deckShown);
  // The dialog hears Escape only with the focus inside it.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => list.current?.focus(), []);

  const open = threads.filter((t) => !t.archivedAt);
  const on = (folder: string) => open.filter((t) => (t.folders ?? []).some((f) => same(f, folder)));
  const lastActive = (folder: string) => {
    const times = on(folder)
      .map((t) => Date.parse(t.lastActiveAt ?? t.createdAt ?? ""))
      .filter((at) => !Number.isNaN(at));
    return times.length > 0 ? Math.max(...times) : undefined;
  };
  return (
    <Dialog
      title={props.title}
      wide
      className={styles.dialog}
      onClose={onClose}
      actions={
        canSync && (
          <Button variant="quiet" data-action="sync-all" title={l10n.projectsSyncAllTooltip} disabled={sync.sweeping} onClick={syncAllRemotes}>
            <RefreshCw size={13} className={sync.sweeping ? styles.spinning : undefined} />
            {l10n.projectsSyncAll}
          </Button>
        )
      }
    >
      <div ref={list} className={styles.list} tabIndex={-1}>
        {props.folders.map((folder) => {
          const report = sync.reports[folder];
          return (
            <ProjectRow
              key={folder}
              folder={folder}
              shown={within(within(folder, props.root), home)}
              threads={on(folder).length}
              lastActive={lastActive(folder)}
              syncing={sync.syncing.includes(folder)}
              syncWarnings={syncWarnings(report)}
              syncDetail={report?.errorText ?? undefined}
              onSync={canSync && syncable(report) ? () => syncRemote(folder) : undefined}
              onFix={(report?.problems.length ?? 0) > 0 ? () => (onClose(), void fixWithAgent(folder)) : undefined}
              onSelect={deckReadable ? () => (onClose(), showHubProject(folder)) : undefined}
              selected={deckOpen && hubFolder === folder}
            />
          );
        })}
      </div>
    </Dialog>
  );
}
