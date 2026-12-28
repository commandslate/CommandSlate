// Moving a thread to another computer (tmove1), step by step: what a window
// (`moveThreadToComputer`) and a phone (`main/phone/moves.ts`) both run, each
// with its own way to ask an engine. The step that lets go of the thread also
// deletes its worktrees, so it is the last one, and what fails before it puts
// everything back.
import type { Reply } from "../engine/wire.ts";
import type { RequestBody } from "./bridge.ts";

/** How often a move that waits for a turn to end asks again, in ms. */
export const MOVE_WAIT_MS = 3_000;
/** How many times a computer that never said whether it let the thread go is asked again. */
const SETTLE_TRIES = 20;

/** What a failed ask says of itself: the engine's code and whole refusal, when it gave one. */
type Failure = { message: string; code?: string; refusal?: unknown };
const failure = (e: unknown): Failure => (e instanceof Error ? (e as Error & Failure) : { message: String(e) });
/** The codes of an ask no engine answered. */
const NO_ANSWER: readonly (string | undefined)[] = [undefined, "offline", "timeout", "unknownEnvironment", "protocolMismatch"];
/** Whether [e] leaves it open what the engine did: a lost connection, not a no. */
const unanswered = (e: unknown): boolean => failure(e).refusal === undefined && NO_ANSWER.includes(failure(e).code);
/** Whether [e] says the thread, or one that moves with it, is on a turn. */
export const busyTurn = (e: unknown): boolean => failure(e).code === "chatUnavailable";

/** What a move says when it fails, in the caller's language. */
export type MoveWords = {
  moveNoClone(repo: string, host: string): string;
  moveDropFailed(host: string, why: string): string;
  moveAbortFailed(why: string): string;
  moveMaybeCopied(host: string): string;
  moveUnsettled(from: string, to: string): string;
};

export type MoveSteps = {
  /** Asks the engine at [engine], "local" or a paired computer's id; throws with the engine's words, code and refusal. */
  ask<T extends Reply["type"]>(engine: string, body: RequestBody, type: T): Promise<Extract<Reply, { type: T }>>;
  /** A computer's name, as this one's words call it. */
  name(engine: string): string;
  /** This computer's name, as a paired one knows it. */
  thisComputer(): Promise<string>;
  /** Why the engine at [engine] cannot take part now, or null. */
  barred(engine: string): string | null;
  /** The project's own folder on this computer, and its folder of each repo, by normalized url. */
  here(): Promise<{ workspaceDir: string; byUrl: Map<string, string> }>;
  /** The project sent to [to] as it is now, with a clone there of each repo at [urls]. */
  there(to: string, urls: string[]): Promise<{ workspaceDir: string; byUrl: Map<string, string> }>;
  /** Whether a move that waits for a turn is still wanted. */
  wanted(): boolean;
  /** The wait is over: from here the move goes through or is undone. */
  began(): void;
  words: MoveWords;
  pauseMs?: number;
};

export type MoveOf = {
  threadId: string;
  /** Where it is, "local" or a paired computer's id, and its project's folder there. */
  from: string;
  sourceSpace: string;
  to: string;
  /** It and the sub-threads that move with it. */
  group: string[];
  /** What to do with a turn under way; absent refuses the move. */
  when?: "stop" | "wait";
};

export type Moved =
  | { state: "moved"; ids: { from: string; to: string }[]; targetSpace: string; /** The worktrees that could not be deleted, each with why. */ left: string[] }
  /** [undone]: what could not be put back. [touched]: whether a computer's threads may have changed. */
  | { state: "failed"; why: string; undone: string[]; touched: boolean; targetSpace?: string; /** The source never said whether it let go: [undone] says so, and both copies were kept. */ unsettled?: true }
  | { state: "cancelled" };

/**
 * Moves [move]: a plan, the target's clones, the WIP commits and the package,
 * the package carried across, the push behind the operator's card, the threads
 * made on the target, and only then the source lets go. A step that fails
 * takes back what the target made and cancels the move where it began, so
 * there is never a second live copy.
 */
export async function runThreadMove(steps: MoveSteps, move: MoveOf): Promise<Moved> {
  const { ask, words } = steps;
  const { threadId, from, to, sourceSpace, group, when } = move;
  const pause = () => new Promise((done) => setTimeout(done, steps.pauseMs ?? MOVE_WAIT_MS));
  const toName = steps.name(to);
  const plan = () => ask(from, { type: "planThreadMove", workspaceDir: sourceSpace, threadId }, "threadMovePlan");
  let moveId: string | null = null;
  let made: { workspaceDir: string; ids: string[] } | null = null;
  try {
    for (const engine of [from, to]) {
      const why = steps.barred(engine);
      if (why) throw new Error(why);
    }
    if (when === "stop") for (const id of group) await ask(from, { type: "stopThread", workspaceDir: sourceSpace, threadId: id }, "ok").catch(() => undefined);
    // Waits for the turn to end: the engine's refusal says when it has.
    for (;;) {
      try {
        await plan();
        break;
      } catch (e) {
        if (!busyTurn(e) || when === undefined) throw e;
        await pause();
        if (!steps.wanted()) return { state: "cancelled" };
      }
    }
    if (!steps.wanted()) return { state: "cancelled" };
    steps.began();
    // Each computer's name as the other one knows it, for the commit, the card and the chat's note.
    const [fromName, toCalled] = await Promise.all([from, to].map((engine) => (engine === "local" ? steps.thisComputer() : steps.name(engine)))) as [string, string];
    const planned = await plan();
    const repos = [...planned.repos, ...planned.inPlace];
    const target = to === "local" ? await steps.here() : await steps.there(to, [...new Set(repos.map((r) => r.remoteUrl))]);
    const folders = repos.map((r) => {
      const folder = target.byUrl.get(r.normalizedUrl);
      if (!folder) throw new Error(words.moveNoClone(r.name, toName));
      return { normalizedUrl: r.normalizedUrl, folder };
    });
    const prepared = await ask(from, { type: "prepareThreadMove", workspaceDir: sourceSpace, threadId, computer: toCalled }, "threadMovePrepared");
    moveId = prepared.moveId;
    // The package (records, conversations, side chats; never a repo file), piece by piece, to the engine that unpacks it.
    for (let offset = 0; ; ) {
      const piece = await ask(from, { type: "readThreadMove", moveId, offset }, "threadMovePiece");
      const put = await ask(to, { type: "putThreadMove", moveId, offset, data: piece.data }, "threadMovePut");
      offset = put.size;
      if (offset >= piece.size) break;
    }
    // The branches go through origin, behind the operator's push card.
    await ask(from, { type: "pushThreadMove", moveId, computer: toCalled }, "threadMovePushed");
    let undone: string[] = [];
    const moved = await ask(to, { type: "importThread", workspaceDir: target.workspaceDir, moveId, folders, computer: fromName }, "threadsMoved").catch(async (e: unknown) => {
      if (!unanswered(e)) throw e;
      // It may have made them and lost the connection: they are looked for, so they can be taken back.
      const ids = await ask(to, { type: "threads", workspaceDir: target.workspaceDir }, "threads").then(
        ({ threads }) => threads.filter((t) => !t.archivedAt && t.movedFrom && group.includes(t.movedFrom.threadId)).map((t) => t.id),
        () => [],
      );
      if (ids.length > 0) made = { workspaceDir: target.workspaceDir, ids };
      else undone = [words.moveMaybeCopied(toName)];
      throw Object.assign(e as Error, { undone });
    });
    made = { workspaceDir: target.workspaceDir, ids: moved.ids.map((p) => p.to) };
    const landed = (left: string[]): Moved => ({ state: "moved", ids: moved.ids, targetSpace: target.workspaceDir, left });
    try {
      const finished = await ask(from, { type: "finishThreadMove", workspaceDir: sourceSpace, moveId, computer: toCalled, ids: moved.ids }, "threadMoveFinished");
      return landed(finished.left);
    } catch (e) {
      if (!unanswered(e)) throw e;
      // It may have let go, and the copy made there is then the only one. Cancelling says which: it finds the thread still marked, or nothing to cancel.
      const id = moveId;
      moveId = null;
      const letGo = async (): Promise<boolean> => {
        const aborted = await ask(from, { type: "abortThreadMove", workspaceDir: sourceSpace, moveId: id }, "threadMoveAborted");
        undone = aborted.kept;
        if (aborted.threads.some((t) => t.id === threadId)) return false;
        // Nothing to cancel: it let go, or an earlier try of this was heard and not answered.
        const { threads } = await ask(from, { type: "threads", workspaceDir: sourceSpace }, "threads");
        return !!threads.find((t) => t.id === threadId)?.movedTo;
      };
      for (let tries = 1; ; tries++) {
        const gone = await letGo().catch((again: unknown) => (unanswered(again) && tries < SETTLE_TRIES ? "again" : "unknown"));
        if (gone === true) return landed([]);
        if (gone === false) throw Object.assign(e as Error, { undone });
        // Nobody knows, so neither copy is touched.
        if (gone === "unknown") return { state: "failed", why: failure(e).message, undone: [words.moveUnsettled(steps.name(from), toName)], touched: true, targetSpace: target.workspaceDir, unsettled: true };
        await pause();
      }
    }
  } catch (e) {
    const undone: string[] = [];
    const copy = made as { workspaceDir: string; ids: string[] } | null;
    // Never two live copies: what the other computer made goes first, then the move is cancelled where it began.
    if (copy) await ask(to, { type: "dropMovedThreads", workspaceDir: copy.workspaceDir, threadIds: copy.ids }, "ok").catch((d: unknown) => undone.push(words.moveDropFailed(toName, failure(d).message)));
    if (moveId) {
      const aborted = await ask(from, { type: "abortThreadMove", workspaceDir: sourceSpace, moveId }, "threadMoveAborted").catch((a: unknown) => (undone.push(words.moveAbortFailed(failure(a).message)), null));
      if (aborted?.kept.length) undone.push(...aborted.kept);
    }
    undone.push(...((e as { undone?: string[] }).undone ?? []));
    return { state: "failed", why: failure(e).message, undone, touched: !!(moveId || copy), ...(copy ? { targetSpace: copy.workspaceDir } : {}) };
  }
}
