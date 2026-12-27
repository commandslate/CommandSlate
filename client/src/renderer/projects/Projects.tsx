// The Projects hub: where a thread begins. One question and the idea box that
// answers it, in the middle of the page; the project's folders and settings
// are quiet buttons at its foot. A project with no code yet offers folders from
// anywhere on this computer under the box. The Threads home, which is no project, has the
// question and the box alone.
import { Folder, FolderInput, FolderPlus, Settings2, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { within } from "../lib/paths.ts";
import { l10n } from "../l10n.ts";
import { askFor, canLinkFolders, openPalette, showWorkspaceSettings, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { FoldersDialog } from "./_components/FoldersDialog.tsx";
import { IdeaBox } from "./_components/IdeaBox.tsx";
import { useRemoteSync } from "./_lib/remoteSync.ts";
import styles from "./Projects.module.scss";

export function Projects() {
  const workspace = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir));
  const home = useStore((s) => s.machine?.home);
  const canAdd = useStore(canLinkFolders);
  const hasThreads = useStore((s) => s.threads.length > 0);
  const reports = useRemoteSync((s) => s.reports);
  // Open for the idea box's focus it was opened at: a row's New thread moves the focus there, which closes the folders.
  const focus = useStore((s) => s.idea.focus);
  const [foldersAt, setFoldersAt] = useState<number | null>(null);
  if (!workspace) return <EmptyState headline={l10n.noWorkspaces}>{l10n.noWorkspacesBody}</EmptyState>;
  // The Mod Space is only for making mods: it says so, and its box asks for nothing else.
  const modSpace = workspace.modSpace === true;
  // Threads with no project: a plain chat, so nothing of a project's is offered.
  const projectless = workspace.threadsHome === true;
  const about = modSpace ? l10n.modSpaceAbout : projectless ? l10n.projectless.newThreadHint : undefined;
  const greeting = l10n.emptyThread.greeting;
  const { folders, root } = workspace;
  // A project with nothing in it yet: the box sets it up, or it is given folders already on this computer.
  const fresh = !modSpace && !projectless && Boolean(root) && folders.length === 0;
  const adds = canAdd && !modSpace && !projectless && !workspace.mirroredFrom;
  const missing = workspace.missing?.length ?? 0;
  const warned = folders.filter((f) => (reports[f]?.problems.length ?? 0) > 0).length;
  const warning = missing > 0 ? l10n.addFolders.missingCount(missing) : warned > 0 ? l10n.hubFoldersWarned(warned) : null;
  const foldersLabel = modSpace ? l10n.modSpaceModCount(folders.length) : root && folders.every((f) => within(f, root) !== f) ? l10n.hubFacts(within(root, home), folders.length) : l10n.projectCount(folders.length);

  return (
    <div className={styles.scroll}>
      <div className={styles.hub}>
        <div className={styles.centre}>
          <header className={styles.head}>
            <h1 className={styles.ask}>{modSpace ? l10n.modSpaceAsk : projectless ? greeting.ask : greeting.askIn(workspace.label)}</h1>
            {about && <p className={styles.about}>{about}</p>}
          </header>
          <div className={styles.prompt}>
            {/* Keyed, so going between a project and the Threads home is a new box, which takes the keyboard and none of the other's chips. */}
            <IdeaBox key={projectless ? "threads" : "project"} folders={folders} modSpace={modSpace} projectless={projectless} firstRequest={fresh && !hasThreads} />
          </div>
          {fresh && adds && (
            <div className={styles.haveCode}>
              {l10n.addFolders.haveCode}
              <Button data-action="hub-add-folders" title={l10n.addFolders.why} onClick={() => askFor("addFolders")}>
                <FolderPlus size={14} />
                {l10n.addFolders.action}
              </Button>
            </div>
          )}
        </div>

        {!projectless && (
          <footer className={styles.foot}>
            {folders.length > 0 ? (
              <Button variant="quiet" className={styles.folders} data-action="hub-folders" onClick={() => setFoldersAt(focus)}>
                <Folder size={14} />
                <span className={styles.facts}>{foldersLabel}</span>
                {warning && (
                  <span className={styles.warned} role="img" title={warning} aria-label={warning}>
                    <TriangleAlert size={13} />
                  </span>
                )}
              </Button>
            ) : (
              <>
                {root && !modSpace && <span className={styles.facts}>{within(root, home)}</span>}
                <span className={styles.none}>{modSpace ? l10n.modSpaceNoMods : l10n.hubNoProjectsYet}</span>
              </>
            )}
            {folders.length > 0 && adds && (
              <Button variant="quiet" title={l10n.addFolders.why} aria-label={l10n.addFolders.action} data-action="hub-add-folders" onClick={() => askFor("addFolders")}>
                <FolderInput size={14} />
                <span className={styles.actionLabel}>{l10n.addFolders.action}</span>
              </Button>
            )}
            {/* A mod's folder is made by the agent that builds it. */}
            {root && !modSpace && (
              <Button variant="quiet" title={l10n.newProject} aria-label={l10n.newProject} data-action="new-project" onClick={() => openPalette("newProject")}>
                <FolderPlus size={14} />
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
              <Settings2 size={14} />
              <span className={styles.actionLabel}>{l10n.wsSettingsOpen}</span>
            </Button>
          </footer>
        )}
      </div>
      {foldersAt === focus && (
        <FoldersDialog title={modSpace ? l10n.modSpaceMods : l10n.projects} workspace={workspace} onClose={() => setFoldersAt(null)} />
      )}
    </div>
  );
}
