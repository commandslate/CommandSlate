// The moves of a thread to another computer that a phone started. Each runs
// here to its end or is undone, on the app's own connections: the phone may
// sleep, and phone access may be turned off, part way. The steps are the ones
// a window runs (`shared/threadMove.ts`), and the engine's mark on the record
// keeps the two from moving one thread at once.
import type { Reply, Workspace } from "../../engine/wire.ts";
import { l10n } from "../../renderer/l10n.ts";
import type { Answer, RequestBody } from "../../shared/bridge.ts";
import type { PhoneMoving } from "../../shared/phone.ts";
import { runThreadMove } from "../../shared/threadMove.ts";
import { timeoutOf } from "../askTimeouts.ts";
import { pathless, Refused } from "./computers.ts";
import { clonesOn, said, thisComputer } from "./onHost.ts";

/** Asks this computer's engine, or the paired computer [env]'s, on the app's own connection. */
export type SteadyAsk = (env: string | undefined, body: RequestBody, timeoutMs: number) => Promise<Answer>;

/** One end of a move: a computer, "local" or by the store's id, under the name a phone knows it by. */
export type MoveEnd = { engine: string; name: string; /** Why it cannot take part now. */ barred: string | null };

export type PhoneMove = {
  thread: string;
  /** It and the sub-threads that go with it. */
  group: string[];
  /** The project on this computer. */
  space: Workspace;
  /** Its folder on the computer the thread leaves. */
  sourceSpace: string;
  from: MoveEnd;
  to: MoveEnd;
  /** Whether the project's threads start on the computer it goes to. */
  home: boolean;
  when?: "stop" | "wait";
};

/** How long a move that failed is still told of. */
const FAILED_KEPT_MS = 60 * 60_000;
const MAX_WHY = 600;

type Entry = PhoneMoving & { group: string[]; since: number };

/** An engine on the app's own connection, as the start sequence asks one; its no carries the code and the whole refusal. */
const engineOn = (steady: SteadyAsk, engine: string) => ({
  ask: async (body: RequestBody): Promise<Reply> => {
    const answer = await steady(engine === "local" ? undefined : engine, body, timeoutOf(body.type));
    if (answer.ok) return answer.reply;
    throw Object.assign(new Refused(pathless(answer.reason), answer.code, answer.refusal !== undefined), { refusal: answer.refusal });
  },
});

export class PhoneMoves {
  private readonly entries = new Map<string, Entry>();
  constructor(
    private readonly steady: SteadyAsk,
    /** What a phone is told of a thread changed. */
    private readonly changed: () => void,
    /** The threads are on their new computer, and off the old one. */
    private readonly landed: (move: PhoneMove, targetSpace: string, ids: { from: string; to: string }[]) => Promise<void>,
    private readonly pauseMs?: number,
  ) {}

  /** Where a move of [thread] has got to. */
  of(thread: string): PhoneMoving | undefined {
    const entry = this.entries.get(thread);
    if (!entry) return undefined;
    if (entry.state === "failed" && Date.now() - entry.since > FAILED_KEPT_MS) return void this.drop(entry);
    return { to: entry.to, state: entry.state, ...(entry.why ? { why: entry.why } : {}) };
  }

  /** Ends a wait, or puts a failure away; whether it did. A move under way is refused. */
  cancel(thread: string): boolean {
    const entry = this.entries.get(thread);
    if (!entry) return false;
    if (entry.state === "moving") throw new Refused("the move is under way: saying no to its push still stops it");
    const waited = entry.state === "waiting";
    this.drop(entry);
    this.changed();
    return waited;
  }

  /** Begins [move] and answers once it is accepted; refused with why when it cannot begin now. */
  async start(move: PhoneMove): Promise<void> {
    if (move.group.some((id) => ["waiting", "moving"].includes(this.entries.get(id)?.state ?? ""))) throw new Refused("this thread is already being moved");
    for (const id of move.group) this.entries.delete(id);
    const entry: Entry = { to: move.to.name, state: move.when === "wait" ? "waiting" : "moving", group: move.group, since: Date.now() };
    for (const id of move.group) this.entries.set(id, entry);
    const source = engineOn(this.steady, move.from.engine);
    try {
      for (const end of [move.from, move.to]) if (end.barred) throw new Refused(end.barred);
      await source.ask({ type: "planThreadMove", workspaceDir: move.sourceSpace, threadId: move.thread }).catch((error: unknown) => {
        if (!(error instanceof Refused && error.code === "chatUnavailable" && move.when)) throw error;
      });
    } catch (error) {
      this.drop(entry);
      throw error;
    }
    // Cancelled before it was accepted.
    if (this.entries.get(move.thread) !== entry) return;
    this.changed();
    void this.run(move, entry);
  }

  private async run(move: PhoneMove, entry: Entry): Promise<void> {
    const t = l10n.environments;
    const { from, to, space } = move;
    const local = engineOn(this.steady, "local");
    const end = (engine: string) => (engine === from.engine ? from : to);
    const failed = (why: string) => {
      entry.state = "failed";
      entry.since = Date.now();
      entry.why = why.slice(0, MAX_WHY);
      this.changed();
    };
    try {
      const done = await runThreadMove(
        {
          ask: async (engine, body, type) => {
            const reply = await engineOn(this.steady, engine).ask(body);
            if (reply.type !== type) throw new Refused(`${end(engine).name} gave an answer this app does not know`);
            return reply as Extract<Reply, { type: typeof type }>;
          },
          name: (engine) => end(engine).name,
          thisComputer: () => thisComputer(local),
          barred: () => null,
          here: async () => {
            const checked = await said(local.ask({ type: "preflightRemoteThread", workspaceDir: space.workspaceDir, folders: space.folders }), "remoteThreadPreflight", "the repos could not be checked");
            return { workspaceDir: space.workspaceDir, byUrl: new Map(checked.repos.flatMap((repo) => (repo.normalizedUrl ? [[repo.normalizedUrl, repo.folder] as const] : []))) };
          },
          there: (engine, urls) => clonesOn(local, { name: to.name, ask: engineOn(this.steady, engine).ask }, space, move.home, urls),
          wanted: () => this.entries.get(move.thread) === entry,
          began: () => {
            entry.state = "moving";
            this.changed();
          },
          words: t,
          ...(this.pauseMs === undefined ? {} : { pauseMs: this.pauseMs }),
        },
        { threadId: move.thread, from: from.engine, sourceSpace: move.sourceSpace, to: to.engine, group: move.group, ...(move.when ? { when: move.when } : {}) },
      );
      if (done.state === "cancelled") return;
      if (done.state === "failed") return failed([...(done.unsettled ? [] : [done.why]), ...done.undone].map(pathless).join(" "));
      await this.landed(move, done.targetSpace, done.ids).catch(() => undefined);
      this.drop(entry);
      this.changed();
    } catch (error) {
      failed(pathless(error instanceof Error ? error.message : String(error)));
    }
  }

  private drop(entry: Entry): void {
    for (const id of entry.group) if (this.entries.get(id) === entry) this.entries.delete(id);
  }
}
