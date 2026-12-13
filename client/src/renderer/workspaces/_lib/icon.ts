// A workspace's icon, as the switcher and Workspace settings change it: a
// picture the operator picks, or the logo the engine finds in the
// workspace's projects. A refusal is said in a notice, since neither place
// has room for it.
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { failureReason, findWorkspaceIcon, notify, pickFiles, setWorkspaceIcon, useStore } from "../../store.ts";

/** Whether the engine keeps workspace icons. */
export const useIconsKept = () => useStore((s) => s.status?.capabilities?.includes("wsicon1") ?? false);

export function useWorkspaceIcon(workspaceDir: string) {
  /** What is under way: a find takes as long as a quick model call. */
  const [busy, setBusy] = useState<"setting" | "finding" | null>(null);
  // The engine's reason is the notice's second line: why a picture was refused, or that none was found.
  const failed = (title: string) => (e: unknown) => notify("error", [title, failureReason(e)], e instanceof Error ? e.message : String(e));
  const run = (kind: "setting" | "finding", title: string, work: () => Promise<void>) => {
    setBusy(kind);
    work()
      .catch(failed(title))
      .finally(() => setBusy(null));
  };
  return {
    busy,
    choose: () => {
      pickFiles({ message: l10n.wsIconChooseMessage, prompt: l10n.wsIconChoosePrompt })
        .then(([path]) => {
          if (path) run("setting", l10n.wsIconNotSet, () => setWorkspaceIcon(workspaceDir, path));
        })
        .catch(failed(l10n.wsIconNotSet));
    },
    find: () => run("finding", l10n.wsIconNotFound, () => findWorkspaceIcon(workspaceDir)),
    remove: () => run("setting", l10n.wsIconNotSet, () => setWorkspaceIcon(workspaceDir, "")),
  };
}
