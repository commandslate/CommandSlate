// What a tool step is, read off the tool's name as the CLI gave it: which
// kind of step, the category a cluster counts it under, and whether it folds
// into a cluster at all, read off the engine's step messages.
import type { ChatMessage, ThreadCi } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";

type StepKind = "shell" | "edit" | "subAgent" | "askOperator" | "board" | "generic";
export type StepCategory = "read" | "search" | "command" | "board" | "investigation" | "other";

const SHELLS = new Set(["bash", "shell", "powershell", "pwsh", "cmd", "terminal", "run_command", "run_terminal_cmd", "run_terminal_command", "execute_command", "local_shell", "exec_command", "command_execution"]);
const EDITORS = new Set(["edit", "write", "multiedit", "notebookedit", "apply_patch", "str_replace_based_edit_tool", "create_file", "write_file", "edit_file", "search_replace", "file_change"]);
const SUB_AGENTS = new Set(["task", "agent", "spawn_agent", "spawn_subagent"]);
const READS = new Set(["read", "readfile", "read_file", "view", "notebookread", "cat", "open", "readmcpresourcetool"]);
const SEARCHES = new Set(["grep", "glob", "search", "codebase_search", "find", "ls", "list", "list_files", "list_dir", "websearch", "web_search", "webfetch", "web_fetch", "fetch", "listmcpresourcestool"]);
const BOARD = new Set(["assign_task", "enqueue_task", "speak", "ask_operator"]);
/** Steps that keep a row of their own: a workflow run and a monitor outlive their turn. */
const OWN_ROW = new Set(["workflow", "monitor"]);

/** The engine's verb for a step whose tool it did not name, for an older engine. */
const BY_VERB: Record<string, StepKind> = {
  "Ran a command": "shell",
  "Edited a file": "edit",
  "Started a sub-agent": "subAgent",
  "Asked the operator a question": "askOperator",
};

// The timeline asks these of every step on every push, and a chat has a
// handful of tool names and messages that never change once made: each is
// worked out once.
const bareNames = new Map<string, string>();
const kinds = new WeakMap<ChatMessage, StepKind>();

/** `mcp__server__tool` is `tool`; any other name as it is, lower-cased. */
export function bareName(tool: string): string {
  let bare = bareNames.get(tool);
  if (bare === undefined) {
    const cut = tool.lastIndexOf("__");
    bare = (cut >= 0 ? tool.slice(cut + 2) : tool).trim().toLowerCase();
    if (bareNames.size > 1000) bareNames.clear();
    bareNames.set(tool, bare);
  }
  return bare;
}

export function stepKind(step: ChatMessage): StepKind {
  let kind = kinds.get(step);
  if (kind === undefined) {
    kind = kindOf(step);
    kinds.set(step, kind);
  }
  return kind;
}

function kindOf(step: ChatMessage): StepKind {
  if (!step.tool) return BY_VERB[step.text] ?? (step.diff || step.diffStat ? "edit" : "generic");
  const bare = bareName(step.tool);
  if (bare === "ask_operator" || bare === "askuserquestion") return "askOperator";
  if (step.tool.includes("commandslate-mcp") || BOARD.has(bare)) return "board";
  if (SUB_AGENTS.has(bare)) return "subAgent";
  if (EDITORS.has(bare)) return "edit";
  if (SHELLS.has(bare)) return "shell";
  return "generic";
}

export function stepCategory(step: ChatMessage): StepCategory {
  const kind = stepKind(step);
  if (kind === "subAgent") return "investigation";
  if (kind === "shell") return "command";
  if (kind === "board" || kind === "askOperator") return "board";
  const bare = step.tool ? bareName(step.tool) : "";
  if (READS.has(bare) || step.text === "Read a file") return "read";
  if (SEARCHES.has(bare) || step.text === "Searched the code" || step.text === "Searched the web" || step.text === "Fetched a web page") return "search";
  return "other";
}

const GIT_COMMIT = /(^|[;&|]\s*)git\s+(-\S+\s+)*commit\b/;
/** A redirect into a file, a heredoc, tee or sed -i: a command that writes, which reads as an edit. */
const FILE_WRITE = /(^|[^>&0-9])>>?\s*[^\s&|>]|\btee\s|\bsed\s+-i|<<\s*['"]?\w/;

/** Whether a step folds into its turn's cluster. Edits, questions and commits are the work, so they keep their rows. */
export function foldsIntoCount(step: ChatMessage): boolean {
  if (step.kind !== "tool") return false;
  const kind = stepKind(step);
  if (kind === "edit" || kind === "askOperator" || kind === "subAgent") return false;
  if (step.tool && OWN_ROW.has(bareName(step.tool))) return false;
  if (chatPluginIdOf(step) || step.shown) return false;
  // A tool card, the agent's checklist and a build's live card are rows of their own;
  // a setup card is a step of its cluster.
  if ((step.card && step.card.kind !== "setup") || step.plan || step.build) return false;
  if (kind === "shell") {
    const command = step.detail ?? "";
    if (GIT_COMMIT.test(command)) return false;
    if (FILE_WRITE.test(command.replace(/2>&1|>\s*\/dev\/null/g, ""))) return false;
  }
  return true;
}

/** CommandSlate's tools that read or act on the thread's pull or merge requests and their checks. */
const REQUEST_TOOLS = new Set(["pull_requests", "pull_request_failures", "pull_request_log", "pull_request_comments", "push_branches", "open_pull_requests", "merge_pull_requests", "open_pull_request"]);

/**
 * Which tab a request turn's last reply offers, from the thread's CI as last
 * read: Pull requests once one is open, else Checks once checks are read or a
 * pushed repo has a CI config, else none.
 */
export function requestView(ci: ThreadCi | undefined): "prs" | "checks" | null {
  if (!ci) return null;
  if (ci.mergeRequests.length > 0) return "prs";
  return ci.repos.length > 0 || (ci.configured?.length ?? 0) > 0 ? "checks" : null;
}

/**
 * Whether assistant message [id] is its turn's last reply and the turn used a
 * request tool: the reply that may get a way to the Pull requests or Checks
 * tab. Scans from the end, where the replies being drawn are, and stops at the
 * turn's edges.
 */
export function closesRequestTurn(messages: readonly ChatMessage[], id: string): boolean {
  let at = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.id === id) {
      at = i;
      break;
    }
  }
  if (at < 0) return false;
  for (let i = at + 1; i < messages.length && messages[i]!.kind !== "user"; i++) if (messages[i]!.kind === "assistant") return false;
  for (let i = at - 1; i >= 0 && messages[i]!.kind !== "user"; i--) {
    const tool = messages[i]!.tool;
    if (tool && tool.includes("commandslate") && REQUEST_TOOLS.has(bareName(tool))) return true;
  }
  return false;
}

/** The plugin a finished, successful `plugin_save` placed in the chat. */
export function chatPluginIdOf(step: ChatMessage): string | undefined {
  if (!step.chatPluginId || step.resolvedAt === undefined || step.resultIsError) return undefined;
  return step.chatPluginId;
}

/** The step ids where each chat plugin is drawn live: the last save into the chat of each. */
export function latestChatPluginSaves(messages: readonly ChatMessage[]): Set<string> {
  const last = new Map<string, string>();
  for (const m of messages) {
    const id = m.kind === "tool" ? chatPluginIdOf(m) : undefined;
    if (id) last.set(id, m.id);
  }
  return new Set(last.values());
}

/** A read, search or listing: an open fold keeps these behind one row until asked. */
export function isRoutine(step: ChatMessage): boolean {
  const kind = stepKind(step);
  if (kind === "shell" || kind === "edit") return false;
  const category = stepCategory(step);
  return category === "read" || category === "search";
}

/** How long a step took, once its result came. A transcript that stamped both in one record knows no time. */
export function took(step: ChatMessage): number | undefined {
  if (step.resolvedAt === undefined || step.resolvedAt <= step.at) return undefined;
  return step.resolvedAt - step.at;
}

/**
 * A step's verb as its row reads it. The engine words a command "Ran a
 * command" from the start, so one with no result yet reads "Running".
 */
export function verbOf(step: ChatMessage): string {
  return stepKind(step) === "shell" && step.resolvedAt === undefined ? l10n.chatWork.running : step.text;
}
