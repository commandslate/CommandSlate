// The Projects hub: where a thread begins. One question and the idea box that
// answers it, in the middle of the page; the project's folders and settings
// are quiet buttons at its foot. The Threads home, which is no project, has the
// question and the box alone.
import { Folder, FolderPlus, Settings2, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { within } from "../lib/paths.ts";
import { l10n } from "../l10n.ts";
import { openPalette, showWorkspaceSettings, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { FoldersDialog } from "./_components/FoldersDialog.tsx";
import { IdeaBox } from "./_components/IdeaBox.tsx";
import { useRemoteSync } from "./_lib/remoteSync.ts";
import styles from "./Projects.module.scss";

export function Projects() {
  const workspace = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir));
  const home = useStore((s) => s.machine?.home);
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
  const warned = folders.filter((f) => (reports[f]?.problems.length ?? 0) > 0).length;
  const foldersLabel = modSpace ? l10n.modSpaceModCount(folders.length) : root ? l10n.hubFacts(within(root, home), folders.length) : l10n.projectCount(folders.length);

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
            <IdeaBox key={projectless ? "threads" : "project"} folders={folders} modSpace={modSpace} projectless={projectless} />
          </div>
        </div>

        {!projectless && (
          <footer className={styles.foot}>
            {folders.length > 0 ? (
              <Button variant="quiet" className={styles.folders} data-action="hub-folders" onClick={() => setFoldersAt(focus)}>
                <Folder size={14} />
                <span className={styles.facts}>{foldersLabel}</span>
                {warned > 0 && (
                  <span className={styles.warned} role="img" title={l10n.hubFoldersWarned(warned)} aria-label={l10n.hubFoldersWarned(warned)}>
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
        <FoldersDialog title={modSpace ? l10n.modSpaceMods : l10n.projects} folders={folders} root={root} onClose={() => setFoldersAt(null)} />
      )}
    </div>
  );
}
