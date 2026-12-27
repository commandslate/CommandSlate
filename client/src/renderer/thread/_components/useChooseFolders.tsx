// Choose a folder: the folder dialog for folders from anywhere on this
// computer (anyf1), each put on the open thread. One that is not a git
// repo's top folder asks first whether to make it one; no leaves it off.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { chooseFoldersForThread } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";

const t = l10n.repoStrip;

/**
 * [choose] opens the folder dialog; [dialog] is the question for a folder
 * that is not a git repo, drawn while it waits. The store says a refusal
 * under the composer. [run] is the flow: a thread's, or a project's (`AddFolders`),
 * whose question is [initBody].
 */
export function useChooseFolders(
  run: (initialise: (folder: string) => Promise<boolean>) => Promise<unknown> = chooseFoldersForThread,
  initBody: (name: string) => string = t.initBody,
): { choose: () => void; dialog: ReactNode } {
  const [asking, setAsking] = useState<string | null>(null);
  const answer = useRef<((yes: boolean) => void) | null>(null);
  /** A run under way: another choose waits for it to end rather than ask over it. */
  const running = useRef(false);
  // A question still open when the composer goes is a no, so its run ends.
  useEffect(
    () => () => {
      answer.current?.(false);
      answer.current = null;
    },
    [],
  );
  const initialise = useCallback(
    (folder: string) =>
      new Promise<boolean>((resolve) => {
        // Never two questions at once: one still open is a no.
        answer.current?.(false);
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
  const choose = useCallback(() => {
    if (running.current) return;
    running.current = true;
    void run(initialise).finally(() => {
      running.current = false;
    });
  }, [run, initialise]);
  const dialog = asking && (
    <Dialog title={t.initTitle} onClose={() => reply(false)}>
      <DialogBody>{initBody(leaf(asking))}</DialogBody>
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
