// Slash commands in a thread's composer. One list per chat: the commands
// this window carries out itself, over the ones the chat's CLI said it
// takes. A turn that starts with a CLI command is sent as it is typed, and
// the CLI runs it. Headless Claude refuses its terminal-only commands and
// Codex runs none, so those are answered here with a card.
import { l10n } from "../../l10n.ts";

/** What the window does for a command it carries out itself. */
type OwnAction =
  | "goal"
  | "help"
  | "clear"
  | "mcp"
  | "agents"
  | "memory"
  | "review"
  | "init"
  | "compact"
  | "model"
  | "effort"
  | "permissions"
  | "status"
  | "skills"
  | "todos"
  | "login"
  | "logout"
  /** A side question: answered from the conversation, never added to it. */
  | "btw"
  /** The side chats panel, and with a question a new side chat in it. */
  | "side"
  /** One of the operator's Codex custom prompts: its body is sent, filled in. */
  | "prompt"
  | "export"
  | "diff"
  | "rename"
  | "resume"
  | "exit"
  /** A command a chat cannot offer: answered with a notice, never sent. */
  | "terminalOnly";

/**
 * Where a command comes from, as the picker and `/help` label it. `plugin` is
 * a CLI plugin's (`name:command`); `mod` an installed CommandSlate plugin's
 * (`contributes.slashCommands`), which the window runs through that plugin.
 */
type CommandKind = "own" | "cli" | "plugin" | "mcp" | "prompt" | "teammate" | "skill" | "mod";

/** A Codex custom prompt as the engine reads it from the prompts folder. */
export type CustomPrompt = { name: string; description: string; hint: string; body: string };

export type SlashCommand = {
  name: string;
  description: string;
  /** What follows the name, as a hint: `<title>`. Empty when nothing does. */
  hint: string;
  aliases: string[];
  kind: CommandKind;
  /** The short word for where it comes from. */
  source: string;
  /** Set on a command this window carries out; the CLI never sees it. */
  action?: OwnAction;
  /** With arguments it goes to the CLI: `/mcp` is a card, `/mcp reconnect github` is the CLI's. */
  cliHandlesArguments?: boolean;
  /** A custom prompt's text, placeholders and all. */
  body?: string;
  /** A `mod` command's plugin id. */
  plugin?: string;
};

function own(name: string, action: OwnAction, description: string, more: { hint?: string; aliases?: string[]; cliHandlesArguments?: boolean } = {}): SlashCommand {
  return { name, action, description, hint: more.hint ?? "", aliases: more.aliases ?? [], kind: "own", source: l10n.slashOwn, cliHandlesArguments: more.cliHandlesArguments };
}

/** What only an engine with `slash1` can carry out; without it the name is the CLI's again. */
const NEEDS_ENGINE: OwnAction[] = ["clear", "mcp", "agents", "memory", "review", "init"];

/** What needs `slash2`: everywhere, and what only a Codex chat asks its app-server for. */
const NEEDS_SLASH2: OwnAction[] = ["todos", "logout"];
const CODEX_NEEDS_SLASH2: OwnAction[] = ["compact", "mcp", "skills"];

/** The engine capability [action] needs on [provider], or null when the window carries it out alone. */
function needs(provider: string, action: OwnAction): string | null {
  if (action === "btw") return "btw1";
  if (action === "side") return "side1";
  // Claude and Codex list their own without it; every other chat lists the engine's.
  if (action === "skills" && provider !== "claude" && provider !== "codex") return "skills1";
  if (NEEDS_SLASH2.includes(action) || (provider === "codex" && CODEX_NEEDS_SLASH2.includes(action))) return "slash2";
  return NEEDS_ENGINE.includes(action) ? "slash1" : null;
}

const hidden = (name: string, aliases: string[] = []): SlashCommand => own(name, "terminalOnly", "", { aliases });

const GOAL = own("goal", "goal", l10n.slashGoal, { hint: l10n.slashGoalHint });

/** Claude Code's commands this window carries out: the ones headless Claude refuses, and the picks it keeps itself. */
const CLAUDE: SlashCommand[] = [
  GOAL,
  own("help", "help", l10n.slashDescHelp),
  own("clear", "clear", l10n.slashDescClear, { aliases: ["reset", "new"] }),
  own("compact", "compact", l10n.slashDescCompact, { hint: l10n.slashCompactHint }),
  own("mcp", "mcp", l10n.slashDescMcp, { hint: l10n.slashMcpHint, cliHandlesArguments: true }),
  own("model", "model", l10n.slashDescModel, { hint: l10n.slashModelHint }),
  own("effort", "effort", l10n.slashDescEffort, { hint: l10n.slashEffortHint }),
  own("permissions", "permissions", l10n.slashDescPermissions, { aliases: ["allowed-tools"] }),
  own("status", "status", l10n.slashDescStatus),
  own("agents", "agents", l10n.slashDescAgents),
  own("skills", "skills", l10n.slashDescSkills),
  own("memory", "memory", l10n.slashDescMemory),
  own("todos", "todos", l10n.slashDescTodos),
  own("btw", "btw", l10n.slashDescBtw, { hint: l10n.slashBtwHint }),
  own("side", "side", l10n.slashDescSide, { hint: l10n.slashSideHint }),
  own("export", "export", l10n.slashDescExport),
  own("rename", "rename", l10n.slashRename, { hint: l10n.slashRenameHint }),
  own("diff", "diff", l10n.slashDiff),
  own("login", "login", l10n.slashDescLogin),
  own("logout", "logout", l10n.slashDescLogout),
  own("resume", "resume", l10n.slashDescResume, { aliases: ["continue"] }),
  own("exit", "exit", l10n.slashDescExit, { aliases: ["quit"] }),
];

/** Claude Code's terminal-only commands: not in the picker, but typed they are told why. */
const CLAUDE_TERMINAL_ONLY: SlashCommand[] = [
  hidden("hooks"),
  hidden("plugin", ["plugins", "marketplace"]),
  hidden("release-notes"),
  hidden("add-dir"),
  hidden("rewind", ["checkpoint"]),
  hidden("ide"),
  hidden("terminal-setup"),
  hidden("vim"),
  hidden("theme"),
  hidden("privacy-settings"),
  hidden("statusline"),
  hidden("upgrade"),
  hidden("bug", ["feedback"]),
  hidden("install-github-app"),
  hidden("tasks", ["bashes"]),
  hidden("keybindings"),
];

/** Codex's commands, named after the Codex TUI's own. A Codex chat runs none itself. */
const CODEX: SlashCommand[] = [
  GOAL,
  own("help", "help", l10n.slashDescHelp),
  own("model", "model", l10n.slashDescCodexModel, { hint: l10n.slashCodexModelHint }),
  own("approvals", "permissions", l10n.slashDescCodexPermissions, { aliases: ["permissions"] }),
  own("review", "review", l10n.slashDescReview, { hint: l10n.slashCompactHint }),
  own("new", "clear", l10n.slashDescNew, { aliases: ["clear"] }),
  own("init", "init", l10n.slashDescInit),
  own("compact", "compact", l10n.slashDescCodexCompact),
  own("diff", "diff", l10n.slashDescDiff),
  own("status", "status", l10n.slashDescCodexStatus),
  own("mcp", "mcp", l10n.slashDescCodexMcp),
  own("skills", "skills", l10n.slashDescCodexSkills),
  own("rename", "rename", l10n.slashDescRename, { hint: l10n.slashRenameHint }),
  own("login", "login", l10n.slashDescCodexLogin),
  own("logout", "logout", l10n.slashDescCodexLogout),
  own("resume", "resume", l10n.slashDescCodexResume),
  own("quit", "exit", l10n.slashDescCodexExit, { aliases: ["exit"] }),
];

const CODEX_TERMINAL_ONLY: SlashCommand[] = ["undo", "mention", "feedback", "fork", "statusline", "experimental", "personality", "ps"].map((name) => hidden(name));

/** Every other chat: its own commands go through as typed. */
const OTHER: SlashCommand[] = [
  GOAL,
  own("compact", "compact", l10n.slashDescCompact),
  own("rename", "rename", l10n.slashRename, { hint: l10n.slashRenameHint }),
  own("diff", "diff", l10n.slashDiff),
  own("skills", "skills", l10n.slashDescThreadSkills),
];

const ownFor = (provider: string): SlashCommand[] => (provider === "claude" ? CLAUDE : provider === "codex" ? CODEX : OTHER);
const terminalOnlyFor = (provider: string): SlashCommand[] => (provider === "claude" ? CLAUDE_TERMINAL_ONLY : provider === "codex" ? CODEX_TERMINAL_ONLY : []);

/** Whether the window knows the provider's whole command set, so a name outside it is unknown. */
const catalogued = (provider: string): boolean => provider === "claude" || provider === "codex";

const isNamed = (command: SlashCommand, word: string): boolean => {
  const w = word.toLowerCase();
  return command.name.toLowerCase() === w || command.aliases.some((a) => a.toLowerCase() === w);
};

/** A command the CLI named: an MCP prompt is `mcp__<server>__<prompt>` and a plugin's has a `plugin:` prefix. */
function reported(name: string): SlashCommand {
  const base = { name, description: "", hint: "", aliases: [] };
  if (name.startsWith("mcp__")) return { ...base, kind: "mcp", source: name.split("__")[1] || "mcp" };
  const colon = name.indexOf(":");
  if (colon > 0) return { ...base, kind: "plugin", source: name.slice(0, colon) };
  return { ...base, kind: "cli", source: l10n.slashCli };
}

/** A custom prompt as the command the Codex TUI names it: `/prompts:<name>`. */
const promptCommand = (prompt: CustomPrompt): SlashCommand => ({
  name: `prompts:${prompt.name}`,
  description: prompt.description || l10n.slashCustomPrompt,
  hint: prompt.hint,
  aliases: [],
  kind: "prompt",
  source: l10n.slashPromptSource,
  action: "prompt",
  body: prompt.body,
});

/**
 * The window's commands for this provider, then the CLI's that none of them
 * shadows. A command the engine must back is left out when [capabilities]
 * lacks what it needs. [prompts] are a Codex chat's custom prompts.
 */
export function catalog(provider: string, names: string[] | undefined, capabilities: string[], prompts: CustomPrompt[] = []): SlashCommand[] {
  const ours = ownFor(provider).filter((c) => {
    const needed = needs(provider, c.action!);
    return needed === null || capabilities.includes(needed);
  });
  const custom = provider === "codex" ? prompts.map(promptCommand) : [];
  const theirs = (names ?? []).filter((name) => !ours.some((c) => isNamed(c, name)));
  return [...ours, ...custom, ...theirs.map(reported)];
}

/** A skill as a teammate's composer lists it: its name, its description, where it is from. */
export type TeammateSkill = { name: string; description: string; origin: string };

/** The ways of working every teammate's brief holds (`teammate_chat::BUILT_IN_SKILLS`). */
const TEAMMATE_BUILT_INS: SlashCommand[] = [
  { name: "deep-dive", description: l10n.slashDescDeepDive, hint: l10n.slashTopicHint, aliases: [], kind: "teammate", source: l10n.slashTeammate },
  { name: "brainstorm", description: l10n.slashDescBrainstorm, hint: l10n.slashTopicHint, aliases: [], kind: "teammate", source: l10n.slashTeammate },
];

/** A teammate's `/clear`: the window asks first, then the engine starts its conversation over (tbar1). */
const TEAMMATE_CLEAR = own("clear", "clear", l10n.slashDescTeammateClear);

/**
 * A teammate's commands: its built-in ways of working first, then every
 * skill its chat can use that no built-in shadows. Each goes to the engine
 * as typed, which rewrites it for the agent (tskill1). With [clear], on an
 * engine that starts a teammate's conversation over, `/clear` is listed
 * too, which the window carries out ([asksToClear]).
 */
export function teammateCatalog(skills: TeammateSkill[], clear = false): SlashCommand[] {
  const builtIn = clear ? [...TEAMMATE_BUILT_INS, TEAMMATE_CLEAR] : TEAMMATE_BUILT_INS;
  const theirs = skills.filter((s) => !builtIn.some((c) => isNamed(c, s.name)));
  return [
    ...builtIn,
    ...theirs.map((s) => ({ name: s.name, description: s.description || l10n.slashSkillDescription, hint: "", aliases: [], kind: "skill" as const, source: s.origin })),
  ];
}

/** The CLIs' session commands no list of the window's names: about the session, never part of a request. */
const SESSION_ONLY = ["usage", "cost", "context", "config", "settings", "doctor", "stats", "output-style", "sandbox", "migrate-installer"];

/** Every built-in name and alias on any provider, for shared/plugins.ts's RESERVED_SLASH_NAMES to be checked against. */
export function builtInNames(): string[] {
  const lists = [CLAUDE, CLAUDE_TERMINAL_ONLY, CODEX, CODEX_TERMINAL_ONLY, OTHER, TEAMMATE_BUILT_INS, [TEAMMATE_CLEAR]];
  return [...new Set([...SESSION_ONLY, ...lists.flat().flatMap((c) => [c.name, ...c.aliases])].map((n) => n.toLowerCase()))];
}

/** Whether [name] is a session or CLI built-in on any provider: `/clear`, `/usage`, `/model`… */
export function isBuiltIn(name: string): boolean {
  const w = name.toLowerCase();
  if (SESSION_ONLY.includes(w)) return true;
  return [CLAUDE, CLAUDE_TERMINAL_ONLY, CODEX, CODEX_TERMINAL_ONLY, OTHER, TEAMMATE_BUILT_INS, [TEAMMATE_CLEAR]].some((list) => list.some((c) => isNamed(c, w)));
}

/**
 * What a `/` offers in the new-thread box, where nothing is running yet to
 * carry a command out: only the skills the thread will have, as part of its
 * first message. A skill named like a built-in is left out, as the
 * built-in would run in its place; `$` still names it.
 */
export function draftCatalog(skills: TeammateSkill[]): SlashCommand[] {
  return skills
    .filter((s) => !isBuiltIn(s.name))
    .map((s) => ({ name: s.name, description: s.description || l10n.slashSkillDescription, hint: "", aliases: [], kind: "skill" as const, source: s.origin }));
}

/**
 * [text] as the new thread's first turn: a leading `/name` of one of its
 * [skills] becomes `$name`, which the engine hands each agent in the form
 * its CLI takes (skills1). Anything else is sent as typed.
 */
export function slashToSkill(text: string, skills: SlashCommand[]): string {
  const typed = invocation(text);
  if (!typed || !findCommand(typed.name, skills)) return text;
  return `$${text.trimStart().slice(1)}`;
}

/** Splits [args] as a shell would for a prompt: on spaces, with quotes keeping a value whole. */
function promptArguments(args: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  let open = false;
  for (const ch of args) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      open = true;
    } else if (ch.trim() === "") {
      if (open) out.push(current);
      current = "";
      open = false;
    } else {
      current += ch;
      open = true;
    }
  }
  if (open) out.push(current);
  return out;
}

/**
 * A custom prompt's [body] filled from [args] as the Codex TUI fills it:
 * `$1` to `$9`, `$ARGUMENTS`, `KEY=value` for `$KEY`, and `$$` for a dollar.
 * A named placeholder nothing fills stays as written.
 */
export function expandPrompt(body: string, args: string): string {
  const named = new Map<string, string>();
  const positional: string[] = [];
  for (const token of promptArguments(args)) {
    const pair = /^([A-Z][A-Z0-9_]*)=([\s\S]*)$/.exec(token);
    if (pair) named.set(pair[1]!, pair[2]!);
    else positional.push(token);
  }
  return body.replace(/\$(\$|ARGUMENTS|[1-9]|[A-Z][A-Z0-9_]*)/g, (whole, key: string) => {
    if (key === "$") return "$";
    if (key === "ARGUMENTS") return positional.join(" ");
    if (/^[1-9]$/.test(key)) return positional[Number(key) - 1] ?? "";
    return named.get(key) ?? whole;
  });
}

export const findCommand = (name: string, commands: SlashCommand[]): SlashCommand | undefined => commands.find((c) => isNamed(c, name));

/**
 * The command name being typed: the message starts with a slash and the
 * caret is still in its first word. A second slash makes it a path.
 */
export function slashQueryAt(text: string, caret: number): string | null {
  const found = /^\/([A-Za-z0-9_.:-]*)$/.exec(text.slice(0, caret));
  if (!found) return null;
  const rest = text.slice(caret);
  return rest === "" || /^\s/.test(rest) ? (found[1] ?? "").toLowerCase() : null;
}

function rank(query: string, command: SlashCommand): number | null {
  const name = command.name.toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (command.aliases.some((a) => a.toLowerCase().startsWith(query))) return 2;
  // A later word of the name: `review` finds `security-review`.
  if (name.split(/[:\-_.]/).slice(1).some((word) => word.startsWith(query))) return 3;
  return name.includes(query) ? 4 : null;
}

/** The picker's matches, best first; the catalog's order within a rank. An empty query lists all. */
export function matches(query: string, commands: SlashCommand[]): SlashCommand[] {
  if (query === "") return commands;
  return commands
    .map((command, index) => ({ command, index, rank: rank(query, command) }))
    .filter((m): m is { command: SlashCommand; index: number; rank: number } => m.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((m) => m.command);
}

export type Invocation = { name: string; args: string };

/** A typed command: the word after the slash and what followed it. Null for an ordinary message. */
export function invocation(text: string): Invocation | null {
  const found = /^\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return found ? { name: found[1]!.toLowerCase(), args: (found[2] ?? "").trim() } : null;
}

/** Whether [text] is a teammate's `/clear`, which is never sent to its agent. */
export const asksToClear = (text: string): boolean => invocation(text)?.name === TEAMMATE_CLEAR.name;

/** The argument the caret is in: its command, which argument it is, where its word starts and what is typed of it. */
export type ArgumentAt = { command: SlashCommand; index: number; start: number; query: string };

/** The argument being typed at the caret, or null when the caret is not past a known command's name. One line only. */
export function argumentAt(text: string, caret: number, commands: SlashCommand[]): ArgumentAt | null {
  if (!text.startsWith("/") || caret < 1 || caret > text.length) return null;
  const before = text.slice(0, caret);
  if (before.includes("\n")) return null;
  const nameEnd = before.search(/\s/);
  if (nameEnd < 0) return null;
  // Editing the middle of a word is not completing it.
  const rest = text.slice(caret);
  if (rest !== "" && !/^\s/.test(rest)) return null;
  const command = findCommand(before.slice(1, nameEnd), commands);
  if (!command) return null;
  let start = caret;
  while (start > nameEnd && !/\s/.test(before[start - 1]!)) start--;
  const index = before.slice(nameEnd, start).split(/\s+/).filter(Boolean).length;
  return { command, index, start, query: before.slice(start) };
}

/** A value the picker offers for a command's argument: a model after `/model `, a level after `/effort `. */
export type ArgumentOption = { value: string; label: string; description: string; primary: boolean };

/** The options narrowed to what is typed: value prefix, name prefix, then substring; primary ones lead within a rank. */
export function argumentMatches(query: string, options: ArgumentOption[]): ArgumentOption[] {
  const q = query.toLowerCase();
  const rankOf = (o: ArgumentOption): number | null => {
    const value = o.value.toLowerCase();
    const label = o.label.toLowerCase();
    if (q === "" || value.startsWith(q)) return 0;
    if (label.startsWith(q) || label.split(" ").slice(1).some((w) => w.startsWith(q))) return 1;
    return value.includes(q) || label.includes(q) ? 2 : null;
  };
  return options
    .map((option, index) => ({ option, index, rank: rankOf(option) }))
    .filter((m): m is { option: ArgumentOption; index: number; rank: number } => m.rank !== null)
    .sort((a, b) => a.rank - b.rank || Number(b.option.primary) - Number(a.option.primary) || a.index - b.index)
    .map((m) => m.option);
}

/** What the send path does with one typed message. */
type Resolution =
  | { type: "message" }
  | { type: "own"; command: SlashCommand; typed: Invocation }
  | { type: "cli"; typed: Invocation }
  | { type: "unknown"; typed: Invocation };

/**
 * Decides what [text] is for a chat on [provider] with its [commands]. Until
 * the CLI has listed its own, a name the window does not own goes to Claude
 * Code as typed rather than being refused.
 */
export function resolve(text: string, provider: string, commands: SlashCommand[], cliListed: boolean): Resolution {
  const typed = invocation(text);
  if (!typed) return { type: "message" };
  const command = findCommand(typed.name, commands) ?? findCommand(typed.name, terminalOnlyFor(provider));
  if (!command) {
    if (!catalogued(provider)) return { type: "message" };
    return provider === "claude" && !cliListed ? { type: "cli", typed } : { type: "unknown", typed };
  }
  if (!command.action || (command.cliHandlesArguments && typed.args !== "")) return { type: "cli", typed };
  return { type: "own", command, typed };
}
