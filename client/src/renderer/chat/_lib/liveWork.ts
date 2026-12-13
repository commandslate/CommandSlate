// The plan checklist and the live build card (plan1, build1): the little each
// needs to say what the engine sent. The engine folds and judges
// (`chat_work.rs`); this only words it.
import type { ChatBuild, ChatTodo } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";

/** A duration as the card says it: "8s", "4m 12s", "1h 03m" (`formatElapsed`). */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

/** How long [run] has taken, stopping where it ended. */
export const elapsedOf = (run: { startedAt: number; endedAt?: number }, now: number): number => (run.endedAt ?? now) - run.startedAt;

/** How many steps are done (`todoProgress`). */
export function todoProgress(todos: ChatTodo[]): { done: number; total: number } {
  return { done: todos.filter((t) => t.status === "completed").length, total: todos.length };
}

/** A build card's verb: its verdict, else what it is doing or did. */
export function buildVerb(build: ChatBuild): string {
  const w = l10n.chatWork;
  const running = build.outcome === "running";
  if (build.outcome === "failed") return w.failed;
  if (build.outcome === "stopped") return w.stopped;
  switch (build.kind) {
    case "build":
      return running ? w.building : w.built;
    case "test":
      return running ? w.testing : w.passed;
    case "check":
      return running ? w.checking : w.passed;
    case "monitor":
      return running ? w.watching : w.watched;
    default:
      return running ? w.running : w.ran;
  }
}

/** Whether an output line reads like what broke the build, to set it apart. */
export function looksLikeError(line: string): boolean {
  const lower = line.toLowerCase();
  return lower.includes("error") || lower.includes(": fatal") || line.includes("[E]") || lower.startsWith("fail") || lower.startsWith("exception");
}

/** What a card shows of its lines while it is closed: a running build's last few, a failure's breaking ones, a pass none. */
export function glanceLines(build: ChatBuild): string[] {
  const lines = build.lines ?? [];
  if (build.outcome === "running") return lines.slice(-3);
  if (build.outcome === "failed") return lines.filter(looksLikeError).slice(0, 4);
  return [];
}
