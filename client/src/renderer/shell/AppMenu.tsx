import { Suspense, useEffect } from "react";

import { lazyNamed } from "../lib/lazy.tsx";
import { Palette } from "../palette/Palette.tsx";
import { SearchModal } from "../search/SearchModal.tsx";
import { WorktreesDialog } from "../source-control/_components/WorktreesDialog.tsx";
import { closeAsking, drawMenu, menuState, showWorkspaceSettings, useStore } from "../store.ts";
import { ImportConversationsDialog } from "../workspaces/ImportConversationsDialog.tsx";
import { AddFolders, OpenFolder } from "../workspaces/_components/AddFolders.tsx";
import { NewProjectDialog } from "../workspaces/NewProject.tsx";
import { WorkspaceSettingsDialog } from "../workspaces/WorkspaceSettingsDialog.tsx";

const Insights = lazyNamed(() => import("../insights/Insights.tsx"), "Insights");

/**
 * The window's half of the menu bar: it tells the main process what to draw
 * whenever that moves, and shows the dialog an item asked for.
 */
export function AppMenu() {
  // One string, so the effect runs when the menu would read differently and not on every store change.
  const drawn = useStore((s) => JSON.stringify(menuState(s)));
  const asking = useStore((s) => s.asking);
  const configured = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceSettingsFor));
  useEffect(() => drawMenu(JSON.parse(drawn)), [drawn]);

  if (configured) return <WorkspaceSettingsDialog key={configured.workspaceDir} workspace={configured} onClose={() => showWorkspaceSettings(null)} />;
  if (asking === "palette") return <Palette onClose={closeAsking} />;
  if (asking === "search") return <SearchModal onClose={closeAsking} />;
  if (asking === "worktrees") return <WorktreesDialog onClose={closeAsking} />;
  if (asking === "newSpace") return <NewProjectDialog onClose={closeAsking} />;
  if (asking === "openFolder") return <OpenFolder onDone={closeAsking} />;
  if (asking === "addFolders") return <AddFolders onDone={closeAsking} />;
  if (asking === "importConversations") return <ImportConversationsDialog onClose={closeAsking} />;
  if (asking === "insights") {
    return (
      <Suspense fallback={null}>
        <Insights onClose={closeAsking} />
      </Suspense>
    );
  }
  return null;
}
