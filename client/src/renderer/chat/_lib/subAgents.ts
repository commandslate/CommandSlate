// What a sub-agent's line in the chat and the Agents panel say about it,
// read off the engine's `subAgents`.
import { createContext, useContext } from "react";

import type { ChatMessage, ChatSubAgent } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { duration } from "../../lib/time.ts";
import type { DotState } from "../../ui/Dot.tsx";
import { tokenCount } from "../../workflows/_lib/runs.ts";

type SubAgentStatus = ChatSubAgent["status"];

/** This long without output reads as "No recent output", never as a stall. */
const QUIET_AFTER_MS = 60_000;

/** Paused reads as working: its turn ended, but the job may not have. */
export const isRunning = (status: SubAgentStatus): boolean => status === "running" || status === "paused";

export function dotState(status: SubAgentStatus): DotState {
  switch (status) {
    case "running":
    case "paused":
      return "working";
    case "finished":
      return "done";
    case "failed":
      return "error";
    default:
      return "idle";
  }
}

export function statusWord(status: SubAgentStatus): string {
  switch (status) {
    case "running":
    case "paused":
      return l10n.subAgentWorking;
    case "finished":
      return l10n.subAgentFinished;
    case "failed":
      return l10n.subAgentFailed;
    case "aborted":
      return l10n.subAgentStopped;
    default:
      return l10n.subAgentNoResult;
  }
}

/** Its status as of [now], with how long it has been quiet while it works. */
export function reading(agent: ChatSubAgent, now: number): string {
  if (!isRunning(agent.status)) return statusWord(agent.status);
  if (!agent.outputAvailable) return l10n.subAgentOutputUnavailable;
  const seen = agent.lastOutputAt ?? agent.startedAt ?? agent.lastEventAt;
  if (seen !== undefined && now - seen >= QUIET_AFTER_MS) return l10n.subAgentNoRecentOutput(Math.floor((now - seen) / 60_000));
  return statusWord(agent.status);
}

/** Since it started while it works, else start to end; nothing for an agent without times. */
export function elapsed(agent: ChatSubAgent, now: number): string | undefined {
  if (agent.startedAt === undefined) return undefined;
  if (isRunning(agent.status)) return duration(now - agent.startedAt);
  return agent.endedAt === undefined ? undefined : duration(agent.endedAt - agent.startedAt);
}

/** Its name, and what it was asked when that adds something to the name. */
export function naming(agent: ChatSubAgent | undefined, step?: ChatMessage): { name: string; description?: string } {
  const name = agent?.name ?? l10n.subAgentFallbackName;
  const description = agent?.description ?? step?.detail;
  return { name, description: description && description !== name ? description : undefined };
}

/** The status without the agent: an agent the engine no longer keeps still has its step's result. */
export const statusOf = (agent: ChatSubAgent | undefined, step?: ChatMessage): SubAgentStatus =>
  agent?.status ?? (step?.result === undefined ? "unresolved" : step.resultIsError ? "failed" : "finished");

/** The feed and the answer apart: when the feed already ends in those words they move to the result. */
export function splitAnswer(agent: ChatSubAgent | undefined, step?: ChatMessage): { feed: ChatMessage[]; result?: string } {
  const feed = agent?.feed ?? [];
  const status = statusOf(agent, step);
  // Its step's result stands in only for an agent the engine no longer keeps: for one in the background it is the launch's own words.
  const answer = agent ? agent.answer : step?.resultIsError ? undefined : step?.result;
  if (isRunning(status) || !answer?.trim()) return { feed };
  const at = feed.findLastIndex((m) => m.kind === "assistant");
  if (at >= 0 && feed[at]!.text.trim() === answer.trim()) return { feed: [...feed.slice(0, at), ...feed.slice(at + 1)], result: answer };
  return { feed, result: answer };
}

/** What the agent was asked, did and said, as the messages of a chat of its own. */
export function conversation(agent: ChatSubAgent): ChatMessage[] {
  const { feed, status } = agent;
  const asked = agent.prompt ?? agent.description;
  const out: ChatMessage[] = [];
  if (asked && !(feed[0]?.kind === "user" && feed[0].text.trim() === asked.trim())) {
    out.push({ id: `${agent.id}:asked`, seq: -1, kind: "user", text: asked, at: agent.startedAt ?? feed[0]?.at ?? agent.lastEventAt ?? 0 });
  }
  out.push(...feed);
  if (isRunning(status)) return out;
  const at = agent.endedAt ?? out.at(-1)?.at ?? 0;
  const answer = agent.answer?.trim();
  // A stopped agent's answer can be only what it was asked.
  const said = !answer || answer === agent.description?.trim() || feed.findLast((m) => m.kind === "assistant")?.text.trim() === answer;
  if (!said) out.push({ id: `${agent.id}:answer`, seq: Infinity, text: answer, at, ...(status === "failed" ? { kind: "error", fatal: true } : { kind: "assistant" }) });
  if (status === "aborted") out.push({ id: `${agent.id}:stopped`, seq: Infinity, kind: "error", text: "", at, cancelled: true });
  return out;
}

/** "1.2M tokens": what it has used so far, when the engine can count it. */
export function tokensUsed(agent: ChatSubAgent | undefined): string | undefined {
  return agent?.tokens ? l10n.subAgentTokens(tokenCount(agent.tokens)) : undefined;
}

/** How it stands: `Working`, `5 tools`, `12k tokens`, `1m 38s`. */
export function facts(agent: ChatSubAgent | undefined, step: ChatMessage | undefined, now: number): string[] {
  const status = statusOf(agent, step);
  const tools = agent?.toolCalls ?? 0;
  return [
    agent && isRunning(status) ? reading(agent, now) : statusWord(status),
    tools > 0 ? l10n.subAgentTools(tools) : undefined,
    tokensUsed(agent),
    agent && elapsed(agent, now),
  ].filter((f): f is string => Boolean(f));
}

/** Markdown as one line of plain text, for a line's preview. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s{0,3}(#{1,6}|[-*+>]|\d+\.)\s+/gm, "")
    .replace(/[*`]/g, "")
    // Emphasis underscores only: `auth_interceptor` keeps its own.
    .replace(/(?<!\w)_+|_+(?!\w)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** The step in its plan being worked on, else the last tool it used. */
export function doing(agent: ChatSubAgent): string | undefined {
  return agent.todos?.find((t) => t.status === "inProgress")?.text ?? agent.lastActivity;
}

/** "2/5" of its plan, when it has one. */
export function planProgress(agent: ChatSubAgent): string | undefined {
  const todos = agent.todos ?? [];
  if (todos.length === 0) return undefined;
  return `${todos.filter((t) => t.status === "completed").length}/${todos.length}`;
}

/** The words after its name: its plan's step or last tool while it works, else how its result begins. */
export function preview(agent: ChatSubAgent | undefined, result: string | undefined): string | undefined {
  if (agent?.status === "paused" && agent.answer) return plainText(agent.answer);
  if (agent && isRunning(agent.status)) return [planProgress(agent), doing(agent)].filter(Boolean).join(" · ") || l10n.subAgentWaiting;
  // A stopped agent's result can be only what it was asked, which its line says already.
  const words = result && plainText(result);
  return words && words !== agent?.description ? words : undefined;
}

/** The lines a turn shows before the rest fold; one more than this is shown rather than folded. */
const LINES_KEPT = 3;

/** The steps whose lines stay when a turn started many agents: every failed one, then the working ones, then the first of the rest. */
export function linesKept(steps: ChatMessage[], statusAt: (step: ChatMessage) => SubAgentStatus): ChatMessage[] {
  if (steps.length <= LINES_KEPT + 1) return steps;
  const failed = steps.filter((s) => statusAt(s) === "failed");
  const working = steps.filter((s) => isRunning(statusAt(s)));
  const rest = steps.filter((s) => !failed.includes(s) && !working.includes(s));
  const kept = new Set([...failed, ...[...working, ...rest].slice(0, Math.max(0, LINES_KEPT - failed.length))]);
  return steps.filter((s) => kept.has(s));
}

/** Where a chat moved from one provider to another, oldest first, as one string so a store read of it stays equal. */
export const movesOf = (messages: readonly ChatMessage[] | undefined): string =>
  (messages ?? []).flatMap((m) => (m.handoff ? [`${m.at} ${m.handoff.from}`] : [])).join("\n");

/** The provider that answered the chat at a time: the one it next moved from, else the one it is on. */
export function providerAt(moves: string, current: string): (at?: number) => string {
  const all = moves.split("\n").filter(Boolean).map((m) => ({ at: Number(m.split(" ")[0]), from: m.slice(m.indexOf(" ") + 1) }));
  return (at) => (at === undefined ? undefined : all.find((m) => m.at > at)?.from) ?? current;
}

type SubAgentsInChat = {
  /** The chat's agents, by the step each was started in. */
  byMessage: ReadonlyMap<string, ChatSubAgent>;
  /** The provider that answered at a time, whose mark an agent started then wears. */
  provider: (at?: number) => string;
  /** Opens the Agents panel, on one's conversation or on them all; absent where there is no panel. */
  open?: (id?: string) => void;
  /** Every line shows, however many a turn has. */
  all?: boolean;
};

export const SubAgentsContext = createContext<SubAgentsInChat>({ byMessage: new Map(), provider: () => "claude" });

export const useSubAgents = (): SubAgentsInChat => useContext(SubAgentsContext);
