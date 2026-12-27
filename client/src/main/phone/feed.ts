// What phones see of the engine, and the one place their asks reach it.
//
// It holds an engine connection of its own (`connected`), since the engine
// keeps one watch per thread and connection, and the app's windows start and
// stop theirs. A phone names a thread by its id alone: only one this feed
// lists can be opened, and its workspace is looked up here.
import { createHash } from "node:crypto";

import type { ChatMessage, Reply, ThreadChatReply, ThreadChatUpdateReply, ThreadListRow, ThreadRecord, ToolApproval, Workspace } from "../../engine/wire.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import type { PhoneAct, PhoneChat, PhoneDone, PhoneNews, PhoneProject, PhoneThread } from "../../shared/phone.ts";
import { createRequest, engineRequest, PAGE_TURNS } from "./policy.ts";

/** A thread list is reread this long after the last news of it, so a burst is one read. */
const SETTLE_MS = 300;
/** While a phone looks: how often every list is reread, for what no notice says. */
const POLL_MS = 15_000;
/** The most of a step's result or diff a phone is sent. */
const MAX_STEP = 20_000;

export type FeedEngine = { ask: (body: RequestBody) => Promise<Reply> };
export type Listener = { thread?: string; tell: (news: PhoneNews) => void };

/** An ask the feed turns down, with why in the engine's words when it is the engine's no. */
export class Refused extends Error {}

type Listed = PhoneThread & { workspaceDir: string };
/** An ask about a thread there already. */
type OnThread = Exclude<PhoneAct, { verb: "start" }>;

/**
 * A waiting approval's id as a phone holds it: with a digest of what it would
 * run, so a yes counts for the command that was on the phone's screen and for
 * no other that comes to wait under the same id.
 */
export function approvalToken(a: ToolApproval): string {
  const digest = createHash("sha256").update(JSON.stringify([a.tool, a.input])).digest("hex").slice(0, 32);
  return `${digest}:${a.requestId}`;
}

/** A project's id as a phone holds it: a digest, so no path on this computer is told. */
export const projectId = (workspaceDir: string): string => createHash("sha256").update(workspaceDir).digest("hex").slice(0, 32);

const cut = (text: string | undefined): string | undefined => (text !== undefined && text.length > MAX_STEP ? `${text.slice(0, MAX_STEP)}\n…` : text);

const messageOf = (m: ChatMessage): ChatMessage => ({
  id: m.id,
  seq: m.seq,
  kind: m.kind,
  text: m.text,
  at: m.at,
  tool: m.tool,
  detail: cut(m.detail),
  diff: cut(m.diff),
  result: cut(m.result),
  resultIsError: m.resultIsError,
  resolvedAt: m.resolvedAt,
  cancelled: m.cancelled,
  operatorAnswers: m.operatorAnswers,
});

/** [reply] with only what the page draws: no paths, commands list, usage or images. An approval is never cut: it is what a yes allows. */
export function chatForPhone(reply: ThreadChatReply | ThreadChatUpdateReply): PhoneChat {
  const r = reply as Pick<ThreadChatUpdateReply, "messages" | "question" | "approvals" | "repoRequest" | "queued">;
  const kept: Record<string, unknown> = {};
  for (const key of ["type", "threadId", "provider", "full", "delta", "epoch", "version", "cursor", "more", "removed", "live", "working", "waking"]) {
    const value = (reply as unknown as Record<string, unknown>)[key];
    if (value !== undefined) kept[key] = value;
  }
  // A null says it went, which the page has to hear too.
  if (r.question !== undefined) kept.question = r.question;
  if (r.approvals !== undefined) kept.approvals = r.approvals?.map((a) => ({ requestId: approvalToken(a), tool: a.tool, input: a.input, reason: a.reason, canRemember: false })) ?? null;
  if (r.repoRequest !== undefined) kept.repoRequest = r.repoRequest && { requestId: "", repo: r.repoRequest.repo, linked: r.repoRequest.linked, reason: r.repoRequest.reason, candidates: [] };
  if (r.queued !== undefined) kept.queued = r.queued?.map((q) => ({ id: q.id, text: q.text, files: [] })) ?? null;
  return { ...kept, messages: r.messages.map(messageOf) } as unknown as PhoneChat;
}

function listed(space: Workspace, thread: ThreadRecord, row: ThreadListRow | undefined): Listed {
  const needs = thread.needsYou;
  const waiting = row?.questions ? "question" : row?.waitingOnYou ? "approval" : needs !== undefined ? "you" : undefined;
  return {
    id: thread.id,
    title: thread.title ?? "",
    space: space.threadsHome ? "" : space.label,
    ...(waiting ? { waiting } : {}),
    ...(waiting === "you" && needs ? { note: needs } : {}),
    working: row?.working === true,
    at: thread.lastActiveAt ?? thread.lastWorkedAt ?? thread.createdAt ?? "",
    workspaceDir: space.workspaceDir,
  };
}

const here = (t: ThreadRecord) => (!t.environmentId || t.environmentId === "local") && !t.archivedAt && !t.outcome && !t.movedTo;

export class PhoneFeed {
  private engine: FeedEngine | null = null;
  private readonly listeners = new Set<Listener>();
  /** The threads a phone may open, by the space they are in. */
  private readonly spaces = new Map<string, Listed[]>();
  private readonly known = new Map<string, Workspace>();
  private readonly settling = new Map<string, NodeJS.Timeout>();
  private poll: NodeJS.Timeout | undefined;
  private reading: Promise<void> | null = null;
  private told = "";

  /** The engine is there ([engine]) or gone (null). */
  connected(engine: FeedEngine | null): void {
    this.engine = engine;
    this.reading = null;
    this.tell({ event: "engine", data: { ready: engine !== null } });
    if (!engine) return;
    // An older engine says no, and the poll still finds what waits.
    void engine.ask({ type: "watchAgentNews" }).catch(() => undefined);
    if (this.listeners.size > 0) void this.readAll().catch(() => undefined);
    for (const thread of this.watched()) void this.watch(thread);
  }

  /** What the engine says unasked, on this connection or the app's own. */
  heard(reply: Reply): void {
    if (reply.type === "threadsChanged" || reply.type === "agentNews") this.settle(reply.workspaceDir);
    else if (reply.type === "workspacesChanged") this.settle("");
    else if (reply.type === "threadChatChanged") {
      const dir = this.find(reply.threadId)?.workspaceDir;
      if (dir) this.settle(dir);
    }
  }

  /** A chat update, from this feed's own connection only: another's follows another watch. */
  chat(reply: ThreadChatUpdateReply): void {
    const wanting = [...this.listeners].filter((l) => l.thread === reply.threadId);
    if (wanting.length === 0) return;
    const data = chatForPhone(reply);
    for (const listener of wanting) listener.tell({ event: "chat", data });
  }

  /** Tells [listener] the list now and as it changes, and its thread's chat; the answer stops it. */
  listen(listener: Listener): () => void {
    this.listeners.add(listener);
    listener.tell({ event: "engine", data: { ready: this.engine !== null } });
    if (this.told) {
      listener.tell({ event: "projects", data: this.projects() });
      listener.tell({ event: "threads", data: this.threads() });
    }
    void this.readAll().then(
      () => {
        if (!this.listeners.has(listener)) return;
        listener.tell({ event: "projects", data: this.projects() });
        listener.tell({ event: "threads", data: this.threads() });
        if (listener.thread) return this.watch(listener.thread);
      },
      () => undefined,
    );
    this.poll ??= setInterval(() => void this.readAll().catch(() => undefined), POLL_MS);
    return () => {
      this.listeners.delete(listener);
      if (listener.thread && !this.watched().includes(listener.thread)) void this.engine?.ask({ type: "unwatchThread", threadId: listener.thread }).catch(() => undefined);
      if (this.listeners.size === 0) {
        clearInterval(this.poll);
        this.poll = undefined;
      }
    };
  }

  stop(): void {
    clearInterval(this.poll);
    for (const timer of this.settling.values()) clearTimeout(timer);
    this.settling.clear();
    this.listeners.clear();
  }

  /** Carries out [act]; the chat page an `earlier` asked for, the thread a `start` made, else nothing. */
  async act(act: PhoneAct): Promise<PhoneDone> {
    const engine = this.ready();
    if (act.verb === "start") return { thread: await this.start(engine, act) };
    if (!this.find(act.thread)) await this.readAll();
    const thread = this.find(act.thread);
    if (!thread) throw new Refused("no such thread");
    const checked = await this.checked(engine, act, thread.workspaceDir);
    const reply = await engine.ask(engineRequest(checked, thread.workspaceDir));
    this.settle(thread.workspaceDir);
    return reply.type === "threadChat" ? { page: chatForPhone(reply) } : {};
  }

  /** Makes a thread in the project [act] names, one this feed lists, and sends its first message; the thread's id. */
  private async start(engine: FeedEngine, act: Extract<PhoneAct, { verb: "start" }>): Promise<string> {
    const named = () => [...this.known.values()].find((space) => projectId(space.workspaceDir) === act.project);
    if (!named()) await this.readAll();
    const space = named();
    if (!space) throw new Refused("no such project");
    const made = await engine.ask(createRequest(act, space.workspaceDir));
    if (made.type !== "thread") throw new Refused("the thread could not be started");
    const sent = await engine.ask({ type: "queueTurn", workspaceDir: space.workspaceDir, threadId: made.thread.id, text: act.text });
    if (sent.type === "error") throw new Refused("the thread was made, but its message could not be sent");
    // Listed before the answer, so the phone can open it at once.
    await this.readSpace(engine, space).catch(() => undefined);
    this.announce();
    return made.thread.id;
  }

  /** Every project a phone may start a thread in, as the app lists them. */
  projects(): PhoneProject[] {
    return [...this.known.values()].map((space) => ({ id: projectId(space.workspaceDir), name: space.threadsHome ? "" : space.label }));
  }

  /** [act] held against what its thread waits on now: the very approval shown, and an answer its question offers. */
  private async checked(engine: FeedEngine, act: OnThread, workspaceDir: string): Promise<OnThread> {
    if (act.verb !== "approve" && act.verb !== "answer") return act;
    const now = await engine.ask({ type: "readThreadChat", workspaceDir, threadId: act.thread, turns: 1 });
    if (now.type !== "threadChat") throw new Refused("the chat could not be read");
    if (act.verb === "approve") {
      const waiting = now.approvals?.find((a) => approvalToken(a) === act.requestId);
      if (!waiting) throw new Refused("the chat is not waiting on that");
      return { ...act, requestId: waiting.requestId };
    }
    const question = now.question;
    if (question?.requestId !== act.requestId) throw new Refused("the chat is not waiting on that");
    if ("selected" in act) {
      const offered = act.selected.every((label) => question.options.some((o) => o.label === label));
      if (!offered || (act.selected.length > 1 && !question.multi) || (act.freeText && !question.allowFreeText)) throw new Refused("the question does not offer that");
    }
    return act;
  }

  /** Every thread a phone may open: those waiting on the operator first, then the latest. */
  threads(): PhoneThread[] {
    const rank = (t: PhoneThread) => (t.waiting ? 0 : 1);
    return [...this.spaces.values()]
      .flat()
      .sort((a, b) => rank(a) - rank(b) || Date.parse(b.at || "0") - Date.parse(a.at || "0"))
      .map(({ workspaceDir: _kept, ...thread }) => thread);
  }

  private ready(): FeedEngine {
    if (!this.engine) throw new Refused("the engine is restarting");
    return this.engine;
  }

  private find(id: string): Listed | undefined {
    for (const threads of this.spaces.values()) {
      const found = threads.find((t) => t.id === id);
      if (found) return found;
    }
    return undefined;
  }

  private watched(): string[] {
    return [...new Set([...this.listeners].flatMap((l) => l.thread ?? []))];
  }

  private tell(news: PhoneNews): void {
    for (const listener of this.listeners) listener.tell(news);
  }

  /** Watches [id]'s chat afresh, so its whole newest page is sent, to a phone that joined late too. */
  private async watch(id: string): Promise<void> {
    const engine = this.engine;
    const gone = () => {
      for (const l of this.listeners) if (l.thread === id) l.tell({ event: "gone", data: { thread: id } });
    };
    if (!engine) return;
    const thread = this.find(id);
    if (!thread) return gone();
    try {
      await engine.ask({ type: "unwatchThread", threadId: id }).catch(() => undefined);
      await engine.ask({ type: "watchThread", workspaceDir: thread.workspaceDir, threadId: id, since: Number.MAX_SAFE_INTEGER, chat: true, turns: PAGE_TURNS });
    } catch {
      if (this.engine === engine) gone();
    }
  }

  /** Rereads [dir]'s threads once its news settles, or every space's for "". Nobody looking, nothing is read. */
  private settle(dir: string): void {
    if (this.listeners.size === 0) return;
    clearTimeout(this.settling.get(dir));
    this.settling.set(
      dir,
      setTimeout(() => {
        this.settling.delete(dir);
        const known = this.known.get(dir);
        const read = known && this.engine ? this.readSpace(this.engine, known).then(() => this.announce()) : this.readAll();
        void read.catch(() => undefined);
      }, SETTLE_MS),
    );
  }

  private readAll(): Promise<void> {
    this.reading ??= this.readSpaces().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async readSpaces(): Promise<void> {
    const engine = this.ready();
    const reply = await engine.ask({ type: "workspaces" });
    if (reply.type !== "workspaces") return;
    const shown = reply.workspaces.filter((w) => !w.hidden);
    this.known.clear();
    for (const space of shown) this.known.set(space.workspaceDir, space);
    for (const dir of [...this.spaces.keys()]) if (!this.known.has(dir)) this.spaces.delete(dir);
    // One space that cannot be read does not hide the others.
    for (const space of shown) await this.readSpace(engine, space).catch(() => undefined);
    this.announce();
  }

  private async readSpace(engine: FeedEngine, space: Workspace): Promise<void> {
    const { workspaceDir } = space;
    const [records, rows] = await Promise.all([engine.ask({ type: "threads", workspaceDir }), engine.ask({ type: "threadList", workspaceDir })]);
    if (records.type !== "threads" || rows.type !== "threadList" || this.engine !== engine) return;
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    this.spaces.set(
      workspaceDir,
      records.threads.filter(here).map((thread) => listed(space, thread, byId.get(thread.id))),
    );
  }

  /** Tells every phone the list, when it is not the one last told. */
  private announce(): void {
    const threads = this.threads();
    const projects = this.projects();
    const now = JSON.stringify([projects, threads]);
    if (now === this.told) return;
    this.told = now;
    this.tell({ event: "projects", data: projects });
    this.tell({ event: "threads", data: threads });
  }
}
