// Choose a folder: the folder dialog for folders from anywhere on this
// computer (anyf1), each put on the open thread. One that is not a git repo
// asks first whether to make it one; no leaves it off.
import { type ReactNode, useCallback, useRef, useState } from "react";

import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { chooseFoldersForThread } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";

const t = l10n.repoStrip;

/**
 * [choose] opens the folder dialog; [dialog] is the question for a folder
 * that is not a git repo, drawn while it waits. The store says a refusal
 * under the composer. [run] stands in for the store's flow, as a test's does.
 */
export function useChooseFolders(run: typeof chooseFoldersForThread = chooseFoldersForThread): { choose: () => void; dialog: ReactNode } {
  const [asking, setAsking] = useState<string | null>(null);
  const answer = useRef<((yes: boolean) => void) | null>(null);
  const initialise = useCallback(
    (folder: string) =>
      new Promise<boolean>((resolve) => {
        answer.current = resolve;
        setAsking(folder);
      }),
    [],
  );
  const reply = (yes: boolean) => {
    answer.current?.(yes);
    answer.current = null;
    setAsking(null);
  };
  const choose = useCallback(() => void run(initialise), [run, initialise]);
  const dialog = asking && (
    <Dialog title={t.initTitle} onClose={() => reply(false)}>
      <DialogBody>{t.initBody(leaf(asking))}</DialogBody>
      <DialogActions>
        <Button data-action="repo-init-skip" onClick={() => reply(false)}>
          {t.initSkip}
        </Button>
        <Button variant="primary" autoFocus data-action="repo-init" onClick={() => reply(true)}>
          {t.initAction}
        </Button>
      </DialogActions>
    </Dialog>
  );
  return { choose, dialog };
}
