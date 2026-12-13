// The Projects hub: where a thread begins. The workspace's name and
// folders, the idea box a request is typed into, then each folder as a row
// that opens its Explorer and Source Control in the deck beside the hub.
import { FolderPlus, RefreshCw, Settings2 } from "lucide-react";

import type { RemoteSyncedReply } from "../../engine/wire.ts";
import { within } from "../lib/paths.ts";
import { l10n } from "../l10n.ts";
import { deckShown, hubDeckReadable, openPalette, showHubProject, showWorkspaceSettings, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Count } from "../ui/Count.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Eyebrow } from "../ui/Eyebrow.tsx";
import { Note } from "../ui/Text.tsx";
import { IdeaBox } from "./_components/IdeaBox.tsx";
import { ProjectRow } from "./_components/ProjectRow.tsx";
import { fixWithAgent, syncAllRemotes, syncRemote, syncWarnings, useRemoteSync } from "./_lib/remoteSync.ts";
import styles from "./Projects.module.scss";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A repo with a remote, as its last sync read it; before one, it may be. */
const syncable = (report: RemoteSyncedReply | undefined) => !report || (report.isRepo && report.hasRemote);

export function Projects() {
  const workspace = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir));
  const threads = useStore((s) => s.threads);
  const home = useStore((s) => s.machine?.home);
  const canSync = useStore((s) => s.status?.capabilities?.includes("sync1") ?? false);
  const sync = useRemoteSync((s) => s);
  const deckReadable = useStore(hubDeckReadable);
  const hubFolder = useStore((s) => s.hubFolder);
  const deckOpen = useStore(deckShown);
  if (!workspace) return <EmptyState headline={l10n.noWorkspaces}>{l10n.noWorkspacesBody}</EmptyState>;
  // The Mod Space is only for making mods: it says so, and its box asks for nothing else.
  const modSpace = workspace.modSpace === true;

  const open = threads.filter((t) => !t.archivedAt);
  const on = (folder: string) => open.filter((t) => (t.folders ?? []).some((f) => same(f, folder)));
  const threadsOn = (folder: string) => on(folder).length;
  const lastActive = (folder: string) => {
    const times = on(folder)
      .map((t) => Date.parse(t.lastActiveAt ?? t.createdAt ?? ""))
      .filter((at) => !Number.isNaN(at));
    return times.length > 0 ? Math.max(...times) : undefined;
  };
  return (
    <div className={styles.scroll}>
      <div className={styles.hub}>
        <header className={styles.head}>
          <div className={styles.title}>
            <h1 className={styles.name}>{workspace.label}</h1>
            <div className={styles.facts}>
              {modSpace
                ? l10n.modSpaceAbout
                : workspace.root
                  ? l10n.hubFacts(within(workspace.root, home), workspace.folders.length)
                  : l10n.projectCount(workspace.folders.length)}
            </div>
          </div>
          <div className={styles.actions}>
            {/* A mod's folder is made by the agent that builds it. */}
            {workspace.root && !modSpace && (
              <Button variant="quiet" title={l10n.newProject} aria-label={l10n.newProject} data-action="new-project" onClick={() => openPalette("newProject")}>
                <FolderPlus size={15} />
                <span className={styles.actionLabel}>{l10n.newProject}</span>
              </Button>
            )}
            {/* Its name, folders, default agent and accounts, in one place. */}
            <Button
              variant="quiet"
              title={l10n.wsSettingsOpen}
              aria-label={l10n.wsSettingsOpen}
              data-action="space-settings"
              onClick={() => showWorkspaceSettings(workspace.workspaceDir)}
            >
              <Settings2 size={15} />
              <span className={styles.actionLabel}>{l10n.wsSettingsOpen}</span>
            </Button>
          </div>
        </header>

        <IdeaBox folders={workspace.folders} modSpace={modSpace} />

        <section className={styles.section}>
          <div className={styles.listHead}>
            <Eyebrow>{modSpace ? l10n.modSpaceMods : l10n.projects}</Eyebrow>
            <Count value={workspace.folders.length} />
            {/* Fetch all sits over the rows it fetches. */}
            {canSync && (
              <Button
                variant="quiet"
                className={styles.syncAll}
                data-action="sync-all"
                title={l10n.projectsSyncAllTooltip}
                disabled={sync.sweeping}
                onClick={syncAllRemotes}
              >
                <RefreshCw size={13} className={sync.sweeping ? styles.spinning : undefined} />
                {l10n.projectsSyncAll}
              </Button>
            )}
          </div>
          {/* Folders are added from the head's New project and Configure space folders. */}
          {workspace.folders.length === 0 && <Note>{modSpace ? l10n.modSpaceNoMods : l10n.hubNoProjectsYet}</Note>}
          {workspace.folders.length > 0 && (
            <div className={styles.list}>
              {workspace.folders.map((folder) => (
                <ProjectRow
                  key={folder}
                  folder={folder}
                  shown={within(within(folder, workspace.root), home)}
                  threads={threadsOn(folder)}
                  lastActive={lastActive(folder)}
                  syncing={sync.syncing.includes(folder)}
                  syncWarnings={syncWarnings(sync.reports[folder])}
                  syncDetail={sync.reports[folder]?.errorText ?? undefined}
                  onSync={canSync && syncable(sync.reports[folder]) ? () => syncRemote(folder) : undefined}
                  onFix={(sync.reports[folder]?.problems.length ?? 0) > 0 ? () => void fixWithAgent(folder) : undefined}
                  onSelect={deckReadable ? () => showHubProject(folder) : undefined}
                  selected={deckOpen && hubFolder === folder}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
