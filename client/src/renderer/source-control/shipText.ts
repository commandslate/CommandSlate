import type { ShipItem } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import type { ShipPlan } from "../store.ts";

/** A local plan whose host check failed: its unchecked request step now says the check failed. */
export function hostCheckFailed(plan: ShipPlan): ShipPlan {
  const failed = (item: ShipItem): ShipItem => (item.reason?.kind === "hostUnchecked" ? { ...item, reason: { ...item.reason, kind: "prCheckFailed" } } : item);
  return { ...plan, primary: failed(plan.primary), menu: plan.menu.map(failed) };
}

/** GitLab calls its request a merge request; every other host a pull request. */
export const isMergeRequest = (plan: ShipPlan) => plan.host === "gitlab";

/** What a ship step is called on its button and in the menu. */
export function shipLabel(item: ShipItem, plan: ShipPlan): string {
  const target = plan.target ?? "";
  const text = l10n.ship;
  switch (item.kind) {
    case "commit":
      return text.commit;
    case "commitAndPush":
      return text.commitAndPush;
    case "commitFirst":
      return text.commitFirst;
    case "pull":
      return text.pull;
    case "openPr":
      return isMergeRequest(plan) ? text.openMr : text.openPr;
    case "viewPr":
      return isMergeRequest(plan) ? text.viewMr : text.viewPr;
    case "pushToMain":
      return text.pushToMain(target);
    case "push":
      return text.push;
    case "mergeLocal":
      return text.mergeLocal(target);
    case "upToDate":
      return text.upToDate;
    case "checkAgain":
      return text.checkAgain;
    default:
      return text.unavailable;
  }
}

/** Why a step is disabled, or undefined when it is not. */
export function shipReason(item: ShipItem, plan: ShipPlan): string | undefined {
  const reason = item.reason;
  if (item.enabled || !reason) return undefined;
  const target = plan.target ?? "";
  const text = l10n.shipReason;
  switch (reason.kind) {
    case "noBranch":
      return text.noBranch;
    case "onDefaultBranch":
      return text.onDefaultBranch(target);
    case "noRemote":
      return text.noRemote;
    case "noHost":
      return text.noHost;
    case "hostUnchecked":
      return text.hostUnchecked;
    case "nothingToShip":
      return text.nothingToShip(target);
    case "uncommitted":
      return text.uncommitted;
    case "behindUpstream":
      return text.behindUpstream;
    case "conflicts":
      return text.conflicts(reason.count ?? 0);
    case "ambiguousRemote":
      return text.ambiguousRemote;
    case "targetNotOnRemote":
      return text.targetNotOnRemote(target);
    case "prCheckFailed":
      return reason.detail || text.prCheckFailed;
    case "nothingToPush":
      return text.nothingToPush;
    case "nothingStaged":
      return text.nothingStaged;
    case "noCommitMessage":
      return text.noCommitMessage;
    case "targetBehindUpstream":
      return text.targetBehindUpstream(target);
    case "upToDate":
      return text.upToDate;
    default:
      // A guard's own sentence, from the engine.
      return reason.detail;
  }
}
