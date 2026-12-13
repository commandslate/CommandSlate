// What the sub-agent card, the group card, the tray and the Agents window
// say about an agent, read off the engine's `subAgents`.
import { createContext, useContext } from "react";

import type { ChatMessage, ChatSubAgent } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { duration } from "../../lib/time.ts";
import type { DotState } from "../../ui/Dot.tsx";
import { tokenCount } from "../../workflows/_lib/runs.ts";

type SubAgentStatus = ChatSubAgent["status"];

/** This long without output reads as "No recent output", never as a stall. */
const QUIET_AFTER_MS = 60_000;
/** A settled agent stays in the tray this long. */
const TRAY_LINGER_MS = 5000;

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
  const answer = agent?.answer ?? (step?.resultIsError ? undefined : step?.result);
  if (isRunning(status) || !answer?.trim()) return { feed };
  const at = feed.findLastIndex((m) => m.kind === "assistant");
  if (at >= 0 && feed[at]!.text.trim() === answer.trim()) return { feed: [...feed.slice(0, at), ...feed.slice(at + 1)], result: answer };
  return { feed, result: answer };
}

/** "1.2M tokens": what it has used so far, when the engine can count it. */
export function tokensUsed(agent: ChatSubAgent | undefined): string | undefined {
  return agent?.tokens ? l10n.subAgentTokens(tokenCount(agent.tokens)) : undefined;
}

/** What an agent's header line says, for the card, the tray and the Agents window alike. */
export function heading(agent: ChatSubAgent | undefined, step: ChatMessage | undefined, now: number) {
  const status = statusOf(agent, step);
  return {
    ...naming(agent, step),
    word: agent && isRunning(status) ? reading(agent, now) : statusWord(status),
    state: dotState(status),
    tools: agent?.toolCalls ?? 0,
    tokens: tokensUsed(agent),
    elapsed: agent && elapsed(agent, now),
  };
}

/** Markdown as one line of plain text, for a closed card's preview. */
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

/** What the tray holds: every running agent, and each settled one for a moment after, unless closed. */
export function trayAgents(agents: ChatSubAgent[], now: number, hidden: ReadonlySet<string>, keep?: string): ChatSubAgent[] {
  return agents.filter(
    (a) => isRunning(a.status) || a.id === keep || (!hidden.has(a.id) && a.endedAt !== undefined && now - a.endedAt < TRAY_LINGER_MS),
  );
}

/** When the next settled agent leaves the tray, so it can redraw then. */
export function nextTrayExpiry(agents: ChatSubAgent[], now: number, hidden: ReadonlySet<string>): number | undefined {
  let next: number | undefined;
  for (const a of agents) {
    if (isRunning(a.status) || a.endedAt === undefined || hidden.has(a.id)) continue;
    const at = a.endedAt + TRAY_LINGER_MS;
    if (at > now && (next === undefined || at < next)) next = at;
  }
  return next;
}

/** The chat's agents for the cards in its timeline, and how one is opened in the Agents window. */
type SubAgentsInChat = { byMessage: ReadonlyMap<string, ChatSubAgent>; open: (id?: string) => void };

export const SubAgentsContext = createContext<SubAgentsInChat>({ byMessage: new Map(), open: () => {} });

export const useSubAgents = (): SubAgentsInChat => useContext(SubAgentsContext);
