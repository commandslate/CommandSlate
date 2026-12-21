// What a row says of the attempts it stands for (try1), and of its sub-threads apart from them.
import { l10n } from "../l10n.ts";
import { rollupOf, type AttemptRow, type MateThread } from "./spaceList.ts";

const t = l10n.attempts;

export type AttemptsTone = "needsYou" | "working" | "ready";

/** Where [attempts] stand as a whole, and how loud that is. */
export function attemptsSay(attempts: readonly AttemptRow[]): { says: string; tone: AttemptsTone } {
  const working = attempts.filter((a) => a.state === "working").length;
  if (attempts.some((a) => a.state === "needsYou")) return { says: t.foldNeedsYou, tone: "needsYou" };
  return working > 0 ? { says: t.foldWorking(working, attempts.length), tone: "working" } : { says: t.foldReady, tone: "ready" };
}

/** A thread row's lines on what it holds, as primitives, so its memoised row redraws only when they change. */
export function heldBy(row: MateThread) {
  // The row's own roll-up counts the attempts asked for in it, which have a line of their own.
  const { total, working, needsYou } = row.asked ? rollupOf(row.subs) : row.rollup;
  const asked = row.asked && attemptsSay(row.asked);
  return {
    groupSize: total,
    groupWorking: working,
    groupNeedsYou: needsYou,
    attemptsSay: asked && `${asked.says} · ${t.foldAttempts(row.asked!.length)}`,
    attemptsTone: asked?.tone,
  };
}
