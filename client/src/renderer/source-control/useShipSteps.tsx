import { useState, type ReactNode } from "react";

import type { ShipItem } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { ship, useStore, viewChecksAction } from "../store.ts";
import { Confirm } from "../ui/Confirm.tsx";
import { CliSetupDialog } from "./_components/CliSetupDialog.tsx";
import { PullRequestDialog } from "./_components/PullRequestDialog.tsx";
import type { Repo } from "./useRepo.ts";

type Asking = { kind: "pullRequest" | "setup" } | { kind: "land"; action: "pushToMain" | "mergeLocal" };

/**
 * Runs what a ship button was pressed for. A step that lands on the target
 * asks first, and a request opens its dialog (or the CLI's setup); `dialogs`
 * is whichever of those is open, for the caller to draw.
 */
export function useShipSteps(repo: Repo, target?: string): { act: (item: ShipItem) => void; dialogs: ReactNode } {
  const [asking, setAsking] = useState<Asking | null>(null);
  const { dir, plan } = repo;
  // The computer the thread on screen runs on, when it is not this one (env1): its CLI is the one that opens the request.
  const hostName = useStore((s) => (s.view === "thread" && s.threadId ? s.remoteThreadHosts[s.threadId]?.hostName : undefined));
  const done = () => setAsking(null);

  const act = (item: ShipItem) => {
    switch (item.kind) {
      case "pull":
      case "push": {
        const action = item.kind;
        return void repo.run(() => ship(dir, action, {}, true, action === "push" ? viewChecksAction(repo.folder) : undefined));
      }
      case "pushToMain":
      case "mergeLocal":
        return setAsking({ kind: "land", action: item.kind });
      case "openPr":
        return setAsking({ kind: item.setup || !plan?.draft ? "setup" : "pullRequest" });
      case "viewPr":
        return void (plan?.request && window.open(plan.request.url));
      default:
        return void repo.refresh();
    }
  };

  const branch = plan?.branch ?? "";
  const into = plan?.target ?? "";
  const dialogs = (
    <>
      {asking?.kind === "pullRequest" && plan && (
        <PullRequestDialog
          dir={dir}
          plan={plan}
          onClose={() => {
            done();
            void repo.refresh();
          }}
        />
      )}
      {asking?.kind === "setup" && plan?.setup && <CliSetupDialog setup={plan.setup} hostName={hostName} onCheckAgain={() => void repo.refresh()} onClose={done} />}
      {asking?.kind === "land" && (
        <Confirm
          title={(asking.action === "pushToMain" ? l10n.scConfirmPushToMain : l10n.scConfirmMerge)(branch, into)}
          body={(asking.action === "pushToMain" ? l10n.scConfirmPushToMainBody : l10n.scConfirmMergeBody)(into)}
          action={asking.action === "pushToMain" ? l10n.ship.pushToMain(into) : l10n.ship.mergeLocal(into)}
          onConfirm={() => ship(dir, asking.action, { target }, true, asking.action === "pushToMain" ? viewChecksAction(repo.folder) : undefined).finally(() => void repo.refresh())}
          onClose={done}
        />
      )}
    </>
  );
  return { act, dialogs };
}
