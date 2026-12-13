import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { pathItems } from "../../open-in/pathItems.tsx";
import { deckCheckouts, fileKey, getState, hostFileAt, openFile, pickFiles, sendIntoHostFolder, toggleExplorerFolder, useStore } from "../../store.ts";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { usePluginMenuItems } from "../../plugins/_components/PluginMenuItems.tsx";

/** What a right click in the tree landed on, and where. */
export type EntryAt = { repo: string; path: string; dir: boolean; x: number; y: number };

/**
 * The right-click menu on a tree row or a search hit: open the file (or
 * fold the folder), open it in one of the machine's apps, show it in the
 * file manager, copy its path. A repo's own row has an empty `path`. On a
 * thread that runs on another computer (files1), a folder takes files from
 * this one, and a file is copied here to open or keep. [onSent] runs once
 * files went into a folder.
 */
export function EntryMenu(props: { entry: EntryAt; expanded: boolean; onClose: () => void; onSent?: () => void }) {
  const { repo, path, dir } = props.entry;
  const checkout = useStore((s) => deckCheckouts(s).find((c) => leaf(c.folder) === repo)?.path ?? null);
  const apps = useStore((s) => s.openInApps);
  const platform = useStore((s) => s.machine?.platform);
  const abs = checkout && (path ? `${checkout}/${path}` : checkout);
  // Selected as a flag: the file itself is a fresh object on every read.
  const onHost = useStore((s) => hostFileAt(s, repo, path) !== null);
  const host = onHost ? hostFileAt(getState(), repo, path) : null;
  const sendHere = async () => {
    const picked = await pickFiles({ message: l10n.environments.sendFilesMessage(host!.hostName), prompt: l10n.environments.sendFilesPrompt });
    if (await sendIntoHostFolder(repo, path, picked)) props.onSent?.();
  };
  // A file or folder in a repo; a repo's own row is not a file.
  const pluginItems = usePluginMenuItems("file", path ? { kind: "file", path: `${repo}/${path}`, repo } : null);
  return (
    <ContextMenu at={props.entry} onClose={props.onClose} data-panel="file-tree-menu">
      {dir ? (
        <MenuItem data-action="toggle-folder" onClick={() => toggleExplorerFolder(path ? fileKey(repo, path) : repo)}>
          {props.expanded ? l10n.pathMenu.collapse : l10n.pathMenu.expand}
        </MenuItem>
      ) : (
        <MenuItem data-action="open-file" onClick={() => openFile(repo, path)}>
          {l10n.pathMenu.open}
        </MenuItem>
      )}
      {dir && host && (
        <MenuItem data-action="send-files-here" onClick={() => void sendHere()}>
          {l10n.environments.sendFilesHere}
        </MenuItem>
      )}
      <MenuSeparator />
      {pathItems({ abs, relative: path, dir, apps, platform, host: dir ? null : host })}
      {pluginItems}
    </ContextMenu>
  );
}
