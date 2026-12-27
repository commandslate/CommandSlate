// The two ways the repo picker is opened: choosing a space's repos, and
// moving a space to another root.
import { l10n } from "../../l10n.ts";
import { leaf, samePath, within } from "../../lib/paths.ts";
import { failureReason, notify, pickFolders, reposIn, saveWorkspace, type Workspace } from "../../store.ts";
import type { RepoChoice } from "../RepoChoiceDialog.tsx";

const under = (path: string, root: string | undefined) => !!root && (samePath(path, root) || within(path, root) !== path);

/**
 * A space's repos, reread from its root so repos added since show up; its
 * current folders ticked, and any outside the root kept as choices too.
 */
export async function chooseReposChoice(space: Workspace): Promise<RepoChoice> {
  const root = space.root ?? space.folders[0] ?? "";
  // A root with no repos left still lets the operator untick or keep what the space has.
  const repos = await reposIn(root).then(
    (found) => found.repos,
    () => [],
  );
  return {
    workspaceDir: space.workspaceDir,
    title: l10n.repoChoice.chooseTitle(space.label),
    root,
    repos,
    outside: space.folders.filter((f) => !repos.some((r) => samePath(r, f))),
    ticked: space.folders,
    confirm: l10n.repoChoice.save,
    onConfirm: (chosen) => saveWorkspace(space.workspaceDir, { folders: chosen }),
  };
}

/**
 * A space moved to another root: asks for the folder, then ticks the repos
 * there named as the space's repos are, so a moved or recloned set is picked
 * up again; all of them when none match. Folders the space had outside its
 * old root stay as choices. Null when no folder was chosen.
 */
export async function changeRootChoice(space: Workspace): Promise<RepoChoice | null> {
  try {
    const [root] = await pickFolders({ message: l10n.spaceRootMessage(space.label), prompt: l10n.spaceRootPrompt, startIn: space.root });
    if (!root) return null;
    const { repos } = await reposIn(root);
    const names = new Set(space.folders.map((f) => leaf(f).toLowerCase()));
    const matching = repos.filter((r) => names.has(leaf(r).toLowerCase()));
    const outside = space.folders.filter((f) => !under(f, space.root) && !under(f, root));
    return {
      workspaceDir: space.workspaceDir,
      title: l10n.repoChoice.rerootTitle(space.label, leaf(root)),
      root,
      repos,
      outside,
      ticked: [...(matching.length > 0 ? matching : repos), ...outside],
      confirm: l10n.repoChoice.save,
      onConfirm: async (chosen) => {
        await saveWorkspace(space.workspaceDir, { root, folders: chosen });
        notify("success", [l10n.spaceRerooted(space.label, leaf(root))]);
      },
    };
  } catch (e) {
    notify("error", [failureReason(e)]);
    return null;
  }
}
