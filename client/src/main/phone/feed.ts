// What phones see of the engine, and the one place their asks reach it.
//
// It holds an engine connection of its own (`connected`), since the engine
// keeps one watch per thread and connection, and the app's windows start and
// stop theirs. A phone names a thread by its id alone: only one this feed
// lists can be opened, and its workspace is looked up here.
//
// A thread can be on a paired computer (`computers.ts`), whose engine this
// feed asks on a connection of its own too. Such a thread's asks go to that
// computer's engine alone: its id, folder and paths never reach this one's.
import { hostname } from "node:os";
import { basename } from "node:path";
import { createHash } from "node:crypto";

import type { ChatBackgroundWork, ChatMessage, ChatSubAgent, Reply, ThreadChatReply, ThreadChatUpdateReply, ThreadListRow, ThreadRecord, ToolApproval, Watching, WorkflowRun, Workspace } from "../../engine/wire.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import { PHONE_ROW_PARTS, type PhoneConfirm, type PhoneRowFacts, type PhoneRowPart, type PhoneRows } from "../../shared/phone.ts";
import type { OperatorConfirmClosedReply, OperatorConfirmReply } from "../../engine/wire.ts";
import type { PhoneAct, PhoneAgent, PhoneBackgroundWork, PhoneWatching, PhoneGitRepo, PhoneTuning, PhoneChat, PhoneDiffFile, PhoneDone, PhoneNews, PhoneMovePlan, PhoneMoving, PhoneProject, PhoneThread, PhoneTurn } from "../../shared/phone.ts";
import { l10n } from "../../renderer/l10n.ts";
import { Computer, type FeedEngine, type Listed, pathless, Refused } from "./computers.ts";
import { type PhoneMove, PhoneMoves, type SteadyAsk } from "./moves.ts";
import { PhoneProjects } from "./projects.ts";
import { carryAccess, foldersOn, ownSpaceOn, sendPhotos, shareable, takesPhotos } from "./onHost.ts";
import { readShown, shownFrom, shownKind } from "./shown.ts";
import { localTarget } from "./preview.ts";
import type { Checkout, PullRequestsRepo, RunRow, SessionInfo } from "../../engine/wire.ts";
import { PHONE_LOCAL, PHONE_PREFS, PHONE_FACE_KEYS, type PhoneEnvironment, phoneFace, type PhoneArchived, type PhoneInsights, type PhoneMate, type PhoneSpend, type PhoneHit, type PhoneRequests, type PhoneSpacePrefs, type PhoneTerm, type PhoneThreadRepo } from "../../shared/phone.ts";
import { CURSOR_ANSWER, CURSOR_ASK, keyBytes, localShell, Screen } from "./terminals.ts";
import { readHostText, readText, saveHostText, saveText } from "../checkoutText.ts";
import { MAX_FILE_TEXT } from "./policy.ts";
import { createRequest, engineRequest, firstTurn, PAGE_TURNS, sendable, slashOf, tuneRequest } from "./policy.ts";

/** A thread list is reread this long after the last news of it, so a burst is one read. */
const SETTLE_MS = 300;
/** While a phone looks: how often every list is reread, for what no notice says. */
const POLL_MS = 15_000;
/** The most of a step's result or diff a phone is sent. */
const MAX_STEP = 20_000;

/** How long a phone that opens a thread not listed yet waits for the paired computers' first lists before it is told the thread is gone. */
const UNREAD_MS = 8_000;
/** How long a start on a paired computer waits to hear that its first message was turned down. */
const FIRST_TURN_MS = 5_000;

export { Refused, type FeedEngine };
export type Listener = { thread?: string; tell: (news: PhoneNews) => void };
/** How long a list drawn from every computer waits for a paired one, which is then left out of it. */
const FAR_LIST_MS = 5_000;

/** A paired computer's port opened on this one's loopback, where it is here (`HostTunnels`). */
export type Forward = (env: string, port: number) => Promise<{ ok: true; port: number } | { ok: false; reason: string }>;

/** The line a terminal on a paired computer starts with when its engine cannot start that computer's own shell. */
const ANY_HOST_SHELL = "/bin/sh -l";
/** A terminal as the feed keeps it: two computers' engines may give out one id. */
const screenKey = (env: string | undefined, sessionId: string): string => `${env ?? ""}\n${sessionId}`;
/** How long a move's mark with nothing known of who runs it is taken for one under way: its push may wait ten minutes on the operator. */
const MARK_LIVE_MS = 15 * 60_000;
/** What would change a thread, or its worktrees, behind a move that has packed them. */
const NOT_WHILE_MOVING: ReadonlySet<PhoneAct["verb"]> = new Set(["reply", "sendNow", "fileSave", "gitDo", "mergeBase", "repoSet", "archive", "termOpen", "termType"]);
/** The most moved threads whose new ids are remembered for a phone that was asleep. */
const MAX_MOVED_KEPT = 500;
/** Engine words for a phone: another computer's folders are cut from them. */
const wordsOf = (thread: Listed, words: string): string => (thread.env ? pathless(words) : words);
/** [asked]'s answer, or null when it fails or takes longer than a list waits. */
const inTime = <T>(asked: Promise<T>): Promise<T | null> => Promise.race([asked.catch(() => null), new Promise<null>((done) => setTimeout(() => done(null), FAR_LIST_MS).unref())]);

/** An ask about a thread there already. */
type OnThread = Exclude<PhoneAct, { verb: "projectNew" | "movePlan" | "moveThread" | "moveCancel" | "start" | "photo" | "tune" | "shown" | "confirm" | "runs" | "preview" | "git" | "gitDo" | "mergeBase" | "repos" | "repoSet" | "files" | "file" | "fileSave" | "checks" | "prs" | "sides" | "sideAsk" | "terms" | "term" | "termType" | "termOpen" | "termEnd" | "retitle" | "prefs" | "prefSet" | "archived" | "restore" | "pin" | "search" | "usage" | "team" | "mate" | "mateSay" | "mateStop" | "mateForm" | "mateSave" | "mateRemove" | "snooze" | "tidy" | "groups" | "group" | "insights" | "mateTune" | "mateClear" | "accounts" | "account" | "stash" | "stashKeep" | "stashDrop" | "mateApprove" | "mateProposal" | "mateHome" | "mateAuto" | "mateMemory" | "mateMemorySave" | "mateRefused" | "mateShown" | "mateAccounts" | "mateAccount" | "mateAccess" | "mateAutoSave" | "mateAutoRemove" }>;

/** The app's prompt stash as a phone reaches it: the list, words set aside, and one taken off. */
export type PhoneStash = { list(): Promise<{ id: string; text: string; at: number }[]>; keep(text: string): Promise<boolean>; drop(id: string): Promise<boolean> };
/** What of the engine's account view a phone is told from. */
type AccountSlot = { id: string; isAmbient: boolean; nickname?: string; label?: { email?: string; subscriptionType?: string }; state: string; duplicateOf?: string; limit?: { status?: string; resetsAt?: number } };
type AccountProvider = { id: string; displayName: string; resolvedSlotId: string; threadSlotId?: string | null; slots: AccountSlot[] };
/** A teammate as a phone names it: a digest, as the team list gives it. */
const mateKey = (workspaceDir: string, id: string): string => createHash("sha256").update(`mate:${workspaceDir}:${id}`).digest("hex").slice(0, 32);
/** An account as a phone names it: a digest, so no slot id or home folder is told. */
export const slotKey = (provider: string, slot: string): string => createHash("sha256").update(`slot:${provider}:${slot}`).digest("hex").slice(0, 32);
const stashKey = (id: string): string => createHash("sha256").update(`stash:${id}`).digest("hex").slice(0, 32);

/** A run as a phone names it: a digest, so no session id or folder is told. */
export const runId = (sessionId: string): string => createHash("sha256").update(`run:${sessionId}`).digest("hex").slice(0, 32);

const MAX_CONFIRM_LINES = 40;
const MAX_CONFIRM_LINE = 400;

/**
 * A confirm card as a phone holds it. Its id carries a digest of the card's
 * words, so a yes is only for what was on the phone's screen. [on]: the paired
 * computer whose engine asks, which the card then names.
 */
export function confirmForPhone(c: OperatorConfirmReply, on?: Computer): PhoneConfirm {
  const line = (words: string) => (on ? pathless(words) : words).slice(0, MAX_CONFIRM_LINE);
  const digest = createHash("sha256").update(JSON.stringify([c.kind, c.by, c.title, c.detail, ...(on ? [on.env] : [])])).digest("hex").slice(0, 32);
  return { id: `${digest}:${c.requestId}`, kind: c.kind, by: line(on ? l10n.environments.askedOn(c.by, on.name) : c.by), title: line(c.title), detail: c.detail.slice(0, MAX_CONFIRM_LINES).map(line) };
}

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
/** A project's picture, only as the engine makes one: a PNG or SVG data URL of a tile's size. */
const pictureOf = (icon: string | undefined): boolean => typeof icon === "string" && icon.length <= 400_000 && /^data:image\/(png|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/.test(icon);

/** The app's own tile colour for a project with no picture (`repoHue` in the renderer). */
function hueOf(name: string): number {
  let hash = 0;
  for (const char of basename(name.replace(/\\/g, "/")).toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}

const MAX_SIDE_TEXT = 20_000;
/** The most shells one thread has open before a phone is told no. */
const MAX_SHELLS = 8;
/** How long a terminal stays attached after a phone last read it. */
const SCREEN_KEPT_MS = 3 * 60_000;

/** A repo's requests as a phone sees them: no folder, and a link only to the host's own https page. */
export function requestsForPhone(repo: PullRequestsRepo): PhoneRequests {
  return {
    name: repo.repo.slice(0, 120),
    ...(repo.branch ? { branch: repo.branch.slice(0, 200) } : {}),
    note: repo.note,
    requests: repo.requests.slice(0, 30).map((r) => ({
      ...(typeof r.number === "number" ? { number: r.number } : {}),
      title: r.title.slice(0, 300),
      ...(r.url && /^https:\/\/[^\s]+$/.test(r.url) && r.url.length <= 500 ? { url: r.url } : {}),
      state: r.state,
      draft: r.draft,
      mergeRequest: r.saysMergeRequest,
      ...(r.author ? { author: r.author.slice(0, 100) } : {}),
      ...(r.into ? { into: r.into.slice(0, 200) } : {}),
      ...(r.review ? { review: r.review } : {}),
      ...(r.checksState ? { checks: r.checksState } : {}),
    })),
  };
}

/** A checkout as a phone sees it: counts and the branch's name, and no path. */
export function gitForPhone(c: Checkout): PhoneGitRepo {
  return {
    id: repoId(c.folder),
    name: (c.name || basename(c.folder.replace(/\\/g, "/"))).slice(0, 120),
    ...(c.branch ? { branch: c.branch.slice(0, 200) } : {}),
    upstream: c.upstream === true,
    ahead: c.ahead ?? 0,
    behind: c.behind ?? 0,
    changed: c.changed ?? 0,
    added: c.added ?? 0,
    removed: c.deleted ?? 0,
    conflicts: c.conflictFiles?.length ?? 0,
    ...(c.base ? { base: c.base.slice(0, 200) } : {}),
    ...(c.behindBase ? { behindBase: c.behindBase } : {}),
    ...(c.error ? { error: c.error.slice(0, 300) } : {}),
  };
}

/** A repo as a phone names it: a digest of its folder, as a project's is. */
export const repoId = (folder: string): string => createHash("sha256").update(`repo:${folder}`).digest("hex").slice(0, 32);
export const projectId = (workspaceDir: string): string => createHash("sha256").update(workspaceDir).digest("hex").slice(0, 32);

const cut = (text: string | undefined): string | undefined => (text !== undefined && text.length > MAX_STEP ? `${text.slice(0, MAX_STEP)}\n…` : text);

/** The operator's turn without the engine's trailing line of attached files: a phone is told no path. */
export const wordsAlone = (m: ChatMessage): ChatMessage => (m.kind === "user" && m.text ? { ...m, text: m.text.replace(/(?: — )?Attached file\(s\): (?:[A-Za-z]:[\\/]|\\\\|\/|…[\\/])[^\n]*$/, "").trimEnd() } : m);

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
  // What the chat draws beside the words. Each is rebuilt from the fields named, so no path rides along.
  fatal: m.fatal,
  limit: m.limit,
  auth: m.auth,
  compacting: m.compacting,
  turnId: m.turnId,
  diffStat: m.diffStat && { added: m.diffStat.added, removed: m.diffStat.removed },
  plan: m.plan?.map((todo) => ({ text: todo.text, status: todo.status, activeForm: todo.activeForm })),
  planUpdate: m.planUpdate,
  threadRefs: m.threadRefs?.map((ref) => ({ threadId: ref.threadId, title: ref.title })),
  switched: m.switched && { provider: m.switched.provider, model: m.switched.model, effort: m.switched.effort },
  handoff: m.handoff && { from: m.handoff.from, to: m.handoff.to },
  forkedFrom: m.forkedFrom && { threadId: m.forkedFrom.threadId, title: m.forkedFrom.title },
  brought: m.brought && { kind: m.brought.kind, title: m.brought.title },
  // A shown file by its title and kind; where it is stays here.
  shown: m.shown && shownKind(m.shown.path) ? ({ title: m.shown.title, kind: shownKind(m.shown.path) } as unknown as ChatMessage["shown"]) : undefined,
});

/** The most of a sub-agent's own chat a phone is sent: its newest steps. */
const MAX_AGENT_FEED = 80;

/** A workflow run as a phone's card shows it: where it stands and each agent's line. Its logs and files stay here. */
const runOf = (run: WorkflowRun) => ({
  id: run.id,
  messageId: run.messageId,
  name: run.name,
  summary: cut(run.summary),
  status: run.status,
  detail: cut(run.detail),
  result: cut(run.result),
  startedAt: run.startedAt,
  endedAt: run.endedAt,
  durationMs: run.durationMs,
  phases: run.phases,
  totalTokens: run.totalTokens,
  agents: run.agents.map((agent) => ({ label: agent.label, phase: agent.phase, state: agent.state, activity: agent.activity, error: cut(agent.error), tokens: agent.tokens, model: agent.model })),
});

/** A sub-agent as a phone shows it: what it was asked, how it stands, the end of its own chat and what it answered. The files it edited stay here. */
const agentOf = (a: ChatSubAgent) => ({
  id: a.id,
  messageId: a.messageId,
  name: a.name,
  description: a.description,
  prompt: cut(a.prompt),
  answer: cut(a.answer),
  model: a.model,
  status: a.status,
  startedAt: a.startedAt,
  endedAt: a.endedAt,
  lastActivity: a.lastActivity,
  toolCalls: a.toolCalls,
  tokens: a.tokens,
  todos: a.todos?.map((todo) => ({ text: todo.text, status: todo.status, activeForm: todo.activeForm })),
  outputAvailable: false,
  feed: a.feed.slice(-MAX_AGENT_FEED).map(messageOf),
});

/** The most of a running thing's name a phone is sent. */
const MAX_WORK_LABEL = 120;
/** A command or agent's name in one cut line: it may be the start of a command, so it loses its paths. */
const workLabel = (label: string): string => pathless(label).replace(/\s+/g, " ").slice(0, MAX_WORK_LABEL);
const watchingOf = (w: Watching): PhoneWatching => ({ count: w.count, ...(w.agents ? { agents: w.agents } : {}), label: workLabel(w.label), since: w.since });
const workOf = (w: ChatBackgroundWork): PhoneBackgroundWork => ({
  id: w.id,
  kind: w.kind,
  label: workLabel(w.label),
  status: w.status,
  startedAt: w.startedAt,
  ...(w.endedAt === undefined ? {} : { endedAt: w.endedAt }),
});

/** [reply] with only what the page draws: no paths, commands list, usage or images. An approval is never cut: it is what a yes allows. */
export function chatForPhone(reply: ThreadChatReply | ThreadChatUpdateReply): PhoneChat {
  const r = reply as Pick<ThreadChatUpdateReply, "messages" | "question" | "approvals" | "repoRequest" | "queued" | "slashCommands" | "turns" | "turnOutputTokens" | "usageLimit" | "goal" | "subAgents" | "workflowRuns" | "watching" | "backgroundWork">;
  const kept: Record<string, unknown> = {};
  for (const key of ["type", "threadId", "provider", "full", "delta", "epoch", "version", "cursor", "more", "removed", "live", "working", "waking"]) {
    const value = (reply as unknown as Record<string, unknown>)[key];
    if (value !== undefined) kept[key] = value;
  }
  // A null says it went, which the page has to hear too.
  if (r.question !== undefined) kept.question = r.question;
  if (r.approvals !== undefined) kept.approvals = r.approvals?.map((a) => ({ requestId: approvalToken(a), tool: a.tool, input: a.input, reason: a.reason, canRemember: false })) ?? null;
  if (r.repoRequest !== undefined) kept.repoRequest = r.repoRequest && { requestId: "", repo: r.repoRequest.repo, linked: r.repoRequest.linked, reason: r.repoRequest.reason, candidates: [] };
  if (r.turns !== undefined) kept.turns = r.turns?.map((turn) => ({ endedAt: turn.endedAt, outputTokens: turn.outputTokens })) ?? null;
  if (r.turnOutputTokens !== undefined) kept.turnOutputTokens = r.turnOutputTokens;
  if (r.usageLimit !== undefined) kept.usageLimit = r.usageLimit && { status: r.usageLimit.status, resetsAt: r.usageLimit.resetsAt, resetLabel: r.usageLimit.resetLabel, window: r.usageLimit.window, phase: r.usageLimit.phase };
  if (r.goal !== undefined) kept.goal = r.goal && { objective: r.goal.objective, status: r.goal.status, note: r.goal.note, elapsedMs: r.goal.elapsedMs };
  if (r.subAgents !== undefined) kept.subAgents = r.subAgents?.map(agentOf) ?? null;
  if (r.workflowRuns !== undefined) kept.workflowRuns = r.workflowRuns?.map(runOf) ?? null;
  if (r.watching !== undefined) kept.watching = r.watching && watchingOf(r.watching);
  if (r.backgroundWork !== undefined) kept.backgroundWork = r.backgroundWork?.map(workOf) ?? null;
  // Only the commands a phone may send are offered to it.
  if (r.slashCommands !== undefined) kept.slashCommands = r.slashCommands?.filter((name) => sendable(name.toLowerCase())) ?? null;
  if (r.queued !== undefined) kept.queued = r.queued?.map((q) => ({ id: q.id, text: q.text, files: [] })) ?? null;
  return { ...kept, messages: r.messages.map(messageOf) } as unknown as PhoneChat;
}

function listed(space: Workspace, thread: ThreadRecord, row: ThreadListRow | undefined, group?: string): Listed {
  const needs = thread.needsYou;
  const waiting = row?.questions ? "question" : row?.waitingOnYou ? "approval" : needs !== undefined ? "you" : undefined;
  return {
    ...(thread.fromTeammate?.id ? { mate: mateKey(space.workspaceDir, thread.fromTeammate.id) } : {}),
    id: thread.id,
    title: thread.title ?? "",
    space: space.threadsHome ? "" : space.label,
    ...(waiting ? { waiting } : {}),
    ...(waiting === "you" && needs ? { note: needs } : {}),
    // An older engine sends a watch without working.
    working: row?.working === true || !!row?.watching,
    ...(row?.watching ? { watching: watchingOf(row.watching) } : {}),
    ...(thread.pinned === true ? { pinned: true as const } : {}),
    ...(thread.parentId ? { parent: thread.parentId } : {}),
    ...(thread.snoozed ? { away: "snoozed" as const, until: thread.snoozed.until } : thread.tidied ? { away: "tidied" as const } : {}),
    ...(group ? { group: group.slice(0, 80) } : {}),
    at: thread.lastActiveAt ?? thread.lastWorkedAt ?? thread.createdAt ?? "",
    row: rowFacts(thread, row),
    ...(thread.moving ? { mark: { moveId: thread.moving.moveId, to: thread.moving.to, ...(thread.moving.at ? { at: thread.moving.at } : {}) } } : {}),
    workspaceDir: space.workspaceDir,
  };
}

const leaf = (folder: string): string => basename(folder.replace(/\\/g, "/"));
const short = (words: string): string => words.slice(0, 80);

/** What a row's parts say of [thread], each rebuilt from the field named. */
/** A teammate's face for a phone: its known fields alone, each a short word, a dial or a drawn outline. */
function faceOf(raw: Record<string, unknown> | undefined): Record<string, string | number> {
  const known = Object.fromEntries(PHONE_FACE_KEYS.filter((key) => raw?.[key] !== undefined).map((key) => [key, raw![key]]));
  return phoneFace(known) ?? {};
}

function rowFacts(thread: ThreadRecord, row: ThreadListRow | undefined): PhoneRowFacts {
  const trees = thread.worktrees ?? [];
  const folders = trees.length > 0 ? trees.map((tree) => tree.folder) : (thread.folders ?? []);
  const ci = row?.ci?.state;
  const request = row?.ci?.mergeRequests?.find((one) => one.number !== undefined);
  const badge = row?.badges?.[0];
  return {
    ...(row?.model?.provider ? { provider: short(row.model.provider) } : {}),
    ...(row?.model?.model ? { model: short(row.model.model) } : {}),
    ...(folders[0] ? { repo: short(leaf(folders[0])) } : {}),
    ...(folders.length > 1 ? { moreRepos: folders.length - 1 } : {}),
    ...(trees[0]?.branch ? { branch: short(trees[0].branch) } : {}),
    ...(row?.git && (row.git.added > 0 || row.git.deleted > 0) ? { diff: { added: row.git.added, removed: row.git.deleted } } : {}),
    ...(ci === "failed" || ci === "passed" ? { ci } : ci === "running" || ci === "pending" ? { ci: "running" as const } : {}),
    ...(request ? { request: { label: `${request.saysMergeRequest ? "!" : "#"}${request.number}`, merged: request.merged } } : {}),
    ...(badge ? { ticket: short(badge.text ?? badge.label) } : {}),
    ...(row?.status?.kind ? { state: { kind: row.status.kind, ...(row.status.count !== undefined ? { count: row.status.count } : {}) } } : {}),
    ...(row?.asleep ? { asleep: true } : {}),
    ...(typeof thread.workedMs === "number" ? { workedMs: thread.workedMs } : {}),
  };
}

const STANDARD_ROWS: PhoneRows["lines"] = [
  { start: ["title"], end: ["ci", "diff"] },
  { start: ["provider", "state", "branch"], end: ["ticket", "request", "agentState"] },
];

/** The stored `threadRows` and `threadRowFill` as a phone draws them: known parts only, each once, the title always there. */
export function rowsForPhone(values: Record<string, unknown>): PhoneRows {
  const stored = (values.threadRows && typeof values.threadRows === "object" ? values.threadRows : {}) as { lines?: unknown; density?: unknown };
  const seen = new Set<string>();
  const side = (parts: unknown): PhoneRowPart[] =>
    (Array.isArray(parts) ? parts : [])
      .map((part) => (part === "asleep" ? "agentState" : part))
      .filter((part): part is PhoneRowPart => PHONE_ROW_PARTS.includes(part as PhoneRowPart) && !seen.has(part as string) && seen.add(part as string) !== undefined);
  let lines = (Array.isArray(stored.lines) ? stored.lines : [])
    .slice(0, 6)
    .map((line) => ({ start: side((line as { start?: unknown })?.start), end: side((line as { end?: unknown })?.end) }))
    .filter((line) => line.start.length + line.end.length > 0);
  if (lines.length === 0) lines = STANDARD_ROWS;
  else if (!seen.has("title")) lines[0]!.start.unshift("title");
  const density = (["compact", "comfortable", "roomy"] as const).find((d) => d === stored.density) ?? "comfortable";
  const fill = (["none", "soft", "card", "tone"] as const).find((f) => f === values.threadRowFill) ?? "none";
  return { lines, density, fill };
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((one) => typeof one === "object" && one !== null) : []);

/** A turns read as a phone gets it, newest first: each field named here, so nothing else the engine says rides along. */
export function turnsForPhone(result: Record<string, unknown>): PhoneTurn[] {
  return list(result.turns)
    .map((t) => ({
      id: text(t.id) ?? "",
      number: count(t.number),
      ...(text(t.prompt) ? { prompt: text(t.prompt) } : {}),
      endedAt: count(t.endedAt),
      ...(t.live === true || t.running === true ? { live: true } : {}),
      repos: list(t.repos).map((r) => ({ name: text(r.name) ?? "", files: count(r.files), added: count(r.added), removed: count(r.removed), ...(r.failed === true ? { failed: true } : {}) })),
    }))
    .filter((t) => t.id !== "")
    .sort((a, b) => b.number - a.number);
}

/** A turn's diff as a phone gets it. The engine has already cut it and taken this computer's paths out. */
export function filesForPhone(result: Record<string, unknown>): PhoneDiffFile[] {
  return list(result.files)
    .map((f) => ({
      path: text(f.path) ?? "",
      ...(text(f.oldPath) ? { oldPath: text(f.oldPath) } : {}),
      change: text(f.change) ?? "modified",
      added: count(f.added),
      removed: count(f.removed),
      ...(f.binary === true ? { binary: true } : {}),
      ...(text(f.hunks) !== undefined ? { hunks: text(f.hunks) } : {}),
    }))
    .filter((f) => f.path !== "");
}

/** The agents an engine has installed, with what each can be set to. */
const agentsOf = (reply: Extract<Reply, { type: "providers" }>): PhoneAgent[] =>
  reply.providers
    .filter((p) => p.installed)
    .map((p) => ({ id: p.id, name: p.name, models: p.models.map((m) => ({ id: m.id, name: m.name, ...(m.description ? { description: m.description.slice(0, 160) } : {}), ...(m.primary ? {} : { more: true as const }) })), efforts: [...p.efforts], ...(p.defaultModel ? { model: p.defaultModel } : {}), ...(p.defaultEffort ? { effort: p.defaultEffort } : {}), ...(p.boost ? { boost: p.boost } : {}) }));

const here = (t: ThreadRecord) => (!t.environmentId || t.environmentId === "local") && !t.archivedAt && !t.outcome && !t.movedTo;

/** The most shown files whose places the feed remembers; the oldest go first. */
const MAX_SHOWN_KEPT = 2000;

export class PhoneFeed {
  private rows: PhoneRows = rowsForPhone({});
  /** Teammates last listed for a phone, by the digest it names them with. */
  private readonly mates = new Map<string, { workspaceDir: string; id: string }>();
  /** Archived threads last shown to a phone, each with its space. */
  private readonly shelved = new Map<string, { workspaceDir: string; env?: string }>();
  /** The terminals a phone reads, by `screenKey`. */
  private readonly screens = new Map<string, { screen: Screen; readAt: number; engine: FeedEngine; sessionId: string }>();
  /** The shells a phone opened, which no window may be drawing, by `screenKey`. */
  private readonly opened = new Set<string>();
  /** The cards that wait on a yes, one an engine, with its own id for it: by the paired computer that asks, "" for this one. The first is the one phones are shown. */
  private readonly confirming = new Map<string, { card: PhoneConfirm; requestId: string }>();
  /** Where each shown file a phone was told of is, by thread and message: what a phone may ask for. */
  private readonly shownAt = new Map<string, { title: string; path: string; env?: string }>();
  /** The paired computers, by the store's id. */
  private readonly computers = new Map<string, Computer>();
  /** The paired computer each space's threads start on, by its folder here; none for this one. */
  private homes: Record<string, string> = {};
  /** Each space's groups, a thread's id to its group's name: kept here for the space's threads anywhere. */
  private readonly groups = new Map<string, Map<string, string>>();
  /** The engine each open chat is watched on, by thread. */
  private readonly watching = new Map<string, FeedEngine>();
  /** Phones waiting for a thread no list has yet, by thread. */
  private readonly unread = new Map<string, NodeJS.Timeout>();
  private toldEnvironments = "";
  private readonly moves?: PhoneMoves;
  /** The new projects phones make. */
  private readonly makes?: PhoneProjects;
  /** Threads that went to another computer, old id to new. */
  private readonly movedIds = new Map<string, string>();
  /** When each move's mark was first read here. */
  private readonly marks = new Map<string, number>();
  /** [workspacesDir]: `<data>/workspaces`, the only place on this computer a shown file is read from; without it none is. */
  constructor(
    private readonly workspacesDir?: string,
    private readonly stash?: PhoneStash,
    private readonly forward?: Forward,
    steady?: SteadyAsk,
    movePauseMs?: number,
    /** Has the project in a folder here start its threads on a paired computer, by the store's id. */
    private readonly setHome?: (workspaceDir: string, env: string) => void,
  ) {
    if (steady) this.makes = new PhoneProjects(steady, () => this.tell({ event: "making", data: this.makes!.list() }), (space, env) => this.saved(space, env));
    if (steady) this.moves = new PhoneMoves(steady, () => this.announce(), (move, targetSpace, ids) => this.landed(move, targetSpace, ids), movePauseMs);
  }

  private note(reply: ThreadChatReply | ThreadChatUpdateReply, env?: string): void {
    const noted = (m: ChatMessage) => {
      if (!m.shown || !shownKind(m.shown.path)) return;
      const key = `${reply.threadId}:${m.id}`;
      this.shownAt.delete(key);
      this.shownAt.set(key, { title: m.shown.title, path: m.shown.path, ...(env ? { env } : {}) });
    };
    for (const m of reply.messages) noted(m);
    for (const agent of (reply as ThreadChatReply).subAgents ?? []) for (const m of agent.feed) noted(m);
    while (this.shownAt.size > MAX_SHOWN_KEPT) this.shownAt.delete(this.shownAt.keys().next().value!);
  }

  private engine: FeedEngine | null = null;
  private readonly listeners = new Set<Listener>();
  /** The threads a phone may open, by the space they are in. */
  private readonly spaces = new Map<string, Listed[]>();
  private readonly known = new Map<string, Workspace>();
  /** The agents installed here, which a new thread may be started on. */
  private installed: PhoneAgent[] = [];
  private readonly settling = new Map<string, NodeJS.Timeout>();
  private poll: NodeJS.Timeout | undefined;
  private reading: Promise<void> | null = null;
  private told = "";
  /** Whether the spaces were read once: before that there is no list to tell. */
  private wasRead = false;

  /** The engine is there ([engine]) or gone (null). */
  connected(engine: FeedEngine | null): void {
    // A new connection is attached to nothing.
    this.forgetScreens(undefined);
    this.engine = engine;
    this.reading = null;
    this.confirming.delete("");
    this.tell({ event: "engine", data: { ready: engine !== null } });
    this.tellConfirm();
    this.announce();
    if (!engine) return;
    // An older engine says no, and the poll still finds what waits.
    void engine.ask({ type: "watchAgentNews" }).catch(() => undefined);
    // Shown the confirm cards as a window is, and sent one that already waits.
    void engine.ask({ type: "watchThreads", answersConfirms: true }).catch(() => undefined);
    if (this.listeners.size === 0) return;
    // After the first read: before it no thread is listed, and an open one would be told it is gone.
    void this.readAll()
      .catch(() => undefined)
      .then(() => {
        if (this.engine === engine) for (const thread of this.watched()) if (!this.find(thread)?.env) void this.watch(thread);
      });
  }

  /** The computers paired with this one now, and the one each space's threads start on. One no longer paired takes its threads with it. */
  paired(computers: { id: string; name: string }[], homes: Record<string, string>): void {
    this.homes = homes;
    const now = new Set(computers.map(({ id }) => id));
    for (const [env, computer] of this.computers) {
      if (now.has(env)) continue;
      clearTimeout(computer.settling);
      this.computers.delete(env);
      this.forgetScreens(env);
      if (this.confirming.delete(env)) this.tellConfirm();
    }
    for (const { id, name } of computers) {
      const known = this.computers.get(id);
      if (known) known.name = name;
      else this.computers.set(id, new Computer(id, name));
    }
    this.announce();
  }

  /** The paired computer [env]'s engine is there ([engine]) or gone (null). Its threads stay listed while it is away, and an ask of one is refused. */
  host(env: string, engine: FeedEngine | null): void {
    const computer = this.computers.get(env);
    if (!computer) return;
    computer.engine = engine;
    computer.sought.clear();
    // A new connection is attached to nothing, and is sent the card that waits again.
    this.forgetScreens(env);
    if (this.confirming.delete(env)) this.tellConfirm();
    this.announce();
    if (!engine) return;
    void computer.ask({ type: "watchAgentNews" }).catch(() => undefined);
    void computer.ask({ type: "watchThreads", answersBrowser: true, answersConfirms: true }).catch(() => undefined);
    if (this.listeners.size > 0) void this.readComputer(computer);
  }

  /** What the paired computer [env] says unasked. */
  hostHeard(env: string, reply: Reply): void {
    const computer = this.computers.get(env);
    if (!computer) return;
    if (reply.type === "operatorConfirm" || reply.type === "operatorConfirmClosed") return this.heardConfirm(reply, computer);
    if ((reply.type === "threadsChanged" || reply.type === "agentNews" || reply.type === "workspacesChanged" || reply.type === "threadChatChanged")) this.settleComputer(computer);
  }

  /** What the engine says unasked, on this connection or the app's own. */
  heard(reply: Reply): void {
    if (reply.type === "threadsChanged" || reply.type === "agentNews") this.settle(reply.workspaceDir);
    else if (reply.type === "workspacesChanged") this.settle("");
    else if (reply.type === "operatorConfirm" || reply.type === "operatorConfirmClosed") this.heardConfirm(reply);
    else if (reply.type === "threadChatChanged") {
      const thread = this.find(reply.threadId);
      if (thread && !thread.env) this.settle(thread.workspaceDir);
    }
  }

  /** A card came to wait or was answered, on this computer or on the paired one [on]. */
  private heardConfirm(reply: OperatorConfirmReply | OperatorConfirmClosedReply, on?: Computer): void {
    const from = on?.env ?? "";
    if (reply.type === "operatorConfirm") this.confirming.set(from, { card: confirmForPhone(reply, on), requestId: reply.requestId });
    else if (this.confirming.get(from)?.requestId !== reply.requestId) return;
    else this.confirming.delete(from);
    this.tellConfirm();
  }

  /** The card phones are shown: the one that has waited longest. */
  private card(): PhoneConfirm | null {
    return this.confirming.values().next().value?.card ?? null;
  }

  private tellConfirm(): void {
    this.tell({ event: "confirm", data: this.card() });
  }

  private forgetScreens(env: string | undefined): void {
    const mine = screenKey(env, "");
    for (const key of this.screens.keys()) if (key.startsWith(mine)) this.screens.delete(key);
  }

  /** A chat update, from this feed's own connections only: another's follows another watch. [env]: the paired computer it came from, which speaks for its own threads alone. */
  chat(reply: ThreadChatUpdateReply, env?: string): void {
    const listed = this.find(reply.threadId);
    if (listed ? listed.env !== env : env !== undefined) return;
    const wanting = [...this.listeners].filter((l) => l.thread === reply.threadId);
    if (wanting.length === 0) return;
    this.note(reply, env);
    const data = chatForPhone(reply);
    for (const listener of wanting) listener.tell({ event: "chat", data });
  }

  /** Tells [listener] the list now and as it changes, and its thread's chat; the answer stops it. */
  listen(listener: Listener): () => void {
    this.listeners.add(listener);
    listener.tell({ event: "engine", data: { ready: this.engine !== null } });
    listener.tell({ event: "environments", data: this.environments() });
    if (this.makes) listener.tell({ event: "making", data: this.makes.list() });
    if (this.told) {
      listener.tell({ event: "agents", data: this.installed });
      listener.tell({ event: "projects", data: this.projects() });
      listener.tell({ event: "threads", data: this.threads() });
    }
    if (this.card()) listener.tell({ event: "confirm", data: this.card() });
    listener.tell({ event: "rows", data: this.rows });
    void this.readAll().then(
      () => {
        if (!this.listeners.has(listener)) return;
        listener.tell({ event: "agents", data: this.installed });
        listener.tell({ event: "projects", data: this.projects() });
        listener.tell({ event: "threads", data: this.threads() });
        if (listener.thread) return this.watch(listener.thread);
      },
      () => undefined,
    );
    this.poll ??= setInterval(() => void this.readAll().catch(() => undefined), POLL_MS);
    return () => {
      this.listeners.delete(listener);
      if (listener.thread && !this.watched().includes(listener.thread)) {
        clearTimeout(this.unread.get(listener.thread));
        this.unread.delete(listener.thread);
        // Where the watch was taken: a paired computer's thread is not this engine's to hear of.
        void this.watching.get(listener.thread)?.ask({ type: "unwatchThread", threadId: listener.thread }).catch(() => undefined);
        this.watching.delete(listener.thread);
      }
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
    for (const timer of this.unread.values()) clearTimeout(timer);
    this.unread.clear();
    for (const computer of this.computers.values()) clearTimeout(computer.settling);
    this.listeners.clear();
  }

  /** Carries out [act]; the chat page an `earlier` asked for, the thread a `start` made, else nothing. [files]: a reply's pictures, where the server kept them. */
  async act(act: PhoneAct, files: string[] = []): Promise<PhoneDone> {
    // A picture is the server's to keep; nothing of it is the engine's.
    if (act.verb === "photo") throw new Refused("not an ask of the computer's engine");
    const engine = this.ready();
    if (act.verb === "confirm") {
      // Only the card that waits now, word for word as this phone was shown it.
      const [from, waiting] = [...this.confirming].find(([, one]) => one.card.id === act.confirm) ?? [];
      if (from === undefined || !waiting) throw new Refused("that is no longer waiting");
      const reply = await (from ? this.computers.get(from)! : engine).ask({ type: "answerOperatorConfirm", requestId: waiting.requestId, approve: act.approve });
      if (reply.type === "error") throw new Refused(reply.message || "the computer said no");
      return {};
    }
    if (act.verb === "start") return { thread: act.environment ? await this.startOn(engine, act, files) : await this.start(engine, act, files) };
    if (act.verb === "projectNew") return this.projectNew(engine, act);
    if (act.verb === "insights") return { insights: await this.insights(engine) };
    if (act.verb === "team") return { team: await this.team(engine) };
    if (act.verb === "mateForm" || act.verb === "mateSave" || act.verb === "mateRemove") {
      const listed = await engine.ask({ type: "teamRoles" });
      const roles = listed.type === "teamRoles" ? listed.roles : [];
      // Only a teammate the team list named, or a new one in a project this phone sees.
      if (act.verb !== "mateForm" || act.mate) if (act.mate && !this.mates.has(act.mate)) await this.team(engine);
      const mate = act.mate ? this.mates.get(act.mate) : undefined;
      if (act.mate && !mate) throw new Refused("no such teammate");
      if (act.verb === "mateForm") {
        if (!mate) return { form: { roles: roles.map((role) => role.key) } };
        const read = await engine.ask({ type: "teammate", workspaceDir: mate.workspaceDir, teammateId: mate.id });
        if (read.type !== "teammateRecord") throw new Refused("the teammate could not be read");
        const one = read.teammate;
        return { form: { roles: roles.map((role) => role.key), mate: { name: one.name.slice(0, 80), ...(one.role ? { role: one.role } : {}), job: one.intent.slice(0, 4000), ...(one.threadStart ? { threadStart: one.threadStart } : {}), ...(one.mayDo ? { mayDo: one.mayDo.slice(0, 4000) } : {}), ...(one.style ? { style: one.style.slice(0, 4000) } : {}), hue: one.hue ?? 0, agent: one.providerId ?? "claude", face: faceOf(one.face) } } };
      }
      if (act.verb === "mateRemove") {
        const gone = await engine.ask({ type: "removeTeammate", workspaceDir: mate!.workspaceDir, teammateId: mate!.id });
        if (gone.type === "error") throw new Refused(gone.message || "the teammate could not be removed");
        return { team: await this.team(engine) };
      }
      if (!this.installed.some((agent) => agent.id === act.agent)) throw new Refused("no such agent on this computer");
      const role = act.role === undefined ? undefined : roles.find((one) => one.key === act.role);
      if (act.role !== undefined && !role) throw new Refused("no such role");
      if (this.known.size === 0) await this.readAll();
      const workspaceDir = mate?.workspaceDir ?? [...this.known.values()].find((space) => projectId(space.workspaceDir) === act.project)?.workspaceDir;
      if (!workspaceDir) throw new Refused("no such project");
      const was = mate ? await engine.ask({ type: "teammate", workspaceDir, teammateId: mate.id }) : null;
      if (mate && was?.type !== "teammateRecord") throw new Refused("the teammate could not be read");
      const before = was?.type === "teammateRecord" ? was.teammate : undefined;
      // A job is rewritten only when the role changes or the phone sent words for it: what was written on the computer stays.
      const job: Record<string, unknown> =
        role && before?.role !== role.key
          ? { role: role.key, intent: role.intent, style: role.style, mayDo: role.mayDo, threadStart: role.threadStart }
          : !role && (before?.role || !before || (act.job !== undefined && act.job.trim() !== before.intent.trim()))
            ? { role: "", intent: (act.job ?? "").trim(), ...(before && !before.role ? {} : { style: "", mayDo: "", threadStart: "propose" }) }
            : {};
      if (!role && typeof job.intent === "string" && job.intent === "") throw new Refused("say what its job is");
      const agent = before && (before.providerId ?? "claude") === act.agent ? {} : { providerId: act.agent, model: "", effort: "" };
      const saved = await engine.ask({ type: "saveTeammate", workspaceDir, ...(mate ? { teammateId: mate.id } : {}), values: { name: act.name, hue: act.hue, face: { ...(before?.face ?? {}), ...act.face }, ...job, ...(act.mayDo === undefined ? {} : { mayDo: act.mayDo }), ...(act.style === undefined ? {} : { style: act.style }), ...(act.threadStart === undefined ? {} : { threadStart: act.threadStart }), ...agent } });
      if (saved.type === "error") throw new Refused(saved.message || "the teammate could not be saved");
      return { team: await this.team(engine) };
    }
    if (act.verb === "stash" || act.verb === "stashKeep" || act.verb === "stashDrop") {
      if (!this.stash) throw new Refused("the stash is not here");
      if (act.verb === "stashKeep" && !(await this.stash.keep(act.text))) throw new Refused("the stash is full");
      if (act.verb === "stashDrop") {
        // Only a prompt the stash holds now, found by the digest its list gave.
        const held = (await this.stash.list()).find((one) => stashKey(one.id) === act.stash);
        if (!held) throw new Refused("no such prompt");
        await this.stash.drop(held.id);
      }
      return { stash: (await this.stash.list()).filter((one) => one.text.trim() !== "").slice(0, 100).map((one) => ({ id: stashKey(one.id), text: one.text.slice(0, 20_000), at: one.at })) };
    }
    if (act.verb === "mateHome" || act.verb === "mateAutoSave" || act.verb === "mateAutoRemove" || act.verb === "mateAuto" || act.verb === "mateMemory" || act.verb === "mateMemorySave" || act.verb === "mateRefused") {
      if (!this.mates.has(act.mate)) await this.team(engine);
      const mate = this.mates.get(act.mate);
      if (!mate) throw new Refused("no such teammate");
      const at = { workspaceDir: mate.workspaceDir, teammateId: mate.id };
      if (act.verb === "mateMemory" || act.verb === "mateMemorySave") {
        const read = await engine.ask(act.verb === "mateMemory" ? { type: "teammateMemory", ...at } : { type: "saveTeammateMemory", ...at, ...(act.undo ? { undo: true } : { text: act.text ?? "" }) });
        if (read.type !== "teammateMemory") throw new Refused(read.type === "error" && read.message ? read.message : "the memory could not be read");
        return { memory: { text: read.memory.slice(0, 100_000), canUndo: read.canUndoMemory } };
      }
      const home = async () => {
        const read = await engine.ask({ type: "teammateHome", ...at });
        if (read.type !== "teammateHome") throw new Refused("its Home could not be read");
        return read;
      };
      if (act.verb === "mateAuto" || act.verb === "mateRefused") {
        // Only an automation or a refused trigger its Home lists now.
        const now = await home();
        if (act.verb === "mateRefused") {
          if (!now.refused.some((one) => one.id === act.refused)) throw new Refused("its Home lists no such trigger");
          const gone = await engine.ask({ type: "answerRefusedTrigger", ...at, refusedId: act.refused, allow: act.allow === true });
          if (gone.type === "error") throw new Refused(gone.message || "that could not be dismissed");
        } else {
          if (!now.automations.some((one) => one.id === act.automation)) throw new Refused("its Home lists no such automation");
          const done = await engine.ask(act.run ? { type: "runTeammateAutomation", ...at, automationId: act.automation } : { type: "setTeammateAutomation", ...at, automationId: act.automation, paused: act.paused === true });
          if (done.type === "error") throw new Refused(done.message || "that could not be done");
        }
      }
      if (act.verb === "mateAutoSave" || act.verb === "mateAutoRemove") {
        // The whole list as its Home has it now, with the one named changed, added or left out: the others are kept as they are.
        const now = await home();
        const kept = now.automations.map((a) => ({ id: a.id, name: a.name, prompt: a.prompt, when: a.when, paused: a.paused ?? false }));
        const at2 = act.automation === undefined ? -1 : kept.findIndex((one) => one.id === act.automation);
        if (act.automation !== undefined && at2 < 0) throw new Refused("its Home lists no such automation");
        let next = kept;
        if (act.verb === "mateAutoRemove") next = kept.filter((_, index) => index !== at2);
        else if (at2 >= 0) next = kept.map((one, index) => (index === at2 ? { ...one, name: act.name, prompt: act.prompt, ...(act.when ? { when: act.when as Record<string, unknown> } : {}) } : one));
        else {
          if (kept.length >= 50) throw new Refused("it has too many automations");
          const base = act.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "automation";
          let fresh = base;
          for (let n = 2; kept.some((one) => one.id === fresh); n++) fresh = `${base}-${n}`;
          next = [...kept, { id: fresh, name: act.name, prompt: act.prompt, when: act.when as Record<string, unknown>, paused: false }];
        }
        const saved = await engine.ask({ type: "saveTeammate", ...at, values: { automations: next } });
        if (saved.type === "error") throw new Refused(saved.message || "the automation could not be saved");
      }
      const read = await home();
      const word = (v: unknown, most = 80): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, most) : undefined);
      return {
        home: {
          automations: read.automations.slice(0, 50).map((a) => {
            const when = a.when as Record<string, unknown>;
            const path = word(when.path, 400);
            // A watched file by its name alone: a phone is told no path.
            const shaped = { on: word(when.on), path: path ? basename(path.replace(/\\/g, "/")) : undefined, source: word(when.source), cron: word(when.cron), every: word(when.every), at: word(when.at), day: word(when.day) };
            return { id: a.id, name: a.name.slice(0, 120), prompt: a.prompt.slice(0, 2_000), when: Object.fromEntries(Object.entries(shaped).filter(([, v]) => v !== undefined)), paused: a.paused === true, ...(a.nextMs === undefined ? {} : { nextMs: a.nextMs }) };
          }),
          runs: read.runs.slice(-40).map((r) => ({ id: r.id, name: r.name.slice(0, 120), trigger: r.trigger.slice(0, 80), startedMs: r.startedMs, ...(r.endedMs === undefined ? {} : { endedMs: r.endedMs }), status: r.status, ...(r.result ? { result: cut(r.result) ?? "" } : {}), ...(r.late ? { late: true as const } : {}) })),
          refused: read.refused.slice(0, 20).map((r) => ({ id: r.id, source: r.source.slice(0, 120), ...(r.text ? { text: r.text.slice(0, 400) } : {}), atMs: r.atMs })),
          threads: read.threads.slice(0, 60).map((t) => ({ thread: t.threadId, title: t.title.slice(0, 200), status: t.status, ...(t.note ? { note: t.note.slice(0, 400) } : {}) })),
        },
      };
    }
    if (act.verb === "mateShown" || act.verb === "mateAccounts" || act.verb === "mateAccount") {
      if (!this.mates.has(act.mate)) await this.team(engine);
      const mate = this.mates.get(act.mate);
      if (!mate) throw new Refused("no such teammate");
      if (act.verb === "mateShown") {
        const at = this.shownAt.get(`mate:${act.mate}:${act.message}`);
        const shown = at && this.workspacesDir ? await readShown(this.workspacesDir, at.path, at.title) : null;
        if (!shown) throw new Refused("that could not be shown");
        return { shown };
      }
      // Its chat as the account hub knows it, moved and pinned as a thread is.
      return this.accountsAt(engine, { workspaceDir: mate.workspaceDir, threadId: `team-${mate.id}` }, act.verb === "mateAccount" ? { agent: act.agent, slot: act.slot } : undefined);
    }
    if (act.verb === "mateTune" || act.verb === "mateClear" || act.verb === "mateAccess") {
      if (!this.mates.has(act.mate)) await this.team(engine);
      const mate = this.mates.get(act.mate);
      if (!mate) throw new Refused("no such teammate");
      const at = { workspaceDir: mate.workspaceDir, teammateId: mate.id };
      if (act.verb === "mateAccess") {
        const set = await engine.ask({ type: "saveTeammate", ...at, values: { access: act.access } });
        if (set.type === "error") throw new Refused(set.message || "that could not be set");
        const now = await engine.ask({ type: "readTeammateChat", ...at });
        return { mate: { working: now.type === "teammateChat" && (now.working || now.waking === true), messages: [], ...(now.type === "teammateChat" && now.access ? { access: now.access } : {}) } };
      }
      if (act.verb === "mateClear") {
        const cleared = await engine.ask({ type: "clearTeammateChat", ...at });
        if (cleared.type === "error") throw new Refused(cleared.message || "the chat could not be cleared");
        return { mate: { working: false, messages: [] } };
      }
      const read = await engine.ask({ type: "teammate", ...at });
      if (read.type !== "teammateRecord") throw new Refused("the teammate could not be read");
      const on = read.teammate.providerId ?? "claude";
      const agent = act.agent ?? on;
      // Only an installed agent, and a model and level it lists; another agent starts on its own unless one is named.
      this.offered(agent, act);
      const moved = agent !== on;
      const saved = await engine.ask({ type: "saveTeammate", ...at, values: { ...(moved ? { providerId: agent, model: act.model ?? "", effort: act.effort ?? "" } : { ...(act.model === undefined ? {} : { model: act.model }), ...(act.effort === undefined ? {} : { effort: act.effort }) }) } });
      if (saved.type === "error") throw new Refused(saved.message || "that could not be set");
      return { team: await this.team(engine) };
    }
    if (act.verb === "mate" || act.verb === "mateSay" || act.verb === "mateStop" || act.verb === "mateApprove" || act.verb === "mateProposal") {
      // Only a teammate the team list named.
      if (!this.mates.has(act.mate)) await this.team(engine);
      const mate = this.mates.get(act.mate);
      if (!mate) throw new Refused("no such teammate");
      const at = { workspaceDir: mate.workspaceDir, teammateId: mate.id };
      if (act.verb === "mateSay") {
        // Only threads this feed lists in the teammate's own project, under the titles the computer has.
        const threadRefs = (act.refs ?? []).map((ref) => {
          const found = this.find(ref);
          if (!found || found.env || found.workspaceDir !== mate.workspaceDir) throw new Refused("no such thread to refer to");
          return { threadId: found.id, title: found.title };
        });
        const said = await engine.ask({ type: "teammateTurn", ...at, text: act.text, ...(files.length > 0 ? { attachments: files } : {}), ...(threadRefs.length > 0 ? { threadRefs } : {}) });
        if (said.type === "error") throw new Refused(said.message || "the teammate did not take it");
      }
      if (act.verb === "mateStop") {
        const stopped = await engine.ask({ type: "stopTeammate", ...at });
        if (stopped.type === "error") throw new Refused(stopped.message || "the teammate could not be stopped");
      }
      let started: string | undefined;
      if (act.verb === "mateApprove" || act.verb === "mateProposal") {
        const now = await engine.ask({ type: "readTeammateChat", ...at });
        if (now.type !== "teammateChat") throw new Refused("the teammate's chat could not be read");
        if (act.verb === "mateApprove") {
          // Only the very approval its chat showed: the token carries a digest of the tool use.
          const waiting = now.approvals?.find((a) => approvalToken(a) === act.requestId);
          if (!waiting) throw new Refused("the chat is not waiting on that");
          const answered = await engine.ask({ type: "answerApproval", ...at, requestId: waiting.requestId, allow: act.allow });
          if (answered.type === "error") throw new Refused(answered.message || "that could not be answered");
        } else {
          const p = now.proposal;
          if (!p || p.id !== act.proposal || p.status !== "proposed") throw new Refused("the teammate proposes no such thread now");
          const proposal = { type: "teammateProposal", ...at, proposalId: p.id } as const;
          if (!act.start) {
            const closed = await engine.ask({ ...proposal, action: "dismiss" });
            if (closed.type === "error") throw new Refused(closed.message || "the proposal could not be closed");
          } else {
            // On the repo and branch the teammate named, in its own project: a phone names neither.
            const folders = (this.known.get(mate.workspaceDir)?.folders ?? []).filter((folder) => !this.known.get(mate.workspaceDir)?.missing?.includes(folder));
            const key = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
            const wanted = key((p.repo ?? "").trim());
            const folder = (wanted ? (folders.find((f) => key(f) === wanted) ?? folders.find((f) => basename(key(f)) === wanted)) : undefined) ?? (folders.length === 1 ? folders[0] : undefined);
            if (!folder) throw new Refused("the proposal names no repo of this project");
            const title = act.title ?? p.title;
            const brief = act.brief ?? p.brief ?? "";
            const claimed = await engine.ask({ ...proposal, action: "claim" });
            if (claimed.type === "error") throw new Refused(claimed.message || "the proposal was taken elsewhere");
            try {
              const made = await engine.ask({ type: "createThread", workspaceDir: mate.workspaceDir, title, repos: [folder], ...(p.branch ? { branch: p.branch } : {}), teammateId: mate.id, proposalId: p.id });
              if (made.type !== "thread") throw new Refused(made.type === "error" && made.message ? made.message : "the thread could not be started");
              started = made.thread.id;
              if (brief) await engine.ask({ type: "queueTurn", workspaceDir: mate.workspaceDir, threadId: started, text: brief });
              await engine.ask({ ...proposal, action: "started", threadId: started, title, brief });
              const space = this.known.get(mate.workspaceDir);
              if (space) void this.readSpace(engine, space).then(() => this.announce()).catch(() => undefined);
            } catch (error) {
              if (!started) await engine.ask({ ...proposal, action: "release" }).catch(() => undefined);
              throw error;
            }
          }
        }
      }
      const read = await engine.ask({ type: "readTeammateChat", ...at });
      if (read.type !== "teammateChat") throw new Refused("the teammate's chat could not be read");
      // Its skills only when the chat is opened: a poll asks for the messages alone.
      const skills = act.verb === "mate" ? await engine.ask({ type: "teammateSkills", ...at }).catch(() => null) : null;
      return {
        mate: {
          ...(skills?.type === "threadSkills" ? { commands: ["deep-dive", "brainstorm", ...skills.skills.map((one) => one.name).filter((name) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(name))].slice(0, 80) } : {}),
          working: read.working || read.waking === true,
          messages: (read.messages as unknown as ChatMessage[]).slice(-200).map((m) => (m.shown && shownKind(m.shown.path) && this.shownAt.set(`mate:${act.mate}:${m.id}`, { title: m.shown.title, path: m.shown.path }), m)).map(messageOf).map(wordsAlone),
          ...(read.approvals?.length ? { approvals: read.approvals.map((a) => ({ requestId: approvalToken(a), tool: a.tool, input: a.input, reason: a.reason, canRemember: false })) } : {}),
          ...(read.proposal ? { proposal: { id: read.proposal.id, title: cut(read.proposal.title) ?? "", ...(read.proposal.brief ? { brief: read.proposal.brief.slice(0, 20_000) } : {}), ...(read.proposal.repo ? { repo: basename(read.proposal.repo.replace(/\\/g, "/")) } : {}), ...(read.proposal.branch ? { branch: read.proposal.branch.slice(0, 200) } : {}), busy: read.proposal.status !== "proposed" } } : {}),
          ...(read.access ? { access: read.access } : {}),
          ...(read.drafting ? { drafting: (read.drafting.title ?? "").slice(0, 200) } : {}),
          ...(read.workflowRuns?.length ? { workflowRuns: read.workflowRuns.map(runOf) } : {}),
          ...(started ? { started } : {}),
        },
      };
    }
    if (act.verb === "archived") return { archived: await this.archivedThreads(engine) };
    if (act.verb === "restore") {
      // Only one this phone was just shown in the archive.
      if (!this.shelved.has(act.thread)) await this.archivedThreads(engine);
      const at = this.shelved.get(act.thread);
      const computer = at?.env === undefined ? undefined : this.computers.get(at.env);
      if (!at || (at.env !== undefined && !computer)) throw new Refused("no such archived thread");
      const done = await (computer ?? engine).ask({ type: "archiveThread", workspaceDir: at.workspaceDir, threadId: act.thread, archived: false });
      if (computer) this.settleComputer(computer);
      if (done.type === "error") throw new Refused(done.message || "the thread could not be brought back");
      return { archived: await this.archivedThreads(engine) };
    }
    if (act.verb === "search") {
      if (this.spaces.size === 0) await this.readAll();
      const query = { type: "searchMessages", query: act.text } as const;
      const ready = [...this.computers.values()].filter((computer) => computer.ready);
      const [found, ...far] = await Promise.all([engine.ask(query), ...ready.map((computer) => inTime(computer.ask(query)))]);
      if (found?.type !== "messagesFound") throw new Refused("the search could not be run");
      const answers = [{ env: undefined as string | undefined, reply: found }, ...far.flatMap((reply, i) => (reply?.type === "messagesFound" ? [{ env: ready[i]!.env, reply }] : []))];
      // Only what was said in a thread this phone lists, on the computer it is on.
      const hits = answers.flatMap(({ env, reply }) => reply.hits.map((hit) => ({ env, hit }))).flatMap(({ env, hit }): PhoneHit[] => {
        const thread = this.find(hit.threadId);
        if (!thread || thread.env !== env || thread.workspaceDir !== hit.workspaceDir) return [];
        return [{ thread: thread.id, title: thread.title, space: thread.space, mine: hit.mine, at: hit.at, text: hit.text.slice(0, 400), start: Math.min(hit.start, 400), end: Math.min(hit.end, 400) }];
      });
      return { hits: hits.sort((a, b) => b.at - a.at).slice(0, 60), more: answers.some(({ reply }) => reply.left > 0) };
    }
    if (act.verb === "usage") {
      const read = await engine.ask({ type: "harnessUsage" });
      if (read.type !== "harnessUsage") throw new Refused("the usage could not be read");
      return {
        usage: read.harnesses.slice(0, 12).map((one) => ({
          agent: one.provider,
          name: one.name.slice(0, 60),
          known: one.known,
          ...(one.percent === undefined ? {} : { percent: one.percent }),
          ...(one.windowLabel ? { window: one.windowLabel.slice(0, 60) } : {}),
          ...(one.resetText ? { reset: one.resetText.slice(0, 80) } : {}),
          windows: one.windows.slice(0, 6).map((w) => ({ label: w.label.slice(0, 60), percent: w.percent, ...(w.resetText ? { reset: w.resetText.slice(0, 80) } : {}) })),
        })),
      };
    }
    if (act.verb === "prefs" || act.verb === "prefSet") return { prefs: await this.prefs(engine, act) };
    if (!this.find(act.thread)) await this.readAll();
    const thread = this.find(act.thread);
    if (!thread) throw new Refused("no such thread");
    const computer = this.computerOf(thread);
    // A wait ends here, wherever its thread is and whether or not that computer is there.
    if (act.verb === "moveCancel" && this.moves?.cancel(thread.id)) return {};
    // On a paired computer, asked of that computer's engine and no other.
    computer?.check();
    const on = computer ?? engine;
    if (act.verb === "movePlan") return { move: await this.movePlan(on, thread) };
    if (act.verb === "moveThread") return this.moveThread(act, thread);
    if (act.verb === "moveCancel") {
      if (!thread.mark) return {};
      const aborted = await on.ask({ type: "abortThreadMove", workspaceDir: thread.workspaceDir, moveId: thread.mark.moveId });
      if (aborted.type === "error") throw new Refused(l10n.environments.moveAbortFailed(wordsOf(thread, aborted.message ?? "")));
      if (computer) await this.readAgain(computer);
      else await this.readHome(thread.workspaceDir);
      return {};
    }
    const going = NOT_WHILE_MOVING.has(act.verb) ? this.movingOf(thread) : undefined;
    if (going?.state === "moving") throw new Refused(`it is being moved to ${going.to}: wait until it is there, or cancel the move`);
    if (act.verb === "tune") return { tuning: await this.tune(on, computer?.agents ?? this.installed, act, thread.workspaceDir) };
    if (act.verb === "accounts" || act.verb === "account") return this.accountsAt(on, { workspaceDir: thread.workspaceDir, threadId: thread.id }, act.verb === "account" ? act : undefined);
    if (act.verb === "preview") throw new Refused("not an ask of the computer's engine");
    return this.onThread(on, act, thread, computer ? await sendPhotos(computer, thread.workspaceDir, files) : files);
  }

  private computerOf(thread: Listed): Computer | undefined {
    return thread.env === undefined ? undefined : this.computers.get(thread.env);
  }

  /** Where [thread]'s move has got to: one this feed runs, else what its engine's mark says of one from a window or left part way. */
  private movingOf(thread: Listed): PhoneMoving | undefined {
    const mine = this.moves?.of(thread.id);
    if (mine || !thread.mark) return mine;
    const { moveId, to, at } = thread.mark;
    if (!this.marks.has(moveId)) this.marks.set(moveId, Date.now());
    // Another computer's clock says nothing here, so its marks are timed from when they were first read.
    const since = Math.min(this.marks.get(moveId)!, (thread.env ? NaN : Date.parse(at ?? "")) || Infinity);
    return Date.now() - since < MARK_LIVE_MS ? { to: to.slice(0, 120), state: "moving" } : { to: to.slice(0, 120), state: "failed", why: l10n.environments.moveLeftUndone };
  }

  /** [env], "local" or a paired computer, as one end of a move. */
  private moveEnd(env: string): PhoneMove["from"] {
    const t = l10n.environments;
    const computer = this.computers.get(env);
    const name = computer?.name ?? this.environments()[0]!.name;
    const capabilities = env === PHONE_LOCAL ? this.engine?.capabilities : computer?.capabilities;
    const away = env === PHONE_LOCAL ? !this.engine : !computer?.engine;
    return { engine: env, name, barred: away ? t.disabledOffline(name) : capabilities?.includes("tmove1") ? null : t.moveUnsupported(name) };
  }

  /** [thread] and the sub-threads listed under it. */
  private groupOf(thread: Listed): string[] {
    const ids = [thread.id];
    const all = [...[...this.spaces.values()].flat(), ...this.farThreads()].filter((one) => one.env === thread.env);
    for (const id of ids) for (const one of all) if (one.parent === id && !ids.includes(one.id)) ids.push(one.id);
    return ids;
  }

  /** Why no thread of [thread]'s project can be on another computer, or null. */
  private keptHere(thread: Listed): string | null {
    const space = this.known.get(thread.home ?? thread.workspaceDir);
    return space && shareable(space) ? null : `${space?.label || "a thread with no project"} runs on this computer alone`;
  }

  /** What moving [thread] would take, asked of its own computer's engine [on], and where it can go. */
  private async movePlan(on: FeedEngine, thread: Listed): Promise<PhoneMovePlan> {
    const here = thread.env ?? PHONE_LOCAL;
    const from = this.moveEnd(here);
    const group = this.groupOf(thread);
    const targets = [PHONE_LOCAL, ...this.computers.keys()]
      .filter((env) => env !== here)
      .map((env) => {
        const { name, barred } = this.moveEnd(env);
        const why = barred ?? this.keptHere(thread);
        return { id: this.computers.get(env)?.id ?? PHONE_LOCAL, name: name.slice(0, 120), ok: why === null, ...(why ? { why } : {}) };
      });
    const base = { from: from.name.slice(0, 120), running: false, subs: group.length - 1, repos: [], targets };
    const barred = this.moves ? from.barred : "a thread cannot be moved from a phone here";
    if (barred) return { ...base, why: barred };
    const already = this.movingOf(thread);
    if (already && already.state !== "failed") return { ...base, why: `it is already being moved to ${already.to}` };
    const planned = await on.ask({ type: "planThreadMove", workspaceDir: thread.workspaceDir, threadId: thread.id }).catch((error: unknown) => ({ type: "error" as const, message: error instanceof Error ? error.message : undefined, code: (error as { code?: string }).code }));
    const running = planned.type === "error" && planned.code === "chatUnavailable";
    if (planned.type !== "threadMovePlan" && !running) return { ...base, why: ((planned.type === "error" && wordsOf(thread, planned.message ?? "")) || "it cannot be moved now").slice(0, 600) };
    // The plan names each repo; its checkout says how much of it is not committed. A busy thread has no plan, and its worktrees are the repos.
    const ids = planned.type === "threadMovePlan" ? [...new Set(planned.repos.map((repo) => repo.threadId))] : group;
    const checkouts = (await Promise.all(ids.slice(0, 40).map((id) => this.checkouts(on, { ...thread, id }).catch(() => [])))).flat();
    const changed = new Map(checkouts.map((one) => [one.path, one.changed ?? 0]));
    const repos =
      planned.type === "threadMovePlan"
        ? planned.repos.map((repo) => ({ name: repo.name, uncommitted: repo.uncommitted ? Math.max(1, changed.get(repo.path) ?? 0) : 0 }))
        : [...new Map(checkouts.filter((one) => one.path !== one.folder).map((one) => [one.path, { name: one.name || basename(one.folder.replace(/\\/g, "/")), uncommitted: one.changed ?? 0 }])).values()];
    return { ...base, running, subs: planned.type === "threadMovePlan" ? planned.threads.length - 1 : base.subs, repos: repos.slice(0, 60).map((repo) => ({ ...repo, name: repo.name.slice(0, 120) })) };
  }

  /** Begins [thread]'s move to the computer [act] names, one `environments` listed. */
  private async moveThread(act: Extract<PhoneAct, { verb: "moveThread" }>, thread: Listed): Promise<PhoneDone> {
    if (!this.moves) throw new Refused("a thread cannot be moved from a phone here");
    const env = act.environment === PHONE_LOCAL ? PHONE_LOCAL : this.named(act.environment).env;
    if (env === (thread.env ?? PHONE_LOCAL)) throw new Refused("the thread is on that computer already");
    const kept = this.keptHere(thread);
    if (kept) throw new Refused(kept);
    const space = this.known.get(thread.home ?? thread.workspaceDir)!;
    await this.moves.start({
      thread: thread.id,
      group: this.groupOf(thread),
      space,
      sourceSpace: thread.workspaceDir,
      from: this.moveEnd(thread.env ?? PHONE_LOCAL),
      to: this.moveEnd(env),
      home: this.homes[space.workspaceDir] === env,
      ...(act.when ? { when: act.when } : {}),
    });
    return {};
  }

  /** [move] is over: both computers' lists read again, then every phone told each thread's new id. */
  private async landed(move: PhoneMove, targetSpace: string, ids: { from: string; to: string }[]): Promise<void> {
    for (const { from, to } of ids) this.movedIds.set(from, to);
    while (this.movedIds.size > MAX_MOVED_KEPT) this.movedIds.delete(this.movedIds.keys().next().value!);
    this.computers.get(move.to.engine)?.spaces.set(move.space.workspaceDir, targetSpace);
    await Promise.all(
      [move.from.engine, move.to.engine].map((engine) => {
        const computer = this.computers.get(engine);
        return (computer ? this.readAgain(computer) : this.readHome(move.space.workspaceDir)).catch(() => undefined);
      }),
    );
    // One that dropped since is not listed as it was: the thread is not there any longer.
    const gone = new Set(ids.map(({ from }) => from));
    const left = this.computers.get(move.from.engine)?.threads;
    for (const [home, threads] of left ?? []) left!.set(home, threads.filter((one) => !gone.has(one.id)));
    this.announce();
    for (const pair of ids) this.tell({ event: "moved", data: pair });
  }

  /** [computer]'s threads read now, and not by a read that began before. */
  private async readAgain(computer: Computer): Promise<void> {
    await computer.reading;
    await this.readComputer(computer);
  }

  private async readHome(workspaceDir: string): Promise<void> {
    const space = this.known.get(workspaceDir);
    if (!space || !this.engine) return;
    await this.readSpace(this.engine, space);
    this.announce();
  }

  /** Turns [act] down before its pictures are spent, when they could not go where it does. */
  async takesPhotos(act: PhoneAct): Promise<void> {
    const computer = act.verb === "start" ? (act.environment ? this.named(act.environment) : undefined) : act.verb === "reply" ? await this.found(act.thread).then((thread) => this.computerOf(thread)) : undefined;
    if (computer) takesPhotos(computer);
  }

  /** The thread a phone named, looked for afresh when no list has it. */
  private async found(id: string): Promise<Listed> {
    if (!this.find(id)) await this.readAll();
    const thread = this.find(id);
    if (!thread) throw new Refused("no such thread");
    return thread;
  }

  /** The paired computer the list named [id]. */
  private named(id: string): Computer {
    const computer = [...this.computers.values()].find((one) => one.id === id);
    if (!computer) throw new Refused("no such computer");
    return computer;
  }

  /** The accounts for the chat [at] names, after moving it to the one [move] picks. */
  private async accountsAt(engine: FeedEngine, at: { workspaceDir: string; threadId: string }, move?: { agent: string; slot: string; all?: true }): Promise<PhoneDone> {
    {
      let view = await engine.ask({ type: "harnessAccounts", ...at });
      if (view.type !== "harnessAccounts") throw new Refused("the accounts could not be read");
      if (move) {
        const act = move;
        // Only an account the engine lists now and has signed in: a phone never adds one, signs one in or removes one.
        const provider = (view.providers as AccountProvider[]).find((one) => one.id === act.agent);
        const slot = provider?.slots.find((one) => slotKey(provider.id, one.id) === act.slot);
        if (!provider || !slot) throw new Refused("no such account");
        if (slot.state !== "signedIn") throw new Refused("that account is not signed in");
        view = await engine.ask({ type: "harnessAccountAction", action: act.all ? "switch" : "moveThread", providerId: provider.id, slotId: slot.id, ...at });
        if (view.type !== "harnessAccounts") throw new Refused(view.type === "error" && view.message ? view.message : "the account could not be switched");
      }
      return {
        accounts: (view.providers as AccountProvider[]).slice(0, 12).map((p) => ({
          agent: p.id,
          name: String(p.displayName).slice(0, 60),
          on: slotKey(p.id, p.threadSlotId ?? p.resolvedSlotId),
          slots: p.slots
            .filter((slot) => !slot.duplicateOf)
            .slice(0, 12)
            .map((slot) => ({ id: slotKey(p.id, slot.id), name: (slot.nickname || slot.label?.email || "").slice(0, 120), ...(slot.label?.subscriptionType ? { plan: slot.label.subscriptionType.slice(0, 40) } : {}), signedIn: slot.state === "signedIn", system: slot.isAmbient, ...(slot.limit?.status === "reached" && (slot.limit.resetsAt === undefined || slot.limit.resetsAt > Date.now()) ? { limited: true as const } : {}) })),
        })),
      };
    }
  }

  /** The rest of what a phone asks of a thread it names. */
  private async onThread(engine: FeedEngine, act: Exclude<Extract<PhoneAct, { thread: string }>, { verb: "movePlan" | "moveThread" | "moveCancel" | "restore" | "tune" | "accounts" | "account" | "preview" }>, thread: Listed, files: string[]): Promise<PhoneDone> {
    if (act.verb === "runs") return { runs: (await this.served(engine, thread)).map(({ row, target }) => ({ id: runId(row.sessionId), title: row.title.slice(0, 120), at: `localhost:${target.port}`, byAgent: row.byAgent })) };
    if (act.verb === "prs") {
      const reply = await engine.ask({ type: "pullRequests", workspaceDir: thread.workspaceDir, threadId: thread.id });
      if (reply.type !== "pullRequests") throw new Refused("the pull requests could not be read");
      return { prs: reply.repos.slice(0, 40).map(requestsForPhone) };
    }
    if (act.verb === "sides" || act.verb === "sideAsk") {
      if (act.verb === "sideAsk") {
        const asked = await engine.ask({ type: "askSideChat", workspaceDir: thread.workspaceDir, threadId: thread.id, question: act.text, ...(act.side ? { sideChatId: act.side } : {}) });
        if (asked.type === "error") throw new Refused(asked.message || "that could not be asked");
      }
      const reply = await engine.ask({ type: "sideChats", workspaceDir: thread.workspaceDir, threadId: thread.id });
      if (reply.type !== "sideChats") throw new Refused("the side chats could not be read");
      return { sides: reply.chats.slice(0, 50).map((chat) => ({ id: chat.id, title: chat.title.slice(0, 200), exchanges: chat.exchanges.slice(-40).map((one) => ({ id: one.id, question: one.question.slice(0, MAX_SIDE_TEXT), answer: one.answer.slice(0, MAX_SIDE_TEXT), state: one.state, ...(one.error ? { error: wordsOf(thread, one.error).slice(0, 400) } : {}) })) })) };
    }
    if (act.verb === "terms") return { terms: await this.termsOf(engine, thread) };
    if (act.verb === "snooze" || act.verb === "tidy") {
      const at = { workspaceDir: thread.workspaceDir, threadId: thread.id };
      const done = await engine.ask(act.verb === "snooze" ? { type: "snoozeThread", ...at, until: act.hours === 0 ? null : Date.now() + act.hours * 3_600_000 } : { type: "tidyThread", ...at, tidied: act.tidied });
      if (done.type === "error") throw new Refused(done.message || "the thread could not be put away");
      return {};
    }
    if (act.verb === "groups" || act.verb === "group") {
      // A space's groups are kept here, for its threads on another computer too.
      const local = this.ready();
      const workspaceDir = thread.home ?? thread.workspaceDir;
      if (thread.env && !local.capabilities?.includes("tgrp2")) throw new Refused("this computer cannot group a thread on another one");
      const read = await local.ask({ type: "threadGroups", workspaceDir });
      if (read.type !== "threadGroups") throw new Refused("the groups could not be read");
      let groups = read.groups;
      if (act.verb === "group") {
        // Only a group this space has now.
        if (act.group !== undefined && !groups.some((one) => one.id === act.group)) throw new Refused("no such group");
        const moved = await local.ask({ type: "setThreadGroup", workspaceDir, threadId: thread.id, ...(act.group === undefined ? {} : { groupId: act.group }), ...(thread.env ? { elsewhere: true } : {}) });
        if (moved.type !== "threadGroups") throw new Refused(moved.type === "error" ? moved.message || "the thread could not be moved" : "the thread could not be moved");
        groups = moved.groups;
        this.groups.set(workspaceDir, new Map(groups.flatMap((group) => group.threadIds.map((id) => [id, group.name] as const))));
        for (const computer of this.computers.values()) {
          const there = computer.spaces.get(workspaceDir);
          if (!there || !computer.ready) continue;
          // Each computer that has the space keeps the same groups; one that is away catches up from the window.
          if (moved.updatedAt !== undefined && computer.capabilities.includes("tgrp2")) void computer.ask({ type: "putThreadGroups", workspaceDir: there, groups, updatedAt: moved.updatedAt }).catch(() => undefined);
          this.settleComputer(computer);
        }
      }
      return { groups: groups.slice(0, 60).map((one) => ({ id: one.id, name: one.name.slice(0, 80), on: one.threadIds.includes(thread.id) })) };
    }
    if (act.verb === "pin") {
      const done = await engine.ask({ type: "pinThread", workspaceDir: thread.workspaceDir, threadId: thread.id, pinned: act.pinned });
      if (done.type === "error") throw new Refused(done.message || "the thread could not be pinned");
      return {};
    }
    if (act.verb === "retitle") {
      // Its brief is its first words, as the window reads it.
      const read = await engine.ask({ type: "readThreadChat", workspaceDir: thread.workspaceDir, threadId: thread.id, limit: 200 });
      const first = read.type === "threadChat" ? read.messages.find((m) => m.kind === "user")?.text : undefined;
      const brief = [first, thread.title].find((text) => text?.trim())?.trim();
      if (!brief) throw new Refused("this thread has nothing to be named from yet");
      const named = await engine.ask({ type: "nameThread", brief: brief.slice(0, 8000), workspaceDir: thread.workspaceDir });
      const title = named.type === "threadName" ? named.title?.trim() : "";
      if (!title) throw new Refused("no new title came back");
      const done = await engine.ask({ type: "renameThread", workspaceDir: thread.workspaceDir, threadId: thread.id, title: title.slice(0, 200) });
      if (done.type === "error") throw new Refused(done.message || "the thread could not be renamed");
      return {};
    }
    if (act.verb === "termOpen") {
      const open = await this.terminals(engine, thread);
      if (open.filter((one) => !one.run).length >= MAX_SHELLS) throw new Refused("this thread has enough terminals open");
      const shell = `deck-term-${thread.id}-`;
      const n = Math.max(0, ...open.filter((one) => !one.run).map(({ session }) => Number(session.key.paneId.slice(shell.length)))) + 1;
      const [checkout] = await this.checkouts(engine, thread).catch(() => []);
      const made = await engine.ask({ type: "spawn", key: { boardDir: thread.workspaceDir, paneId: `${shell}${n}` }, ...(thread.env ? { commandLine: ANY_HOST_SHELL, hostShell: true } : { commandLine: localShell() }), workingDirectory: checkout?.path ?? thread.workspaceDir, label: `Terminal ${n}`, thread: thread.id, cols: 80, rows: 24 });
      if (made.type !== "spawned") throw new Refused(made.type === "error" && made.message ? made.message : "a terminal could not be opened");
      // No window draws it yet, so the feed answers what its shell asks a terminal.
      this.opened.add(screenKey(thread.env, made.sessionId));
      const session = (await this.terminals(engine, thread)).find((one) => one.session.sessionId === made.sessionId)?.session;
      if (session) await this.screenOf(engine, session, thread.env).catch(() => undefined);
      return { opened: runId(made.sessionId), terms: await this.termsOf(engine, thread) };
    }
    if (act.verb === "termEnd") {
      const found = (await this.terminals(engine, thread)).find(({ session }) => runId(session.sessionId) === act.term);
      if (!found) throw new Refused("no such terminal on that thread");
      const ended = await engine.ask(found.run ? { type: "runStop", sessionId: found.session.sessionId } : { type: "kill", sessionId: found.session.sessionId });
      if (ended.type === "error") throw new Refused(ended.message || "that terminal could not be ended");
      this.screens.delete(screenKey(thread.env, found.session.sessionId));
      this.opened.delete(screenKey(thread.env, found.session.sessionId));
      await new Promise((done) => setTimeout(done, 200));
      return { terms: await this.termsOf(engine, thread) };
    }
    if (act.verb === "term" || act.verb === "termType") {
      const found = (await this.terminals(engine, thread)).find(({ session }) => runId(session.sessionId) === act.term);
      if (!found) throw new Refused("no such terminal on that thread");
      const { session } = found;
      if (act.verb === "termType") {
        if (!engine.input) throw new Refused("this computer's terminals cannot be typed into from a phone");
        if (!session.running) throw new Refused("that terminal has ended");
        engine.input(session.sessionId, (act.text ?? "") + (act.key ? keyBytes(act.key) : ""));
        // What it prints back is read a moment later.
        await new Promise((done) => setTimeout(done, 150));
      }
      return { term: { text: await this.screenOf(engine, session, thread.env), running: session.running } };
    }
    if (act.verb === "checks") {
      const reply = await engine.ask({ type: "threadChecks", workspaceDir: thread.workspaceDir, threadId: thread.id });
      if (reply.type !== "threadChecks") throw new Refused("the pipelines could not be read");
      // Names and states only: no folder, and no link to follow.
      return { checks: reply.repos.slice(0, 40).map((repo) => ({ name: repo.repo.slice(0, 120), branch: repo.branch.slice(0, 200), note: repo.note, ...(repo.state ? { state: repo.state } : {}), checks: repo.checks.slice(0, 200).map((check) => ({ name: check.name.slice(0, 200), state: check.state, ...(check.allowedToFail ? { optional: true as const } : {}) })) })) };
    }
    if (act.verb === "git") return { git: (await this.checkouts(engine, thread)).map((one) => gitForPhone(one.error ? { ...one, error: wordsOf(thread, one.error) } : one)) };
    if (act.verb === "gitDo") return { gitDone: await this.gitDo(engine, act, thread) };
    if (act.verb === "mergeBase") return { gitDone: await this.mergeBase(engine, thread) };
    if (act.verb === "repos") return { repos: (await this.reposOf(engine, thread)).map(({ id, name, on }) => ({ id, name, on })) };
    if (act.verb === "repoSet") return { repos: await this.repoSet(engine, act, thread) };
    if (act.verb === "files" || act.verb === "file" || act.verb === "fileSave") return this.files(engine, act, thread);
    if (act.verb === "shown") {
      const at = this.shownAt.get(`${act.thread}:${act.message}`);
      if (at && at.env === thread.env) {
        const far = thread.env ? await engine.ask({ type: "readShownFile", path: at.path }) : null;
        const shown = far ? (far.type === "shownFileData" ? shownFrom(far.base64, at.path, at.title) : null) : this.workspacesDir ? await readShown(this.workspacesDir, at.path, at.title) : null;
        if (shown) return { shown };
      }
      throw new Refused("that could not be shown");
    }
    const checked = await this.checked(engine, act, thread.workspaceDir);
    const reply = await engine.ask(engineRequest(checked, thread.workspaceDir, this.referred(checked, thread), files));
    if (reply.type === "error") throw new Refused(reply.message || "the computer said no");
    if (reply.type === "tuning") return { tuning: { agent: reply.provider, ...(reply.model ? { model: reply.model } : {}), ...(reply.effort ? { effort: reply.effort } : {}), ...(reply.boost ? { boost: true } : {}) } };
    if (reply.type === "threadWork") {
      if (reply.result.ok !== true) throw new Refused("that could not be read");
      return checked.verb === "changes" ? { turns: turnsForPhone(reply.result) } : { files: filesForPhone(reply.result), cut: reply.result.truncated === true };
    }
    const computer = this.computerOf(thread);
    if (computer) this.settleComputer(computer);
    else this.settle(thread.workspaceDir);
    if (reply.type !== "threadChat") return {};
    this.note(reply, thread.env);
    return { page: chatForPhone(reply) };
  }

  /** [pick] held against what [agent] lists among [agents], this computer's unless said: a model or level it does not name is refused. */
  private offered(agent: string, pick: { model?: string; effort?: string; boost?: boolean }, agents: PhoneAgent[] = this.installed): void {
    const listed = agents.find((one) => one.id === agent);
    if (!listed) throw new Refused("no such agent");
    if (pick.model !== undefined && !listed.models.some((one) => one.id === pick.model)) throw new Refused("that agent has no such model");
    if (pick.effort !== undefined && !listed.efforts.includes(pick.effort)) throw new Refused("that agent has no such level");
    if (pick.boost && !listed.boost) throw new Refused("that agent has no such extra");
  }

  /** Sets what a thread runs on: its model or level, or another installed agent; what it runs on after. */
  private async tune(engine: FeedEngine, agents: PhoneAgent[], act: Extract<PhoneAct, { verb: "tune" }>, workspaceDir: string): Promise<PhoneTuning> {
    const now = await engine.ask({ type: "threadTuning", workspaceDir, threadId: act.thread });
    if (now.type !== "tuning") throw new Refused("what it runs on could not be read");
    // To another agent only when it is one installed there; the thread's chat with each agent is kept.
    const provider = act.agent ?? now.provider;
    this.offered(provider, act, agents);
    if (provider !== now.provider) {
      const moved = await engine.ask({ type: "setThreadProvider", workspaceDir, threadId: act.thread, provider });
      if (moved.type === "error") throw new Refused(moved.message || "the thread could not be moved to that agent");
    }
    const only = act.model === undefined && act.effort === undefined && act.boost === undefined;
    const set = await engine.ask(only ? { type: "threadTuning", workspaceDir, threadId: act.thread } : tuneRequest(act, workspaceDir, act.thread, provider));
    if (set.type !== "tuning") throw new Refused(set.type === "error" && set.message ? set.message : "that could not be set");
    return { agent: set.provider, ...(set.model ? { model: set.model } : {}), ...(set.effort ? { effort: set.effort } : {}), ...(set.boost ? { boost: true } : {}) };
  }

  /** The project a start names, one this feed lists, and the repos of it, each found by the id the list gave it. */
  private async placeOf(act: Extract<PhoneAct, { verb: "start" }>): Promise<{ space: Workspace; folders: string[] }> {
    const named = () => [...this.known.values()].find((space) => projectId(space.workspaceDir) === act.project);
    if (!named()) await this.readAll();
    const space = named();
    if (!space) throw new Refused("no such project");
    const folders = (act.repos ?? []).map((repo) => {
      const found = space.folders.find((folder) => repoId(folder) === repo && !space.missing?.includes(folder));
      if (!found) throw new Refused("no such repo in that project");
      return found;
    });
    return { space, folders };
  }

  /**
   * Makes a thread on the paired computer [act] names, as the window does it:
   * the project sent there as it is now, every repo cloned and every picture
   * copied there or nothing made, then the thread, its agent and its first
   * message.
   */
  private async startOn(local: FeedEngine, act: Extract<PhoneAct, { verb: "start" }>, files: string[]): Promise<string> {
    const computer = this.named(act.environment!);
    computer.check();
    if (files.length > 0) takesPhotos(computer);
    const { space, folders } = await this.placeOf(act);
    if (!shareable(space)) throw new Refused(`${space.threadsHome ? "a thread with no project" : space.label} runs on this computer alone`);
    if (act.agent !== undefined) this.offered(act.agent, act, computer.agents);
    const { workspaceDir, paths } = await foldersOn(local, computer, space, this.homes[space.workspaceDir] === computer.env, folders);
    const photos = await sendPhotos(computer, workspaceDir, files);
    const whole = act.local === true || paths.length === 0 || computer.capabilities.includes("tsetup1");
    const made = await computer.ask(createRequest(act, workspaceDir, whole ? paths : []));
    if (made.type !== "thread") throw new Refused("the thread could not be started");
    const at = { workspaceDir, threadId: made.thread.id };
    const sent = (async () => {
      if (made.setupRefused) throw new Refused(pathless(made.setupRefused));
      if (!whole) for (const folder of paths) await computer.ask({ type: "addRepoToThread", ...at, folder });
      if (act.agent !== undefined && (act.model !== undefined || act.effort !== undefined || act.boost)) await computer.ask(tuneRequest(act, workspaceDir, at.threadId, act.agent));
    })();
    // One that could not be set up, or whose message was turned down, is put away: nothing half made is left in the list.
    const putAway = async (error: unknown): Promise<never> => {
      await computer.ask({ type: "archiveThread", ...at, archived: true }).catch(() => undefined);
      this.settleComputer(computer);
      throw error;
    };
    await sent.catch(putAway);
    computer.spaces.set(space.workspaceDir, workspaceDir);
    computer.threads.set(space.workspaceDir, [...(computer.threads.get(space.workspaceDir) ?? []).filter((one) => one.id !== at.threadId), this.far(computer, space, workspaceDir, made.thread, undefined)]);
    this.announce();
    const turn = computer.ask(firstTurn(act, workspaceDir, at.threadId, photos)).then(
      () => null,
      (error: unknown) => error,
    );
    void turn.then(() => this.settleComputer(computer));
    // A slow first turn goes on behind the answer; only that computer's own no, soon enough to be told, takes the thread back.
    const failed = await Promise.race([turn, new Promise<null>((done) => setTimeout(() => done(null), FIRST_TURN_MS).unref())]);
    if (failed instanceof Refused && failed.said) {
      computer.threads.set(space.workspaceDir, (computer.threads.get(space.workspaceDir) ?? []).filter((one) => one.id !== at.threadId));
      this.announce();
      return putAway(failed);
    }
    return at.threadId;
  }

  /** [thread] of [space], on [computer] in its folder [workspaceDir], as this feed lists it. */
  private far(computer: Computer, space: Workspace, workspaceDir: string, thread: ThreadRecord, row: ThreadListRow | undefined): Listed {
    // Its teammate is that computer's own, which no phone is listed.
    const { mate: _mate, ...one } = listed({ ...space, workspaceDir }, thread, row, this.groups.get(space.workspaceDir)?.get(thread.id));
    return { ...one, env: computer.env, home: space.workspaceDir };
  }

  /** Makes a thread in the project [act] names, one this feed lists, and sends its first message; the thread's id. */
  /** Makes a project: from a link, which goes on by itself, or from words, with the thread that sets it up. */
  private async projectNew(engine: FeedEngine, act: Extract<PhoneAct, { verb: "projectNew" }>): Promise<PhoneDone> {
    const makes = this.makes;
    if (!makes) throw new Refused("projects cannot be made here");
    const computer = act.environment === undefined ? undefined : this.named(act.environment);
    if ("clone" in act) return { making: await makes.clone(act.name, act.clone, computer?.env) };
    // Its agent would make the repos over there, on no git remote, and the project here would never hold them.
    if (computer) throw new Refused(`a project started from words begins on this computer, as its repos are made here: start it here, or clone a repo to work on ${computer.name}`);
    if (act.agent !== undefined) {
      if (!this.wasRead) await this.readAll();
      this.offered(act.agent, act);
    }
    const { name: _, verb: __, environment: ___, ...how } = act;
    const { project, begun } = await makes.fresh(act.name, (space) => this.start(engine, { verb: "start", project: projectId(space.workspaceDir), ...how }, [], makes));
    return { project, thread: begun };
  }

  /** Lists [space], just saved here, and has its threads start on the paired computer [env]. */
  private async saved(space: Workspace, env?: string): Promise<string> {
    if (env !== undefined) this.setHome?.(space.workspaceDir, env);
    this.known.set(space.workspaceDir, space);
    if (!this.spaces.has(space.workspaceDir)) this.spaces.set(space.workspaceDir, []);
    this.announce();
    this.settle("");
    return projectId(space.workspaceDir);
  }

  /** The repos the installed plugins pick for a thread that names none, as the window's `reposFromPlugins`; with none its agent adds what it needs. */
  private async reposFromPlugins(engine: FeedEngine, act: Extract<PhoneAct, { verb: "start" }>, space: Workspace): Promise<string[]> {
    const here = space.folders.filter((folder) => !space.missing?.includes(folder));
    if (here.length === 0 || !engine.capabilities?.includes("hook1")) return [];
    const payload = { title: act.text.split("\n", 1)[0]!.trim(), brief: act.text, provider: act.agent ?? null };
    const reply = await engine.ask({ type: "askHook", workspaceDir: space.workspaceDir, hook: "thread.creating", payload }).catch(() => null);
    if (reply?.type !== "hookAnswers") return [];
    for (const { answer } of reply.answers) {
      const picked = Array.isArray(answer.repos) ? here.filter((folder) => (answer.repos as unknown[]).includes(folder)) : [];
      if (picked.length > 0) return picked;
    }
    return [];
  }

  /** [setsUp]: it is the first thread of a project just made, which makes its repos itself. */
  private async start(engine: FeedEngine, act: Extract<PhoneAct, { verb: "start" }>, files: string[], setsUp?: PhoneProjects): Promise<string> {
    const { space, folders: named } = await this.placeOf(act);
    if (act.agent !== undefined) this.offered(act.agent, act);
    const folders = named.length > 0 || setsUp || space.threadsHome ? named : await this.reposFromPlugins(engine, act, space);
    const made = await engine.ask(createRequest(act, space.workspaceDir, folders, setsUp !== undefined));
    if (made.type !== "thread") throw new Refused(made.type === "error" && made.message ? made.message : "the thread could not be started");
    if (act.agent !== undefined && (act.model !== undefined || act.effort !== undefined || act.boost)) {
      const tuned = engine.ask(tuneRequest(act, space.workspaceDir, made.thread.id, act.agent));
      // Asked for again, the project would have two threads setting it up.
      await (setsUp ? tuned.catch(async (error: unknown) => (await engine.ask({ type: "archiveThread", workspaceDir: space.workspaceDir, threadId: made.thread.id, archived: true }).catch(() => undefined), Promise.reject(error as Error))) : tuned);
    }
    // Listed from the engine's own answer and told at once: the phone opens the
    // chat now, and the agent's launch and the first message go on behind it.
    this.spaces.set(space.workspaceDir, [...(this.spaces.get(space.workspaceDir) ?? []).filter((one) => one.id !== made.thread.id), listed(space, made.thread, undefined)]);
    this.announce();
    void Promise.resolve()
      .then((): Promise<unknown> => {
        const turn = firstTurn(act, space.workspaceDir, made.thread.id, files);
        return setsUp ? setsUp.begin(space, made.thread.id, turn) : engine.ask(turn);
      })
      .catch(() => undefined)
      .then(() => this.readSpace(engine, space))
      .then(() => this.announce())
      .catch(() => undefined);
    return made.thread.id;
  }

  /** Every project a phone may start a thread in, as the app lists them. */
  projects(): PhoneProject[] {
    return [...this.known.values()].map((space) => ({
      id: projectId(space.workspaceDir),
      name: space.threadsHome ? "" : space.label,
      ...(pictureOf(space.icon) ? { icon: space.icon } : {}),
      hue: hueOf(space.name),
      repos: space.folders.filter((folder) => !space.missing?.includes(folder)).map((folder) => ({ id: repoId(folder), name: basename(folder.replace(/\\/g, "/")) })),
      ...this.homeOf(space),
    }));
  }

  private homeOf(space: Workspace): { environment?: string } {
    const home = shareable(space) ? this.computers.get(this.homes[space.workspaceDir] ?? "") : undefined;
    return home ? { environment: home.id } : {};
  }

  /** The computers a thread can run on, this one first. */
  environments(): PhoneEnvironment[] {
    return [{ id: PHONE_LOCAL, name: hostname().slice(0, 120) || l10n.environments.thisComputer, ready: this.engine !== null, photos: true }, ...[...this.computers.values()].map((computer) => computer.view())];
  }

  /** The threads [act] refers to, each one this feed lists in [thread]'s own space, under the title the computer has for it. */
  private referred(act: OnThread, thread: Listed): { threadId: string; title: string }[] {
    if (act.verb !== "reply" || !act.refs) return [];
    return act.refs.map((ref) => {
      const found = this.find(ref);
      if (!found || found.env !== thread.env || found.workspaceDir !== thread.workspaceDir || found.id === thread.id) throw new Refused("no such thread to refer to");
      return { threadId: found.id, title: found.title };
    });
  }

  /**
   * [thread]'s own open terminals, as the engine lists them now: the deck
   * shells opened for it (`deck-term-<thread>-<n>`) and its runs. No other
   * session of this computer is ever one of them.
   */
  private async terminals(engine: FeedEngine, thread: Listed): Promise<{ session: SessionInfo; run: boolean; title: string }[]> {
    const [list, runs] = await Promise.all([engine.ask({ type: "list" }), engine.ask({ type: "runList", workspaceDir: thread.workspaceDir })]);
    if (list.type !== "sessions") throw new Refused("the terminals could not be read");
    const mine = new Map((runs.type === "runList" ? runs.groups : []).filter((group) => group.threadId === thread.id).flatMap((group) => group.sessions).filter((row) => row.threadId === thread.id).map((row) => [row.sessionId, row.title]));
    const shell = `deck-term-${thread.id}-`;
    return list.sessions
      .filter((session) => session.kind === "pty")
      .flatMap((session): { session: SessionInfo; run: boolean; title: string }[] => {
        const run = mine.get(session.sessionId);
        if (run !== undefined) return [{ session, run: true, title: run }];
        const n = session.key.paneId.startsWith(shell) ? session.key.paneId.slice(shell.length) : "";
        return /^\d+$/.test(n) ? [{ session, run: false, title: session.label || "Terminal" }] : [];
      });
  }

  /** What the spaces a phone sees have spent, summed: in all, by model, by day and by thread. */
  private async insights(engine: FeedEngine): Promise<PhoneInsights> {
    if (this.known.size === 0) await this.readAll();
    const none = (): PhoneSpend => ({ turns: 0, tokens: 0, cost: null });
    const add = (to: PhoneSpend, u: { turns: number; inputTokens: number; outputTokens: number; costUsd: number | null }) => {
      to.turns += u.turns;
      to.tokens += u.inputTokens + u.outputTokens;
      if (u.costUsd !== null) to.cost = (to.cost ?? 0) + u.costUsd;
    };
    const total = none();
    const models = new Map<string, PhoneSpend>();
    const days = new Map<string, PhoneSpend>();
    const threads: (PhoneSpend & { title: string; space: string })[] = [];
    for (const space of this.known.values()) {
      const reply = await engine.ask({ type: "insights", workspaceDir: space.workspaceDir }).catch(() => null);
      if (reply?.type !== "insights") continue;
      for (const thread of reply.threads) {
        if (thread.environmentId && thread.environmentId !== "local") continue;
        add(total, thread);
        const one = { ...none(), title: thread.title.slice(0, 200), space: space.threadsHome ? "" : space.label };
        add(one, thread);
        threads.push(one);
        for (const u of thread.models) if (u.model) add(models.get(u.model) ?? models.set(u.model, none()).get(u.model)!, u);
        for (const u of thread.days) if (u.day) add(days.get(u.day) ?? days.set(u.day, none()).get(u.day)!, u);
      }
    }
    const most = (a: PhoneSpend, b: PhoneSpend) => (b.cost ?? 0) - (a.cost ?? 0) || b.tokens - a.tokens;
    return {
      total,
      models: [...models].map(([model, spend]) => ({ model: model.slice(0, 80), ...spend })).sort(most).slice(0, 8),
      days: [...days].map(([day, spend]) => ({ day, ...spend })).sort((a, b) => a.day.localeCompare(b.day)).slice(-14),
      threads: threads.sort(most).slice(0, 15),
    };
  }

  /** The teammates of the spaces a phone sees, each named by a digest that is kept for its chat. */
  private async team(engine: FeedEngine): Promise<PhoneMate[]> {
    if (this.known.size === 0) await this.readAll();
    const found: PhoneMate[] = [];
    this.mates.clear();
    for (const space of this.known.values()) {
      const reply = await engine.ask({ type: "listTeam", workspaceDir: space.workspaceDir }).catch(() => null);
      if (reply?.type !== "team") continue;
      for (const mate of reply.teammates.slice(0, 40)) {
        const id = createHash("sha256").update(`mate:${space.workspaceDir}:${mate.id}`).digest("hex").slice(0, 32);
        this.mates.set(id, { workspaceDir: space.workspaceDir, id: mate.id });
        found.push({ id, project: projectId(space.workspaceDir), name: mate.name.slice(0, 80), ...(mate.role ? { role: mate.role.slice(0, 80) } : {}), hue: mate.hue, face: faceOf(mate.face), ...(mate.activity ? { activity: mate.activity } : {}), ...(mate.model ? { model: mate.model.slice(0, 80) } : {}), ...(mate.homeWaiting ? { waiting: mate.homeWaiting } : {}), ...(mate.effort ? { effort: mate.effort.slice(0, 40) } : {}), agent: mate.provider, space: space.threadsHome ? "" : space.label, state: mate.state, ...(mate.caption ? { caption: mate.caption.slice(0, 200) } : {}) });
      }
    }
    return found;
  }

  /** The archived threads of the spaces a phone sees, newest first; their spaces are kept for a restore. */
  private async archivedThreads(engine: FeedEngine): Promise<PhoneArchived[]> {
    if (this.known.size === 0) await this.readAll();
    const found: (PhoneArchived & { workspaceDir: string; env?: string })[] = [];
    const add = (records: Reply | null, space: Workspace, workspaceDir: string, computer?: Computer) => {
      if (records?.type !== "threads") return;
      // A sub-thread comes back with the thread it was archived with; one that moved is archived where it left.
      for (const t of records.threads)
        if (t.archivedAt && !t.parentId && !t.movedTo && (!t.environmentId || t.environmentId === "local"))
          found.push({ id: t.id, title: (t.title ?? "").slice(0, 200), space: space.threadsHome ? "" : space.label, at: t.archivedAt, workspaceDir, ...(computer ? { env: computer.env, computer: computer.name.slice(0, 120) } : {}) });
    };
    const far = [...this.computers.values()].filter((computer) => computer.ready).flatMap((computer) =>
      [...computer.spaces].flatMap(([home, workspaceDir]) => {
        const space = this.known.get(home);
        return space ? [inTime(computer.ask({ type: "threads", workspaceDir })).then((records) => add(records, space, workspaceDir, computer))] : [];
      }),
    );
    for (const space of this.known.values()) add(await engine.ask({ type: "threads", workspaceDir: space.workspaceDir }).catch(() => null), space, space.workspaceDir);
    await Promise.all(far);
    found.sort((a, b) => b.at.localeCompare(a.at));
    this.shelved.clear();
    for (const { id, workspaceDir, env } of found) this.shelved.set(id, { workspaceDir, ...(env === undefined ? {} : { env }) });
    return found.slice(0, 200).map(({ workspaceDir: _dir, env: _env, ...rest }) => rest);
  }

  /**
   * The settings a phone may change (`PHONE_PREFS`), set and read back. The
   * app's are the thread list's look; a space's are named by a thread in it.
   */
  private async prefs(engine: FeedEngine, act: Extract<PhoneAct, { verb: "prefs" | "prefSet" }>): Promise<{ space?: PhoneSpacePrefs }> {
    if (act.thread && !this.find(act.thread)) await this.readAll();
    const thread = act.thread ? this.find(act.thread) : undefined;
    if (act.thread && !thread) throw new Refused("no such thread");
    // The space's settings are kept here, for its threads on another computer too.
    const spaceDir = thread?.home ?? thread?.workspaceDir;
    if (act.verb === "prefSet") {
      const refuse = (reply: Reply) => {
        if (reply.type === "error") throw new Refused(reply.message || "that setting could not be changed");
      };
      if (act.pref === "rowFill") refuse(await engine.ask({ type: "setSettings", values: { threadRowFill: act.value } }));
      else if (act.pref === "rowDensity") {
        // The row's own lines are the window's to lay out: only how close they sit is changed.
        const now = await engine.ask({ type: "settings" });
        const rows = now.type === "settings" && now.values.threadRows && typeof now.values.threadRows === "object" ? (now.values.threadRows as Record<string, unknown>) : {};
        refuse(await engine.ask({ type: "setSettings", values: { threadRows: { ...rows, density: act.value } } }));
      } else {
        if (!spaceDir) throw new Refused("that setting belongs to a space");
        if (act.pref === "agent" && act.value !== null && !this.installed.some((agent) => agent.id === act.value)) throw new Refused("no such agent on this computer");
        const values =
          act.pref === "access" ? { director_approval_mode: act.value === null ? null : act.value === "ask" ? "prompt" : "auto" }
          : act.pref === "away" ? { unattended_tool_policy: act.value === null ? null : act.value === "allow" ? "allow" : "pause" }
          : act.pref === "questions" ? { allow_operator_questions: act.value }
          : act.pref === "diffBase" ? { diff_base: act.value }
          : { default_agent: act.value, default_model: null, default_effort: null };
        refuse(await engine.ask({ type: "setWorkspaceSettings", workspaceDir: spaceDir, values }));
        // Each paired computer that has the space takes the same choice now; one that cannot is told again, and checked, before a thread starts there.
        if (act.pref === "access")
          for (const computer of this.computers.values()) {
            const there = computer.spaces.get(spaceDir);
            // Its own project is never loosened from here.
            if (computer.ready && there && (act.value === "ask" || !computer.own.has(there))) void carryAccess(computer, there, act.value === "ask").catch(() => undefined);
          }
      }
      if (PHONE_PREFS[act.pref].of === "app") await this.readRows(engine);
    }
    if (!spaceDir) return {};
    const read = await engine.ask({ type: "workspaceSettings", workspaceDir: spaceDir });
    if (read.type !== "workspaceSettings") throw new Refused("the space's settings could not be read");
    const v = read.values as Record<string, unknown>;
    return { space: { access: v.director_approval_mode === "prompt" ? "ask" : "full", away: v.unattended_tool_policy === "allow" ? "allow" : "wait", questions: v.allow_operator_questions !== false, diffBase: v.diff_base === "local" ? "local" : "remote", agent: typeof v.default_agent === "string" && this.installed.some((agent) => agent.id === v.default_agent) ? v.default_agent : null } };
  }

  /** How the thread list is drawn, read again and told when it changed. */
  private async readRows(engine: FeedEngine): Promise<void> {
    // An engine that cannot say reads as no change: rows keep the layout they had.
    const settings = await Promise.resolve()
      .then(() => engine.ask({ type: "settings" }))
      .catch(() => null);
    if (settings?.type !== "settings" || !settings.values || typeof settings.values !== "object") return;
    const rows = rowsForPhone(settings.values);
    if (JSON.stringify(rows) === JSON.stringify(this.rows)) return;
    this.rows = rows;
    this.tell({ event: "rows", data: rows });
  }

  private async termsOf(engine: FeedEngine, thread: Listed): Promise<PhoneTerm[]> {
    return (await this.terminals(engine, thread)).filter(({ session, run }) => session.running || run).map(({ session, run, title }) => ({ id: runId(session.sessionId), title: title.slice(0, 120), running: session.running, run }));
  }

  /** What [session] shows, attaching to it the first time it is read; a terminal nobody read for a while is let go. */
  private async screenOf(engine: FeedEngine, session: SessionInfo, env?: string): Promise<string> {
    const now = Date.now();
    const mine = screenKey(env, session.sessionId);
    for (const [key, kept] of this.screens) {
      if (key === mine || now - kept.readAt < SCREEN_KEPT_MS) continue;
      this.screens.delete(key);
      void kept.engine.ask({ type: "detach", sessionId: kept.sessionId }).catch(() => undefined);
    }
    let kept = this.screens.get(mine);
    if (!kept) {
      kept = { screen: new Screen(), readAt: now, engine, sessionId: session.sessionId };
      this.screens.set(mine, kept);
      const attached = await engine.ask({ type: "attach", key: session.key, sessionId: session.sessionId, background: true });
      if (attached.type !== "attached") {
        this.screens.delete(mine);
        throw new Refused("that terminal could not be read");
      }
      // Its earlier output follows the answer.
      await new Promise((done) => setTimeout(done, 250));
    }
    kept.readAt = now;
    return kept.screen.text();
  }

  /** A terminal's output from this computer's engine, or from the paired one [env]'s; kept only for one a phone is reading. */
  output(sessionId: string, bytes: Buffer, env?: string): void {
    const key = screenKey(env, sessionId);
    this.screens.get(key)?.screen.write(bytes);
    const engine = env === undefined ? this.engine : this.computers.get(env);
    if (this.opened.has(key) && bytes.includes(CURSOR_ASK)) engine?.input?.(sessionId, CURSOR_ANSWER);
  }

  /** Where [thread]'s agent works in each of its repos, as the engine reads it now. */
  private async checkouts(engine: FeedEngine, thread: Listed): Promise<Checkout[]> {
    const reply = await engine.ask({ type: "threadGit", workspaceDir: thread.workspaceDir, threadId: thread.id });
    if (reply.type !== "threadGit") throw new Refused("its repos could not be read");
    return reply.checkouts;
  }

  /**
   * One git step in the checkout a phone named, found among [thread]'s own as
   * the engine lists them now. A commit takes everything changed; the engine
   * forces nothing and skips no hook.
   */
  private async gitDo(engine: FeedEngine, act: Extract<PhoneAct, { verb: "gitDo" }>, thread: Listed): Promise<{ ok: boolean; message: string }> {
    const checkout = (await this.checkouts(engine, thread)).find((one) => repoId(one.folder) === act.repo);
    if (!checkout || checkout.error) throw new Refused("no such repo on that thread");
    const write = async (op: string, message?: string) => {
      const reply = await engine.ask({ type: "gitWrite", dir: checkout.path, op, ...(message ? { message } : {}) });
      if (reply.type === "gitWritten") return { ok: reply.ok, message: wordsOf(thread, reply.message).slice(0, 2000) };
      return { ok: false, message: reply.type === "error" && reply.message ? reply.message.slice(0, 2000) : "git said no" };
    };
    if (act.op !== "commit") return write(act.op);
    const staged = await write("stageAll");
    return staged.ok ? write("commit", act.message) : staged;
  }

  /** Each repo's base merged into [thread]'s branch by the engine, which refuses while its agent is on a turn, and what came of it in the app's own words. */
  private async mergeBase(engine: FeedEngine, thread: Listed): Promise<{ ok: boolean; message: string }> {
    const merge = await engine.ask({ type: "mergeIntoThread", workspaceDir: thread.workspaceDir, threadId: thread.id });
    if (merge.type !== "threadMerge") throw new Refused(merge.type === "error" && merge.message ? wordsOf(thread, merge.message) : "the merge could not be run");
    if (merge.busy) return { ok: false, message: l10n.threadMergeBusy };
    const lines = merge.results.map((r) => {
      if (r.outcome === "done") return (r.fastForward ? l10n.threadMergeFastForwarded : l10n.threadMergeDone)(r.commitCount, r.base, r.branch, r.repo);
      if (r.outcome === "upToDate") return l10n.threadMergeNothing(r.branch, r.base);
      if (r.outcome === "conflicted" && merge.handedOff) return l10n.threadMergeHandedOff(r.conflictFiles.length, r.base, r.branch, r.repo);
      if (r.outcome === "conflicted") return l10n.phoneMergeConflict(r.base, r.branch, r.repo, r.conflictFiles.join(", "));
      return l10n.threadMergeSkipped(r.base, r.branch, r.repo, wordsOf(thread, r.message));
    });
    return { ok: merge.results.every((r) => r.outcome === "done" || r.outcome === "upToDate"), message: lines.join("\n").slice(0, 2000) };
  }

  /**
   * The repos of [thread]'s project and which it works in, then any it has from
   * outside the project, which can only come off. The engine may spell a
   * thread's folder in another case than the project does.
   */
  private async reposOf(engine: FeedEngine, thread: Listed): Promise<(PhoneThreadRepo & { folder: string })[]> {
    // Its folders are its host's, which this computer knows only by the clones it sent there.
    if (thread.env) throw new Refused("its repos can only be changed on the computer");
    const space = this.known.get(thread.workspaceDir);
    const checkouts = await this.checkouts(engine, thread);
    const has = new Set(checkouts.map((one) => one.folder.toLowerCase()));
    const listed = (space?.folders ?? []).filter((folder) => !space?.missing?.includes(folder));
    const named = new Set(listed.map((folder) => folder.toLowerCase()));
    return [
      ...listed.map((folder) => ({ folder, id: repoId(folder), name: basename(folder.replace(/\\/g, "/")), on: has.has(folder.toLowerCase()) })),
      ...checkouts.filter((one) => !named.has(one.folder.toLowerCase())).map((one) => ({ folder: one.folder, id: repoId(one.folder), name: (one.name || basename(one.folder.replace(/\\/g, "/"))).slice(0, 120), on: true })),
    ];
  }

  /** One of those put on [thread] or taken off, its worktree then left on disk, as the desktop's thread folders dialog does. */
  private async repoSet(engine: FeedEngine, act: Extract<PhoneAct, { verb: "repoSet" }>, thread: Listed): Promise<PhoneThreadRepo[]> {
    const repos = await this.reposOf(engine, thread);
    const repo = repos.find((one) => one.id === act.repo);
    if (!repo) throw new Refused("no such repo in that project");
    if (repo.on !== act.on) {
      const reply = await engine.ask({ type: act.on ? "addRepoToThread" : "removeRepoFromThread", workspaceDir: thread.workspaceDir, threadId: thread.id, folder: repo.folder });
      if (reply.type !== "repoAdded" && reply.type !== "repoRemoved") throw new Refused(reply.type === "error" && reply.message ? reply.message : "that repo could not be changed");
      this.settle(thread.workspaceDir);
    }
    return repos.map(({ id, name, on }) => ({ id, name, on: id === act.repo ? act.on : on }));
  }

  /**
   * A folder's names, a text file, or a save, in the checkout a phone named,
   * found among [thread]'s own as the engine lists them now. The engine lists
   * a folder and refuses a path that leaves the checkout; a file is opened by
   * `checkoutText`, which holds the path to the checkout after links resolve
   * and saves only over the version that was read. A phone makes no new file.
   * On a paired computer its engine reads and writes the file, by the same rules.
   */
  private async files(engine: FeedEngine, act: Extract<PhoneAct, { verb: "files" | "file" | "fileSave" }>, thread: Listed): Promise<PhoneDone> {
    const checkout = (await this.checkouts(engine, thread)).find((one) => repoId(one.folder) === act.repo);
    if (!checkout || checkout.error) throw new Refused("no such repo on that thread");
    if (act.verb === "files") {
      const reply = await engine.ask({ type: "threadWork", workspaceDir: thread.workspaceDir, threadId: thread.id, read: "files", repo: basename(checkout.folder.replace(/\\/g, "/")), path: act.path ?? "" });
      if (reply.type !== "threadWork" || reply.result.ok !== true) throw new Refused("that folder could not be read");
      const entries = Array.isArray(reply.result.entries) ? (reply.result.entries as { name?: unknown; dir?: unknown; size?: unknown }[]) : [];
      return {
        folder: {
          entries: entries.filter((one) => typeof one.name === "string").slice(0, 2000).map((one) => ({ name: (one.name as string).slice(0, 255), dir: one.dir === true, ...(typeof one.size === "number" ? { size: one.size } : {}) })),
          cut: reply.result.truncated === true || entries.length > 2000,
        },
      };
    }
    const computer = this.computerOf(thread);
    const there = { workspaceDir: thread.workspaceDir, threadId: thread.id, repo: basename(checkout.folder.replace(/\\/g, "/")), path: act.path };
    if (act.verb === "file") {
      if (computer && !computer.takesFiles) throw new Refused(`${computer.name} runs a CommandSlate too old for this: update it first`);
      const read = computer ? await readHostText(computer.asHost, computer.env, there) : await readText(checkout.path, act.path);
      if (read.kind === "text") return { file: read.text.length > MAX_FILE_TEXT ? { kind: "refused", why: "tooLarge" } : { kind: "text", text: read.text, version: read.version } };
      return { file: { kind: "refused", why: read.kind === "refused" ? read.why : "failed" } };
    }
    // The format is the file's own: it is only asked for when a file is made again, which a phone never does.
    const format = { encoding: "utf8", bom: false, eol: "\n" } as const;
    // An engine without the check would write over a file that changed since.
    if (computer && !computer.capabilities.includes("fedit1")) throw new Refused(`${computer.name} runs a CommandSlate too old to save a file safely: update it first`);
    const saved = computer ? await saveHostText(computer.asHost, computer.env, there, act.text, act.version, format) : await saveText(checkout.path, act.path, act.text, act.version, format);
    return { saved: saved.ok ? { ok: true, version: saved.version } : { ok: false, why: saved.why } };
  }

  /** [thread]'s own runs that are up and printed an address on this computer. */
  private async served(engine: FeedEngine, thread: Listed): Promise<{ row: RunRow; target: { port: number; path: string } }[]> {
    const reply = await engine.ask({ type: "runList", workspaceDir: thread.workspaceDir });
    if (reply.type !== "runList") throw new Refused("the runs could not be read");
    return reply.groups
      .filter((group) => group.threadId === thread.id)
      .flatMap((group) => group.sessions)
      .filter((row) => row.running && row.threadId === thread.id && row.url)
      .flatMap((row) => {
        const target = localTarget(row.url!);
        return target ? [{ row, target }] : [];
      });
  }

  /** Where on this computer the run a phone named is served, through a tunnel for one on a paired computer; checked against its engine now, and throws when it is not one of the thread's. */
  async runTarget(threadId: string, run: string): Promise<{ port: number; path: string }> {
    const engine = this.ready();
    const thread = await this.found(threadId);
    const computer = this.computerOf(thread);
    const found = (await this.served(computer ?? engine, thread)).find(({ row }) => runId(row.sessionId) === run);
    if (!found) throw new Refused("that is not running");
    if (!computer) return found.target;
    if (!this.forward || !computer.capabilities.includes("tun1")) throw new Refused(`a web app on ${computer.name} cannot be opened from here`);
    const here = await this.forward(computer.env, found.target.port);
    if (!here.ok) throw new Refused(`the web app on ${computer.name} could not be reached`);
    return { port: here.port, path: found.target.path };
  }

  /** [act] held against what its thread waits on now: the very approval shown, an answer its question offers, and a command its chat offers. */
  private async checked(engine: FeedEngine, act: OnThread, workspaceDir: string): Promise<OnThread> {
    const command = act.verb === "reply" ? slashOf(act.text) : null;
    if (act.verb !== "approve" && act.verb !== "answer" && command === null) return act;
    const now = await engine.ask({ type: "readThreadChat", workspaceDir, threadId: act.thread, turns: 1 });
    if (now.type !== "threadChat") throw new Refused("the chat could not be read");
    if (act.verb === "reply") {
      if (!now.slashCommands?.some((name) => name.toLowerCase() === command)) throw new Refused("this chat does not offer that command");
      return act;
    }
    if (act.verb !== "approve" && act.verb !== "answer") return act;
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
    return [...[...this.spaces.values()].flat(), ...this.farThreads()]
      .sort((a, b) => rank(a) - rank(b) || Date.parse(b.at || "0") - Date.parse(a.at || "0"))
      .map((one) => {
        const { workspaceDir: _kept, env: _env, home: _home, mark: _mark, ...thread } = one;
        const moving = this.movingOf(one);
        return { ...thread, ...(moving ? { moving } : {}) };
      });
  }

  /** The threads on paired computers, in the spaces a phone sees. Of one that is away, as it was last read, with nothing under way. */
  private farThreads(): Listed[] {
    const mine = new Set([...this.spaces.values()].flat().map((t) => t.id));
    return [...this.computers.values()].flatMap((computer) =>
      [...computer.threads]
        .filter(([home]) => this.known.has(home))
        .flatMap(([, threads]) => threads)
        .filter((t) => !mine.has(t.id))
        .map((t) => {
          const { waiting, note, watching, ...still } = t;
          return { ...still, ...(computer.ready ? { ...(waiting ? { waiting } : {}), ...(note ? { note } : {}), ...(watching ? { watching } : {}) } : { working: false }), computer: computer.name.slice(0, 120) };
        }),
    );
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
    return this.farThreads().find((t) => t.id === id);
  }

  private watched(): string[] {
    return [...new Set([...this.listeners].flatMap((l) => l.thread ?? []))];
  }

  private tell(news: PhoneNews): void {
    for (const listener of this.listeners) listener.tell(news);
  }

  /** Watches [id]'s chat afresh, so its whole newest page is sent, to a phone that joined late too. */
  private async watch(id: string): Promise<void> {
    const gone = () => {
      const now = this.movedIds.get(id);
      if (now) return this.tell({ event: "moved", data: { from: id, to: now } });
      for (const l of this.listeners) if (l.thread === id) l.tell({ event: "gone", data: { thread: id } });
    };
    if (!this.engine) return;
    const thread = this.find(id);
    if (!thread) {
      if (![...this.computers.values()].some((computer) => !computer.read)) return gone();
      // It may be on a computer whose threads are not read yet.
      if (!this.unread.has(id))
        this.unread.set(
          id,
          setTimeout(() => {
            this.unread.delete(id);
            if (!this.find(id)) gone();
          }, UNREAD_MS),
        );
      return;
    }
    clearTimeout(this.unread.get(id));
    this.unread.delete(id);
    const computer = this.computerOf(thread);
    // One that is away is watched when it is back.
    if (computer && !computer.ready) return;
    const engine = computer?.engine ?? this.engine;
    this.watching.set(id, engine);
    try {
      await engine.ask({ type: "unwatchThread", threadId: id }).catch(() => undefined);
      await engine.ask({ type: "watchThread", workspaceDir: thread.workspaceDir, threadId: id, since: Number.MAX_SAFE_INTEGER, chat: true, turns: PAGE_TURNS });
    } catch {
      if (this.watching.get(id) !== engine) return;
      this.watching.delete(id);
      // A paired computer that dropped meanwhile is asked again when it is back.
      if (computer ? computer.engine === engine : this.engine === engine) gone();
    }
  }

  /** Rereads [computer]'s threads once its news settles, on its own time: this computer's list never waits on it. */
  private settleComputer(computer: Computer): void {
    if (this.listeners.size === 0) return;
    clearTimeout(computer.settling);
    computer.settling = setTimeout(() => void (computer.reading ?? Promise.resolve()).then(() => this.readComputer(computer)), SETTLE_MS);
  }

  /** Reads [computer]'s agents and threads, one read at a time; a read that fails leaves what was read before. */
  private readComputer(computer: Computer): Promise<void> {
    if (!computer.engine) return Promise.resolve();
    computer.reading ??= this.readFar(computer)
      .catch(() => undefined)
      .finally(() => {
        computer.reading = null;
      });
    return computer.reading;
  }

  private async readFar(computer: Computer): Promise<void> {
    const { engine } = computer;
    // One too old to ask has nothing to wait for.
    if (!computer.ready) return void (computer.read = true);
    if (this.known.size === 0) await this.readAll();
    const [spaces, providers] = await Promise.all([computer.ask({ type: "workspaces" }), computer.ask({ type: "providers" }).catch(() => null)]);
    if (spaces.type !== "workspaces" || computer.engine !== engine) return;
    if (providers?.type === "providers") computer.agents = agentsOf(providers);
    // Its copy of each space here, found by the id they share: reading it changes nothing there.
    const local = this.engine;
    const found = await Promise.all(
      [...this.known.values()].filter(shareable).map(async (space) => {
        const { workspaceDir: here, sharedId } = space;
        // Its own project is preferred to a mirror; a space just sent there may have been read here before it had an id to share.
        const listed = sharedId ? (spaces.workspaces.find((one) => one.linkedIds?.includes(sharedId)) ?? spaces.workspaces.find((one) => one.sharedId === sharedId && one.mirroredFrom))?.workspaceDir : computer.spaces.get(here);
        if (listed) return { space, workspaceDir: listed };
        if (!local || computer.sought.has(here)) return null;
        // Once a connection: whether it has the project already, set up there by itself.
        computer.sought.add(here);
        const own = await ownSpaceOn(local, computer, space).catch(() => undefined);
        return own ? { space, workspaceDir: own } : null;
      }),
    );
    if (computer.engine !== engine) return;
    const mirrors = found.filter((one) => one !== null);
    const mirrored = new Set(spaces.workspaces.filter((one) => one.mirroredFrom).map((one) => one.workspaceDir));
    computer.own = new Set(mirrors.map((one) => one.workspaceDir).filter((dir) => !mirrored.has(dir)));
    computer.spaces.clear();
    for (const { space, workspaceDir } of mirrors) computer.spaces.set(space.workspaceDir, workspaceDir);
    for (const home of [...computer.threads.keys()]) if (!computer.spaces.has(home)) computer.threads.delete(home);
    const read = await Promise.all(
      mirrors.map(async ({ space, workspaceDir }) => {
        const [records, rows] = await Promise.all([computer.ask({ type: "threads", workspaceDir }), computer.ask({ type: "threadList", workspaceDir })]).catch(() => [null, null]);
        if (records?.type !== "threads" || rows?.type !== "threadList" || computer.engine !== engine) return false;
        const byId = new Map(rows.rows.map((row) => [row.id, row]));
        computer.threads.set(
          space.workspaceDir,
          records.threads.filter(here).map((thread) => this.far(computer, space, workspaceDir, thread, byId.get(thread.id))),
        );
        return true;
      }),
    );
    if (computer.engine !== engine) return;
    if (read.every(Boolean)) computer.read = true;
    this.announce();
    // A chat opened before its thread was listed, or whose computer has come back, is watched now.
    for (const id of this.watched()) if (this.find(id)?.env === computer.env && this.watching.get(id) !== engine) void this.watch(id);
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
    // An older engine names none, and a thread then starts on the computer's default.
    const providers = await engine.ask({ type: "providers" }).catch(() => null);
    if (providers?.type === "providers") this.installed = agentsOf(providers);
    await this.readRows(engine);
    this.known.clear();
    for (const space of shown) this.known.set(space.workspaceDir, space);
    for (const dir of [...this.spaces.keys()]) if (!this.known.has(dir)) this.spaces.delete(dir);
    // One space that cannot be read does not hide the others.
    for (const space of shown) await this.readSpace(engine, space).catch(() => undefined);
    this.wasRead = true;
    this.announce();
    // Each on its own time: one that is slow or away holds up nothing here.
    for (const computer of this.computers.values()) void this.readComputer(computer);
  }

  private async readSpace(engine: FeedEngine, space: Workspace): Promise<void> {
    const { workspaceDir } = space;
    const [records, rows, grouped] = await Promise.all([engine.ask({ type: "threads", workspaceDir }), engine.ask({ type: "threadList", workspaceDir }), engine.ask({ type: "threadGroups", workspaceDir }).catch(() => null)]);
    const groupOf = new Map<string, string>();
    if (grouped?.type === "threadGroups") for (const group of grouped.groups) for (const id of group.threadIds) groupOf.set(id, group.name);
    if (records.type !== "threads" || rows.type !== "threadList" || this.engine !== engine) return;
    this.groups.set(workspaceDir, groupOf);
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    this.spaces.set(
      workspaceDir,
      records.threads.filter(here).map((thread) => listed(space, thread, byId.get(thread.id), groupOf.get(thread.id))),
    );
  }

  /** Tells every phone the list, when it is not the one last told. */
  private announce(): void {
    const environments = this.environments();
    const computers = JSON.stringify(environments);
    if (computers !== this.toldEnvironments) {
      this.toldEnvironments = computers;
      this.tell({ event: "environments", data: environments });
    }
    if (!this.wasRead) return;
    const threads = this.threads();
    const projects = this.projects();
    const now = JSON.stringify([projects, threads, this.installed]);
    if (now === this.told) return;
    this.told = now;
    this.tell({ event: "agents", data: this.installed });
    this.tell({ event: "projects", data: projects });
    this.tell({ event: "threads", data: threads });
  }
}
