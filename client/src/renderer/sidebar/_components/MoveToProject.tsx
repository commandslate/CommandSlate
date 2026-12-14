// A thread's Create project from thread and Move to project, in its
// right-click menu (home1): a project made from it at once, every other
// project, and, for a project's thread, back to the Threads section. A
// thread that cannot move says why, disabled.
import { FolderInput, FolderPlus, MessageSquare } from "lucide-react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { createProjectFromThread, hasThreadsHome, moveThreadToProject, moveThreadToThreads, useStore, whyNotMovable } from "../../store.ts";
import { MenuItem, MenuSub } from "../../ui/Menu.tsx";
import { WorkspaceTile } from "../../workspaces/_components/WorkspaceTile.tsx";

const ICON = 14;

export function MoveToProject(props: { thread: ThreadRecord; workspaceDir?: string }) {
  const { thread } = props;
  const canMove = useStore(hasThreadsHome);
  const from = useStore((s) => props.workspaceDir ?? s.workspaceDir);
  const workspaces = useStore((s) => s.workspaces);
  const siblings = useStore((s) => (from === s.workspaceDir ? s.threads : (s.spaceThreads[from ?? ""] ?? [])));
  if (!canMove || !from || thread.archivedAt) return null;
  const refusal = whyNotMovable(thread, siblings);
  const inHome = workspaces.some((w) => w.threadsHome && w.workspaceDir === from);
  const projects = workspaces.filter((w) => !w.threadsHome && !w.mirroredFrom && w.workspaceDir !== from).sort((a, b) => a.label.localeCompare(b.label));
  const quietly = (work: Promise<unknown>) => void work.catch(() => undefined);
  const create = () => quietly(createProjectFromThread(thread.id, from));
  if (refusal) {
    return (
      <>
        <MenuItem icon={<FolderPlus size={ICON} />} disabled hint={refusal} hintWarning data-action="create-project-from-thread" onClick={() => undefined}>
          {l10n.projectless.createProject}
        </MenuItem>
        <MenuItem icon={<FolderInput size={ICON} />} disabled hint={refusal} hintWarning data-action="move-to-project" onClick={() => undefined}>
          {l10n.projectless.moveTo}
        </MenuItem>
      </>
    );
  }
  return (
    <>
      <MenuItem icon={<FolderPlus size={ICON} />} data-action="create-project-from-thread" onClick={create}>
        {l10n.projectless.createProject}
      </MenuItem>
      <MenuSub icon={<FolderInput size={ICON} />} label={l10n.projectless.moveTo} data-action="move-to-project">
        {projects.map((w) => (
          <MenuItem key={w.workspaceDir} icon={<WorkspaceTile workspace={w} size={ICON} />} data-action="move-to-project-target" onClick={() => quietly(moveThreadToProject(thread.id, from, w.workspaceDir))}>
            {w.label}
          </MenuItem>
        ))}
        {projects.length === 0 && (
          <MenuItem disabled data-action="move-to-project-none" onClick={() => undefined}>
            {l10n.projectless.noProjects}
          </MenuItem>
        )}
        <MenuItem icon={<FolderPlus size={ICON} />} data-action="move-to-new-project" onClick={create}>
          {l10n.projectless.newProject}
        </MenuItem>
        {!inHome && (
          <MenuItem icon={<MessageSquare size={ICON} />} data-action="move-to-threads" onClick={() => quietly(moveThreadToThreads(thread.id, from))}>
            {l10n.projectless.heading}
          </MenuItem>
        )}
      </MenuSub>
    </>
  );
}
