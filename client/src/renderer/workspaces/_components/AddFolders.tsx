// Add folders: the folder dialog for folders from anywhere on this computer
// (link1), put on a project where they are, or made a project of their own.
// One with no git asks first.
import { useCallback, useEffect, useRef, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { addFolders, getState, openFolderAsProject } from "../../store.ts";
import { useChooseFolders } from "../../thread/_components/useChooseFolders.tsx";

/** [choose] opens the folder dialog, [dialog] is the question for a folder with no git; [onDone] is given what was added, none when cancelled. */
export function useAddFolders(to: { workspaceDir?: string; replaces?: string }, onDone?: (added: string[]) => void): { choose: () => void; dialog: ReactNode } {
  const { workspaceDir, replaces } = to;
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  const run = useCallback(
    (initialise: (folder: string) => Promise<boolean>) => addFolders(initialise, { workspaceDir, replaces }).then((added) => done.current?.(added)),
    [workspaceDir, replaces],
  );
  return useChooseFolders(run, l10n.addFolders.initBody);
}

/** Asks as soon as it is drawn, for the open project: what a menu item or the hub's button shows. */
export function AddFolders(props: { onDone: () => void }) {
  const { choose, dialog } = useAddFolders({}, props.onDone);
  useEffect(choose, [choose]);
  return dialog;
}

/** Asks as soon as it is drawn, for a project made from the folder picked. */
export function OpenFolder(props: { onDone: () => void }) {
  const done = useRef(props.onDone);
  const run = useCallback((initialise: (folder: string) => Promise<boolean>) => openFolderAsProject(initialise, getState().openFolderAs).then(() => done.current()), []);
  const { choose, dialog } = useChooseFolders(run, l10n.addFolders.initBody);
  useEffect(choose, [choose]);
  return dialog;
}
