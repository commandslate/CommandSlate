// What the phone page, its server (`main/phone/`) and Settings > Phone
// say to each other. A phone never sees the bridge or an engine request: it
// asks for one of `PHONE_VERBS`, which `main/phone/policy.ts` checks.
import type { ChatMessage, OperatorQuestion, ThreadChatReply, ThreadChatUpdateReply, ToolApproval } from "../engine/wire.ts";

/** What the engine must be able to do before phone access is offered. */
export const PHONE_NEEDS = ["thw1", "tchat2", "tlist1", "run1", "ask1", "queue2"] as const;

/** Whether an engine with [capabilities] can serve a phone. */
export const canServePhones = (capabilities: readonly string[] | undefined): boolean => PHONE_NEEDS.every((need) => capabilities?.includes(need));

/** Everything a phone may ask, and nothing else. None is an engine request's name. */
export const PHONE_VERBS = ["projectNew", "movePlan", "moveThread", "moveCancel", "earlier", "reply", "stopTurn", "answer", "approve", "start", "rename", "archive", "changes", "diff", "unqueue", "sendNow", "photo", "tuning", "tune", "shown", "confirm", "runs", "preview", "git", "gitDo", "mergeBase", "repos", "repoSet", "files","file", "fileSave", "checks", "prs", "sides", "sideAsk", "terms", "term", "termType", "termOpen", "termEnd", "retitle", "prefs", "prefSet", "archived", "restore", "pin", "search", "usage", "team", "mate", "mateSay", "mateStop", "snooze", "tidy", "groups", "group", "insights", "mateForm", "mateSave", "mateRemove", "mateTune", "mateClear", "accounts", "account", "stash", "stashKeep", "stashDrop", "mateApprove", "mateProposal", "mateHome", "mateAuto", "mateMemory", "mateMemorySave", "mateRefused", "mateShown", "mateAccounts", "mateAccount", "mateAccess", "mateAutoSave", "mateAutoRemove"] as const;
export type PhoneVerb = (typeof PHONE_VERBS)[number];

/** One checked and rebuilt ask. */
export type PhoneAct =
  /**
   * A new project named [name]: begun from [text], whose first thread sets it
   * up on [agent], or holding the repo cloned from the link [clone]. One of the
   * two. [environment]: the computer its threads then start on, by default this one.
   */
  | { verb: "projectNew"; name: string; text: string; agent?: string; model?: string; effort?: string; boost?: true; environment?: string }
  | { verb: "projectNew"; name: string; clone: string; environment?: string }
  /** What moving [thread] to another computer would take, and where it can go. */
  | { verb: "movePlan"; thread: string }
  /** Moves [thread], with its sub-threads, to a computer `environments` listed. [when]: what to do with a turn under way, without which one refuses the move. */
  | { verb: "moveThread"; thread: string; environment: string; when?: "stop" | "wait" }
  /** Ends a move's wait for a turn, or cancels one left part way. */
  | { verb: "moveCancel"; thread: string }
  /** The page of turns before the message [before]. */
  | { verb: "earlier"; thread: string; before: string }
  /** [refs]: other threads it refers to, by id. A [text] that starts with `/` is one of the chat's own commands. */
  | { verb: "reply"; thread: string; text: string; research?: true; diagram?: true; refs?: string[]; photos?: string[] }
  /** A picture for a later reply, as base64. The computer names and keeps the file, and answers with the id a reply's [photos] takes. */
  | { verb: "photo"; data: string }
  /** Reads what a thread runs on. */
  | { verb: "tuning"; thread: string }
  /** Sets its model or reasoning level, from those its agent lists. Never its access. */
  | { verb: "tune"; thread: string; agent?: string; model?: string; effort?: string; boost?: boolean }
  /** Takes a message still waiting its turn back out of the queue. */
  | { verb: "unqueue"; thread: string; queued: string }
  /** Sends one now, into the reply in flight where the agent takes that. */
  | { verb: "sendNow"; thread: string; queued: string }
  | { verb: "stopTurn"; thread: string }
  | { verb: "answer"; thread: string; requestId: string; dismissed: true }
  | { verb: "answer"; thread: string; requestId: string; selected: string[]; freeText?: string }
  | { verb: "approve"; thread: string; requestId: string; allow: boolean }
  /** A new thread in [project], one the list names, begun with [text], on [agent] when the list of agents names it. */
  /**
   * [repos]: the project's repos it works in, by the ids the list gave; a
   * worktree is cut in each unless [local], which works in them where they
   * are. [model] and [effort] go with [agent], from what that agent lists.
   * [environment]: the computer it runs on, a `PhoneEnvironment.id`; this one
   * when absent, and [agent] is then one of that computer's own.
   */
  | { verb: "start"; project: string; text: string; agent?: string; model?: string; effort?: string; boost?: true; repos?: string[]; local?: true; research?: true; diagram?: true; photos?: string[]; environment?: string }
  | { verb: "rename"; thread: string; title: string }
  /** Into the Archive; bringing one back is the computer's. */
  | { verb: "archive"; thread: string }
  /** The turns that changed a file. */
  | { verb: "changes"; thread: string }
  /** The file an agent showed at [message], which this phone was sent. */
  | { verb: "shown"; thread: string; message: string }
  /** The pull or merge requests from [thread]'s branches, as the host has them now. */
  | { verb: "prs"; thread: string }
  /** [thread]'s side chats: questions asked beside the conversation, which it never sees. */
  | { verb: "sides"; thread: string }
  /** A question in side chat [side], or in a new one. */
  | { verb: "sideAsk"; thread: string; text: string; side?: string }
  /** [thread]'s own terminals that are open: its deck shells and its runs. */
  | { verb: "terms"; thread: string }
  /** What one of them shows now, as plain lines. */
  | { verb: "term"; thread: string; term: string }
  /** Puts [thread] away for one of `PHONE_SNOOZE_HOURS`; 0 brings it back now. */
  | { verb: "snooze"; thread: string; hours: number }
  /** Puts [thread] away until something moves, or brings it back. Nothing is ended or deleted. */
  | { verb: "tidy"; thread: string; tidied: boolean }
  /** The groups of [thread]'s space. */
  | { verb: "groups"; thread: string }
  /** Moves [thread] into one of its space's groups, or out of any with none named. */
  | { verb: "group"; thread: string; group?: string }
  /** What the threads a phone sees have cost: turns, tokens and money. */
  | { verb: "insights" }
  /** The roles a teammate may be given, and [mate]'s own form when one is named. */
  | { verb: "mateForm"; mate?: string }
  /** Adds a teammate to [project], or changes [mate]: its name, its role or the job in the operator's words, its colour, its face and its agent. */
  | { verb: "mateSave"; /** Whether the threads it proposes start by themselves. */ threadStart?: "propose" | "auto"; /** What it may do and how it should sound, in the operator's words. */ mayDo?: string; style?: string; mate?: string; project?: string; name: string; role?: string; job?: string; hue: number; agent: string; face: Record<string, string | number> }
  /** Takes [mate] off its team, with its chats and what it kept. */
  | { verb: "mateRemove"; mate: string }
  /** The teammates of the spaces a phone sees. */
  | { verb: "team" }
  /** One teammate's chat with the operator. */
  | { verb: "mate"; mate: string }
  /** Words to a teammate, as the operator's turn in its chat. */
  | { verb: "mateSay"; mate: string; text: string; photos?: string[]; /** Threads of its project the words refer to. */ refs?: string[] }
  /** Sets what [mate]'s chat runs on: an installed agent, and a model and level that agent lists. */
  | { verb: "mateTune"; mate: string; agent?: string; model?: string; effort?: string }
  /** Empties [mate]'s chat with the operator. */
  | { verb: "mateClear"; mate: string }
  /** Whether [mate]'s chat asks before each tool or runs them all. */
  | { verb: "mateAccess"; mate: string; access: "ask" | "full" }
  /** Adds an automation to [mate], or changes the one named: its name, its prompt and when it runs. A change with no [when] keeps the one it has. */
  | { verb: "mateAutoSave"; mate: string; automation?: string; name: string; prompt: string; when?: PhoneWhenSet }
  /** Takes an automation the Home listed off [mate]. */
  | { verb: "mateAutoRemove"; mate: string; automation: string }
  /** A file [mate] showed in its chat, named by the message it came on. */
  | { verb: "mateShown"; mate: string; message: string }
  /** The accounts each agent is signed in to here, and the one [mate]'s chat is on. */
  | { verb: "mateAccounts"; mate: string }
  /** Moves [mate]'s chat to an account the list gave. */
  | { verb: "mateAccount"; mate: string; agent: string; slot: string }
  /** What [mate]'s Home shows: its automations, their runs, the threads it started and the triggers it refused. */
  | { verb: "mateHome"; mate: string }
  /** Pauses or resumes an automation the Home listed, or runs it now. Never writes one. */
  | { verb: "mateAuto"; mate: string; automation: string; paused?: boolean; run?: true }
  /** [mate]'s memory, a plain text the operator edits too. */
  | { verb: "mateMemory"; mate: string }
  /** Replaces [mate]'s memory, or undoes the last change to it. */
  | { verb: "mateMemorySave"; mate: string; text?: string; undo?: true }
  /** Dismisses a refused trigger the Home listed. Allowing its source stays the computer's. */
  | { verb: "mateRefused"; mate: string; refused: string; /** Its source may ask from now on, and this ask runs. */ allow?: true }
  /** A yes or no to the tool [mate]'s chat waits on, named as its chat showed it. Never "always". */
  | { verb: "mateApprove"; mate: string; requestId: string; allow: boolean }
  /** Starts the thread [mate] proposed, under a title and brief the operator may have changed, or closes the card. */
  | { verb: "mateProposal"; mate: string; proposal: string; start: boolean; title?: string; brief?: string }
  /** The accounts each agent is signed in to here, and the one [thread] is on. */
  | { verb: "accounts"; thread: string }
  /** Moves [thread] to an account the list gave; with [all], everything that follows the default moves too. */
  | { verb: "account"; thread: string; agent: string; slot: string; all?: true }
  /** The prompts set aside on this computer. */
  | { verb: "stash" }
  /** Sets words aside for later. */
  | { verb: "stashKeep"; text: string }
  /** Takes a prompt the list gave off the stash. */
  | { verb: "stashDrop"; stash: string }
  /** Stops a teammate's turn. */
  | { verb: "mateStop"; mate: string }
  /** The archived threads of the spaces a phone sees, newest first. */
  | { verb: "archived" }
  /** Brings an archived [thread] back to the list. */
  | { verb: "restore"; thread: string }
  /** Pins [thread] to the top of the list, or lets it go. */
  | { verb: "pin"; thread: string; pinned: boolean }
  /** Finds [text] in what was said in the threads a phone sees. */
  | { verb: "search"; text: string }
  /** How much of each agent's plan is used. */
  | { verb: "usage" }
  /** The settings a phone may change: the app's, and with [thread] those of that thread's space. */
  | { verb: "prefs"; thread?: string }
  /** Sets one of `PHONE_PREFS` to one of its own values; a space's needs [thread], and null puts it back to its default. */
  | { verb: "prefSet"; pref: PhonePref; value: string | boolean | null; thread?: string }
  /** Names [thread] again from its brief, as Regenerate title does in the window. */
  | { verb: "retitle"; thread: string }
  /** Opens one more shell for [thread]: this computer's shell, in the thread's first checkout. */
  | { verb: "termOpen"; thread: string }
  /** Ends one of [thread]'s terminals: a shell is closed, a run stopped. */
  | { verb: "termEnd"; thread: string; term: string }
  /** Types into it: [text] as written, then [key], one of `PHONE_TERM_KEYS` or Ctrl with a letter. */
  | { verb: "termType"; thread: string; term: string; text?: string; key?: PhoneTermKey }
  /** The pipelines on [thread]'s branches, as the host has them now. */
  | { verb: "checks"; thread: string }
  /** Where each of [thread]'s repos stands in git. */
  | { verb: "git"; thread: string }
  /** One git step in one of them, as `git` named it: a commit of everything changed, or a fetch, pull or push. */
  | { verb: "gitDo"; thread: string; repo: string; op: PhoneGitOp; message?: string }
  /** Merges each repo's base into [thread]'s branch, as the repos menu under the desktop's composer does. */
  | { verb: "mergeBase"; thread: string }
  /** The repos of [thread]'s project, and which of them it works in. */
  | { verb: "repos"; thread: string }
  /** Puts one of them on [thread] in a worktree, or takes it off with its worktree left on disk. */
  | { verb: "repoSet"; thread: string; repo: string; on: boolean }
  /** What one folder of one of [thread]'s repos holds; the top with no path. Paths are relative to the checkout, with `/`. */
  | { verb: "files"; thread: string; repo: string; path?: string }
  /** A text file of it, to read or edit. */
  | { verb: "file"; thread: string; repo: string; path: string }
  /** That file's new text, saved only while the file is still the [version] that was read. */
  | { verb: "fileSave"; thread: string; repo: string; path: string; text: string; version: string }
  /** The web apps [thread]'s runs serve on this computer now. */
  | { verb: "runs"; thread: string }
  /** A link for this phone to open one of them, as `runs` named it. */
  | { verb: "preview"; thread: string; run: string }
  /** A yes or no to the push, merge, pull request, land or release card this phone was shown. */
  | { verb: "confirm"; confirm: string; approve: boolean }
  /** What [turn] changed in [repo], to read. */
  | { verb: "diff"; thread: string; turn: string; repo: string };

/** A turn that changed files, and how much in each repo. */
export type PhoneTurn = {
  id: string;
  number: number;
  /** What the operator asked, cut short. */
  prompt?: string;
  /** Epoch ms; 0 while it runs. */
  endedAt: number;
  live?: boolean;
  repos: { name: string; files: number; added: number; removed: number; failed?: boolean }[];
};

/** One file a turn changed. Its path is inside the checkout, and its lines hold no path of this computer. */
export type PhoneDiffFile = {
  path: string;
  oldPath?: string;
  change: string;
  added: number;
  removed: number;
  binary?: boolean;
  /** Each line led by `+`, `-` or two spaces; absent when too large to send. */
  hunks?: string;
};

/** An agent a new thread can run on: one installed on the computer. */
/** An agent with what it can be set to: its models in picker order, its reasoning levels lowest first, and what it uses when none is picked. */
export type PhoneAgent = { id: string; name: string; /** Each model, with its line of description; `more` marks one the picker folds away at first. */ models: { id: string; name: string; description?: string; more?: true }[]; efforts: string[]; model?: string; effort?: string; /** The one extra it offers (ultracode, fast), by the engine's name for it. */ boost?: string };

/** What a thread runs on. */
export type PhoneTuning = { agent: string; model?: string; effort?: string; /** Whether its agent's extra is on. */ boost?: boolean };

/** What an act answers: the chat page an `earlier` asked for, the thread a `start` made, a thread's `changes`, or a turn's `diff`. */
/** How a phone draws a shown file: a picture, a page (HTML or SVG, in a sandbox), or text. */
export type PhoneShownKind = "image" | "page" | "text";
/** A shown file's bytes, base64. */
export type PhoneShown = { title: string; kind: PhoneShownKind; mime: string; data: string };

/** A run of a thread that serves a web app: named by a digest, shown by its title and local port. */
export type PhoneRun = { id: string; title: string; at: string; byAgent: boolean };

/** The git steps a phone may ask for. None names a branch, a remote or a file, and none forces or discards. */
export const PHONE_GIT_OPS = ["commit", "fetch", "pull", "push"] as const;
export type PhoneGitOp = (typeof PHONE_GIT_OPS)[number];
/** One repo of a thread, where its agent works in it. */
export type PhoneGitRepo = { id: string; name: string; branch?: string; upstream: boolean; ahead: number; behind: number; changed: number; added: number; removed: number; conflicts: number; /** The branch its work merges into, and how many commits that has which it does not. */ base?: string; behindBase?: number; error?: string };
/** A repo a thread can work in, and whether it does. */
export type PhoneThreadRepo = { id: string; name: string; on: boolean };

/**
 * Every setting a phone may change, with the values it may take. `app` ones
 * are how the thread list looks; `space` ones are how the agents of one
 * space work. Nothing else in Settings is a phone's: no path, prompt,
 * connection, key or the phone access itself.
 */
export const PHONE_PREFS = {
  rowFill: { of: "app", values: ["none", "soft", "card", "tone"] },
  rowDensity: { of: "app", values: ["compact", "comfortable", "roomy"] },
  access: { of: "space", values: ["full", "ask"] },
  away: { of: "space", values: ["wait", "allow"] },
  questions: { of: "space", values: "bool" },
  diffBase: { of: "space", values: ["remote", "local"] },
  agent: { of: "space", values: "agent" },
} as const;
export type PhonePref = keyof typeof PHONE_PREFS;
export type PhoneSpacePrefs = { access: "full" | "ask"; away: "wait" | "allow"; questions: boolean; diffBase: "remote" | "local"; agent: string | null };
export const PHONE_TERM_KEYS = ["enter", "tab", "shift-tab", "esc", "up", "down", "left", "right", "home", "end", "pgup", "pgdn", "backspace", "delete"] as const;
/** A named key, or Ctrl with one letter (`ctrl-c`). */
export type PhoneTermKey = (typeof PHONE_TERM_KEYS)[number] | `ctrl-${string}`;
export const isPhoneTermKey = (v: unknown): v is PhoneTermKey => typeof v === "string" && ((PHONE_TERM_KEYS as readonly string[]).includes(v) || /^ctrl-[a-z]$/.test(v));
export type PhoneTerm = { id: string; title: string; running: boolean; run: boolean };
export type PhoneRequest = { number?: number; title: string; url?: string; state: "open" | "merged" | "closed"; draft: boolean; mergeRequest: boolean; author?: string; into?: string; review?: string; checks?: string };
export type PhoneRequests = { name: string; branch?: string; note: string; requests: PhoneRequest[] };
export type PhoneSide = { id: string; title: string; exchanges: { id: string; question: string; answer: string; state: "running" | "answered" | "failed" | "stopped"; error?: string }[] };
export type PhoneCheckState = "failed" | "running" | "pending" | "passed" | "skipped";
/** One repo's pipeline: its checks, or [note] for why it has none to show. */
export type PhoneChecks = { name: string; branch: string; note: string; state?: PhoneCheckState; checks: { name: string; state: PhoneCheckState; optional?: true }[] };
export type PhoneEntry = { name: string; dir: boolean; size?: number };
/** A file as a phone edits it: its text with `\n` line ends and the version it was read at, or why not. */
export type PhoneFile = { kind: "text"; text: string; version: string } | { kind: "refused"; why: string };
export type PhoneSaved = { ok: true; version: string } | { ok: false; why: string };

/** How long a phone may snooze a thread for, in hours; 0 wakes it. */
export const PHONE_SNOOZE_HOURS = [0, 1, 3, 24, 72, 168] as const;
export type PhoneSpend = { turns: number; tokens: number; cost: number | null };
export type PhoneInsights = { total: PhoneSpend; models: (PhoneSpend & { model: string })[]; days: (PhoneSpend & { day: string })[]; threads: (PhoneSpend & { title: string; space: string })[] };
/** A teammate as a phone lists it, named by a digest: no folder is told. */
/** A face's own fields: short words and dials, and the outline of a drawn body. */
export const PHONE_FACE_KEYS = ["body", "path", "tone", "eyes", "top", "cheeks", "prop", "eyeSize", "eyeSpacing", "eyeHeight", "fidget", "reaction"] as const;
/** [raw] as a face, or null when it holds anything but a face's own fields. */
export function phoneFace(raw: unknown): Record<string, string | number> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const face: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!(PHONE_FACE_KEYS as readonly string[]).includes(key)) return null;
    if (typeof value === "number" && Number.isFinite(value)) face[key] = value;
    else if (typeof value === "string" && value.length <= (key === "path" ? 4000 : 24) && (key !== "path" || /^[MLHVCSQTAZmlhvcsqtaz0-9eE+\-., ]*$/.test(value))) face[key] = value;
    else return null;
  }
  return face;
}
export type PhoneMateForm = { roles: string[]; mate?: { threadStart?: "propose" | "auto" | "never"; mayDo?: string; style?: string; name: string; role?: string; job: string; hue: number; agent: string; face: Record<string, string | number> } };
/** An agent's accounts on this computer; each named by a digest, and by its name or sign-in. */
export type PhoneAccounts = { agent: string; name: string; /** The account the thread is on. */ on?: string; slots: { id: string; name: string; plan?: string; signedIn: boolean; system: boolean; limited?: true }[] };
/** A prompt set aside: its words alone. */
export type PhoneStashed = { id: string; text: string; at: number };
/** A teammate's chat: its messages, and what of it waits on the operator. */
/** When an automation a phone writes runs: a schedule, a cron line, or one of the events a teammate's own threads raise. */
export type PhoneWhenSet = { every: "hourly" | "daily" | "weekdays" | "weekly"; at: string; day?: string } | { cron: string } | { on: "thread.finished" | "thread.blocked" | "check.failed" };
export type PhoneMateChat = {
  /** Whether its chat asks before tools; absent where the agent has no such switch. */
  access?: "ask" | "full";
  working: boolean;
  messages: ChatMessage[];
  approvals?: ToolApproval[];
  /** The thread it proposes; [busy] while a client starts it. */
  proposal?: { id: string; title: string; brief?: string; repo?: string; branch?: string; busy: boolean };
  /** It is writing a proposal up. */
  drafting?: string;
  workflowRuns?: unknown[];
  /** The slash commands its chat takes: the built-in two, then its skills by name. */
  commands?: string[];
  /** The thread a yes just started. */
  started?: string;
};
/** When an automation runs, as its record says it: a schedule's fields or the event it waits on. */
export type PhoneWhen = { on?: string; path?: string; source?: string; cron?: string; every?: string; at?: string; day?: string };
export type PhoneMateHome = {
  automations: { id: string; name: string; prompt: string; when: PhoneWhen; paused: boolean; nextMs?: number }[];
  runs: { id: string; name: string; trigger: string; startedMs: number; endedMs?: number; status: "running" | "done" | "failed"; result?: string; late?: true }[];
  refused: { id: string; source: string; text?: string; atMs: number }[];
  threads: { thread: string; title: string; status: "finished" | "blocked" | "other"; note?: string }[];
};
export type PhoneMate = { /** How many things on its Home wait on the operator. */ waiting?: number; /** The reasoning level its record picks. */ effort?: string; /** The project it is on, as `PhoneProject.id`. */ project?: string; face?: Record<string, string | number>; activity?: string; model?: string;  id: string; name: string; role?: string; hue: number; agent: string; space: string; state: "needsYou" | "error" | "newReply" | "working" | "idle" | "asleep"; caption?: string };
/** [computer]: the paired computer it is on, by name; absent for this one. */
export type PhoneArchived = { id: string; title: string; space: string; at: string; computer?: string };
export type PhoneHit = { thread: string; title: string; space: string; mine: boolean; at: number; text: string; start: number; end: number };
export type PhoneUsage = { agent: string; name: string; known: boolean; percent?: number; window?: string; reset?: string; windows: { label: string; percent: number; reset?: string }[] };
/** [project], [thread]: what a `projectNew` with words made. [making]: the clone one with a link began. */
export type PhoneDone = { project?: string; making?: string; move?: PhoneMovePlan; home?: PhoneMateHome; memory?: { text: string; canUndo: boolean }; accounts?: PhoneAccounts[]; stash?: PhoneStashed[]; form?: PhoneMateForm; groups?: { id: string; name: string; on: boolean }[]; insights?: PhoneInsights; team?: PhoneMate[]; mate?: PhoneMateChat; archived?: PhoneArchived[]; hits?: PhoneHit[]; more?: boolean; usage?: PhoneUsage[]; prefs?: { space?: PhoneSpacePrefs }; opened?: string; prs?: PhoneRequests[]; sides?: PhoneSide[]; terms?: PhoneTerm[]; term?: { text: string; running: boolean }; checks?: PhoneChecks[]; folder?: { entries: PhoneEntry[]; cut: boolean }; file?: PhoneFile; saved?: PhoneSaved; git?: PhoneGitRepo[]; gitDone?: { ok: boolean; message: string }; repos?: PhoneThreadRepo[]; runs?: PhoneRun[]; preview?: string; shown?: PhoneShown; page?: PhoneChat; thread?: string; photo?: string; tuning?: PhoneTuning; turns?: PhoneTurn[]; files?: PhoneDiffFile[]; cut?: boolean };

/** The phone server's paths. Every one but the page's own files is a POST of JSON. */
export const PHONE_PATHS = { begin: "/api/pair/begin", wait: "/api/pair/wait", act: "/api/act", live: "/api/live" } as const;

/** The pairing link's fragment, which never leaves the phone's browser. */
export const PAIR_FRAGMENT = "pair=";
/** After the code in a local network link: the SHA-256 of this computer's certificate, which the phone app holds it to. */
export const PIN_PARAM = "&pin=";

/** One thread in the phone's list. */
export type PhoneThread = {
  /** The teammate that started it, as the team list names it. */
  mate?: string;
  id: string;
  title: string;
  /** The space it is in, as shown; empty for a thread with none. */
  space: string;
  /** What it waits on the operator for. */
  waiting?: "question" | "approval" | "you";
  /** `you`: what its agent said it needs. */
  note?: string;
  working: boolean;
  pinned?: true;
  /** Put away from the main list: for a time, or until something moves. */
  away?: "snoozed" | "tidied";
  /** When a snoozed one comes back, epoch ms. */
  until?: number;
  /** The operator's group it is in, by name. */
  group?: string;
  /** The thread it is a sub-thread of, when a phone lists that one too. */
  parent?: string;
  /** When it last did anything, ISO 8601. */
  at: string;
  /** What the desktop's row says of it, for the parts the operator put on a row. */
  row?: PhoneRowFacts;
  /** The paired computer it runs on, by name; absent for this one. */
  computer?: string;
  /** Its turn is over and what it left running still works; it counts as working. */
  watching?: PhoneWatching;
  moving?: PhoneMoving;
};

/** A thread's move to another computer: [to] by name, and once it failed, why. */
/** A repo being cloned into a new project, and for a while after it ended. [project]: the project's id, once it is there. */
export type PhoneMaking = { id: string; name: string; state: "cloning" | "done" | "failed"; project?: string; why?: string };
export type PhoneMoving = { to: string; state: "waiting" | "moving" | "failed"; why?: string };

/** What a move would take. [why]: it cannot move at all. */
export type PhoneMovePlan = {
  /** The computer it is on, by name. */
  from: string;
  /** Its agent, or a sub-thread's, is on a turn. */
  running: boolean;
  /** How many sub-threads go with it. */
  subs: number;
  /** The repos whose branches are pushed, and how many files of each are not committed yet. */
  repos: { name: string; uncommitted: number }[];
  /** The other computers, by the ids of `environments`; one that is not [ok] says why. */
  targets: { id: string; name: string; ok: boolean; why?: string }[];
  why?: string;
};

/** What a thread has at work between turns: how many, how many of those are sub-agents, and the longest running one's name and start. */
export type PhoneWatching = { count: number; agents?: number; label: string; since: number };

/** A background command or monitor as a phone sees it: never its command text or output. */
export type PhoneBackgroundWork = { id: string; kind: "command" | "monitor"; label: string; status: string; startedAt: number; endedAt?: number };

/** A thread's facts for a row's parts. Names only: no folder or address. */
export type PhoneRowFacts = {
  provider?: string;
  model?: string;
  repo?: string;
  /** How many more repos it works in. */
  moreRepos?: number;
  branch?: string;
  diff?: { added: number; removed: number };
  ci?: "failed" | "running" | "passed";
  /** Its pull or merge request, as "#12" or "!12", and whether it merged. */
  request?: { label: string; merged: boolean };
  ticket?: string;
  state?: { kind: "questions" | "needsYou" | "waiting" | "watching" | "conflicts" | "behindBase" | "ready" | "merged" | "worked"; count?: number };
  asleep?: boolean;
  workedMs?: number;
};

export const PHONE_ROW_PARTS = ["provider", "title", "agentState", "ci", "diff", "state", "repo", "branch", "request", "ticket", "time", "active", "model"] as const;
export type PhoneRowPart = (typeof PHONE_ROW_PARTS)[number];
/** The operator's thread row layout from Settings > Sidebar, as a phone draws it. */
export type PhoneRows = { lines: { start: PhoneRowPart[]; end: PhoneRowPart[] }[]; density: "compact" | "comfortable" | "roomy"; fill: "none" | "soft" | "card" | "tone" };

/** A project a phone may start a thread in. Its id is the server's own, and says nothing of where it is. */
export type PhoneProject = {
  id: string;
  /** As shown; empty for the home of threads with no project. */
  name: string;
  /** Its own picture as a PNG or SVG data URL, when it has one. */
  icon?: string;
  /** The hue of its tile when it has none, as the app draws it: 0 to 359. */
  hue: number;
  /** Its repos a new thread can work in, each by the server's own id and its folder's name. */
  repos: { id: string; name: string }[];
  /** Where its new threads start unless a phone picks: a `PhoneEnvironment.id`, absent for this computer. */
  environment?: string;
};

/**
 * A computer a thread can run on. This one is always first, under the id
 * `local`; a paired one's id is a digest that says nothing of where it is.
 */
export type PhoneEnvironment = {
  id: string;
  name: string;
  /** Whether it can take a thread now. */
  ready: boolean;
  /** What a paired computer that is ready can run; this one's are the `agents` event's. */
  agents?: PhoneAgent[];
  /** Whether a message to a thread there can carry pictures. */
  photos?: true;
};
/** This computer's own `PhoneEnvironment.id`. */
export const PHONE_LOCAL = "local";

/** A chat read or update as a phone gets it: the engine's own, cut to what the page draws. */
export type PhoneChat = Omit<ThreadChatUpdateReply | ThreadChatReply, "watching" | "backgroundWork"> & {
  messages: ChatMessage[];
  /** Null in an update once nothing is left running. */
  watching?: PhoneWatching | null;
  backgroundWork?: PhoneBackgroundWork[] | null;
};

/** A card that waits on the operator's yes before an agent's work leaves the thread. */
export type PhoneConfirm = { id: string; kind: "land" | "request" | "push" | "merge" | "release"; by: string; title: string; detail: string[] };

/** What the live stream sends, by its event name. */
export type PhoneNews =
  /** The engine is there, or restarting. */
  | { event: "engine"; data: { ready: boolean } }
  | { event: "threads"; data: PhoneThread[] }
  | { event: "projects"; data: PhoneProject[] }
  | { event: "agents"; data: PhoneAgent[] }
  /** The computers a thread can run on, this one first. */
  | { event: "environments"; data: PhoneEnvironment[] }
  | { event: "rows"; data: PhoneRows }
  | { event: "chat"; data: PhoneChat }
  /** The push, merge, pull request, land or release that waits on a yes; null once none does. */
  | { event: "confirm"; data: PhoneConfirm | null }
  /** The clones into new projects, running and lately ended. */
  | { event: "making"; data: PhoneMaking[] }
  /** A thread is on another computer now, under a new id. */
  | { event: "moved"; data: { from: string; to: string } }
  /** The thread asked for is not one this phone can open. */
  | { event: "gone"; data: { thread: string } }
  /** This phone was removed on the computer. */
  | { event: "revoked"; data: Record<string, never> };

/** Why the server said no, for the page to word. */
export type PhoneRefusal = "unpaired" | "pairingClosed" | "tooMany" | "refused" | "failed";

export type { OperatorQuestion, ToolApproval };

/** Where phone access has got to. Each state but `off`, `starting` and `ready` is something the operator can fix. */
export type PhoneState =
  | "off"
  | "starting"
  | "ready"
  /** No `tailscale` command found. */
  | "missing"
  /** Installed, but its service is not running. */
  | "notRunning"
  /** Running and signed out. */
  | "signedOut"
  /** Signed in, but the tailnet's admin has not approved this computer. */
  | "needsApproval"
  /** Signed in and disconnected. */
  | "stopped"
  /** The tailnet has HTTPS certificates or Serve switched off. */
  | "noHttps"
  /** This account may not change Tailscale's settings (Linux). */
  | "denied"
  /** Every port phone access can use serves something else. */
  | "portsTaken"
  /** Funnel publishes phone access's port to the internet, so nothing is served. */
  | "funnel"
  | "failed";

/** Where phone access on the local network has got to. */
export type PhoneLanState =
  | "off"
  | "starting"
  | "ready"
  /** This computer is on no private network: none, or one with a public address. */
  | "noNetwork"
  | "failed";

export type PhoneLan = {
  /** The operator's switch. */
  on: boolean;
  state: PhoneLanState;
  /** Where the phone app reaches it. */
  address?: string;
  /** The words of a failure, from the system. */
  detail?: string;
};

export type PairedPhone = { id: string; name: string; pairedAt: number; lastUsedAt: number; connected: boolean };

export type PhonePairingView = {
  /** The link the QR code holds; gone once a phone has used it. */
  link?: string;
  /** The same code for the phone app on the local network, with the certificate's pin. */
  lanLink?: string;
  expiresAt: number;
  /** The phone asking, with the digits it shows. */
  request?: { id: string; digits: string; device: string; user?: string };
};

export type PhoneStatus = {
  /** The operator's switch. */
  on: boolean;
  state: PhoneState;
  /** The words of a failure, from Tailscale or the system. */
  detail?: string;
  /** A page where the operator can fix it. */
  fixUrl?: string;
  /** This computer's name on the tailnet, which its certificate makes public. */
  machine?: string;
  /** Where phones open it. */
  address?: string;
  pairing?: PhonePairingView;
  /** Phone access with no Tailscale, for the phone app on this computer's own network. */
  lan: PhoneLan;
  phones: PairedPhone[];
};

/** What Settings asks of phone access; every one answers with the status after it. */
export type PhoneAction =
  | { do: "status" }
  /** Finds this computer's tailnet name and what stands in the way, changing nothing. */
  | { do: "look" }
  | { do: "turnOn" }
  | { do: "turnOff" }
  | { do: "lanOn" }
  | { do: "lanOff" }
  | { do: "openPairing" }
  | { do: "closePairing" }
  | { do: "answerPairing"; id: string; approve: boolean }
  | { do: "revoke"; id: string };
