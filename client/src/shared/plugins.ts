// Installed plugins: a folder (or the zip it came in) with a `plugin.json`
// manifest, an optional logic script and its pages. The manifest says what
// the plugin may do; the main process holds every call to it, and the window
// draws its pages with the A2UI page catalog. docs/plugins/README.md is the
// author's spec, and rust/engine/src/mcp_server/plugin_tools.rs reads the
// same manifest for the agents' tools.
import { connectorsProblem, type PluginConnectorSpec } from "./pluginConnectors.ts";

export const MANIFEST_FORMAT = "commandslate.plugin/1";
export const MANIFEST_FILE = "plugin.json";

/** An icon in each pack Settings > Icons offers; a bare string is a Lucide name. */
export type IconSpec = string | { lucide?: string; material?: string; phosphor?: string };

export type PluginSetting = {
  key: string;
  label: string;
  description?: string;
  /** `secret` is kept in the OS keychain's encrypted store, never in the plugin's storage. */
  type: "text" | "url" | "secret" | "boolean" | "select";
  default?: string | boolean;
  options?: { value: string; label: string }[];
};

/**
 * A page's mark drawn as the app's own page marks are: line work on a
 * 24-unit square in the text colour, any part [accent]ed in the theme's
 * accent, [fill]ed rather than stroked when asked.
 */
export type PluginGlyph = {
  rotate?: number;
  paths?: { d: string; accent?: boolean; fill?: boolean }[];
  circles?: { cx: number; cy: number; r: number; accent?: boolean; fill?: boolean }[];
};

export type PluginPageSpec = {
  id: string;
  title: string;
  icon?: IconSpec;
  /** Wins over [icon] in the sidebar. */
  glyph?: PluginGlyph;
  /** Listed among the sidebar's pages; on by default. */
  sidebar?: boolean;
};

/** Who among a workspace's agents is shown a tool. */
export type ToolAudience = "thread" | "worker" | "teammate";

export type PluginToolSpec = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Thread agents only when unset. */
  for?: ToolAudience[];
  /**
   * What a call proposes ("ticket"), as a lowercase word: in an outside agent's chat
   * with a teammate the call goes back to that agent instead of to the plugin.
   */
  proposes?: string;
};

export type PluginPermissions = {
  /** Hosts `cs.http.fetch` may reach over https (`*.example.com` takes subdomains). */
  hosts?: string[];
  secrets?: boolean;
  /** A browser sign-in through the app's loopback listener. */
  oauth?: boolean;
  /** `read` lists threads and repos and opens them; `write` also starts threads. */
  threads?: "read" | "write";
  /** The branch state of threads' checkouts (head, pushed, merged). */
  git?: boolean;
  /**
   * `read`: read-only SQL over the operator's own CommandSlate database
   * (`commandslate.sqlite`: workspaces, threads, board state, usage), for
   * charts and reports. Nothing can be written through it.
   */
  data?: "read";
  /** Saving, wearing and deleting the app's themes (held to theme_save's checks), and choosing the backdrop. */
  themes?: boolean;
  /** Reading the images the operator picks or drops on one of the plugin's surfaces, and no other file. */
  files?: boolean;
};

export type PluginManifest = {
  format: typeof MANIFEST_FORMAT;
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  icon?: IconSpec;
  /** The logic scripts, relative to the plugin's folder, run in order in one frame; `main.js` when unset and present. */
  main?: string | string[];
  /** Only read for bundled plugins: `false` seeds it into a fresh profile switched off (the operator can turn it on). On when unset. */
  enabledByDefault?: boolean;
  permissions?: PluginPermissions;
  /** What the plugin adds to the app, each drawn by the app itself (VS Code's contribution points). */
  contributes?: PluginContributions;
};

export type PluginContributions = {
  /** Settings > Plugins shows these under the plugin; `secret` ones go to its keychain store. */
  settings?: PluginSetting[];
  /** Full pages, listed in the sidebar. */
  pages?: PluginPageSpec[];
  /** Panels the deck beside the chat can hold. */
  deckWidgets?: PluginDeckWidgetSpec[];
  /** Command palette entries; each sends the plugin a `command` event. */
  commands?: PluginCommandSpec[];
  /** Rebindable keyboard shortcuts listed in Settings > Keyboard under the plugin's name. */
  hotkeys?: PluginHotkeySpec[];
  /** The plugin puts a line on thread rows, on the desktop and the phone. */
  threadBadges?: boolean;
  /**
   * The plugin adds to what the workspace's agents are told: text in their
   * brief (`cs.agents.context`), and a note ahead of each message to a
   * teammate or thread (`cs.agents.note`).
   */
  agentContext?: boolean;
  /**
   * The plugin puts cards above a teammate's or a thread's composer
   * (`cs.cards.show`), drawn with the page catalog; their actions come back
   * as `action` events whose page is `card-<id>`.
   */
  cards?: boolean;
  /**
   * The engine's hooks the plugin answers (`cs.hooks.on`): points where the
   * engine asks the plugins before it goes on. One of PLUGIN_HOOKS.
   */
  hooks?: PluginHook[];
  /** Tools the workspace's agents are given, answered by the plugin. */
  agentTools?: PluginToolSpec[];
  /**
   * Theme ids the plugin brings, each `themes/<id>.json` in its folder (theme_save's JSON), offered in Settings > Appearance while the plugin is on.
   * theme_save makes a plugin of one (`theme-<id>`) for each theme it saves.
   */
  themes?: string[];
  /**
   * Backdrop ids the plugin brings, each `backdrops/<id>.json` with the files it names beside it (backdrop_save's JSON).
   * backdrop_save makes a plugin of one (`backdrop-<id>`) for each.
   */
  backdrops?: string[];
  /** Items in the app's right-click menus; each click sends a `menu` event with what it was on. */
  menus?: PluginMenuSpec[];
  /** Icon buttons on a thread row, shown while it is pointed at; each click sends a `rowAction` event. */
  rowActions?: PluginRowActionSpec[];
  /** Buttons beside a thread's or a teammate's composer; each click sends a `composer` event. */
  composer?: PluginComposerSpec[];
  /** Commands a `/` in a composer offers beside the chat's own; each sends a `slash` event, which the plugin answers. */
  slashCommands?: PluginSlashSpec[];
  /** Remote MCP servers pinned under the composer's + > Connectors, for the operator to switch on and off (pluginConnectors.ts). */
  connectors?: PluginConnectorSpec[];
};

/** Where a plugin's menu item can go: the right-click menus on these things. */
export const MENU_PLACES = ["thread", "message", "file", "repo", "teammate", "terminal"] as const;
export type MenuPlace = (typeof MENU_PLACES)[number];

/** The chats whose composer a plugin's button or slash command can sit in. */
export const COMPOSER_PLACES = ["thread", "teammate"] as const;
export type ComposerPlace = (typeof COMPOSER_PLACES)[number];

/**
 * A field of a menu's target, matched by a `when`: equal to a string, number
 * or boolean, or one of a list of strings.
 */
export type MenuWhen = Record<string, string | number | boolean | string[]>;

export type PluginMenuSpec = {
  id: string;
  title: string;
  icon?: IconSpec;
  where: MenuPlace[];
  /** Shown only on a target whose fields match all of these (`{ "role": "assistant" }`); fields the plugin may not see never match. */
  when?: MenuWhen;
};

export type PluginRowActionSpec = { id: string; title: string; icon: IconSpec };

export type PluginComposerSpec = { id: string; title: string; icon: IconSpec; where?: ComposerPlace[] };

export type PluginSlashSpec = {
  /** Typed as `/name`: lower-case words joined by hyphens. */
  name: string;
  description: string;
  /** What follows the name, as the list's hint: `<title>`. Without it, picking the command runs it at once. */
  args?: string;
  where?: ComposerPlace[];
};

/** How many of each a manifest may have. */
export const CONTRIBUTION_LIMITS = { menus: 20, rowActions: 3, composer: 3, slashCommands: 10 } as const;

/**
 * Slash command names the app or a CLI already has, on any provider: a
 * plugin's slash command may not take one (chat/_lib/slash.ts's own lists,
 * kept in step by its test). A CLI's own commands, which it lists as a chat
 * starts, win over a plugin's in that chat.
 */
export const RESERVED_SLASH_NAMES: readonly string[] = [
  // Claude Code's, and the window's own.
  "goal", "help", "clear", "reset", "new", "compact", "mcp", "model", "effort", "permissions", "allowed-tools", "status", "agents", "skills",
  "memory", "todos", "btw", "side", "export", "rename", "diff", "login", "logout", "resume", "continue", "exit", "quit",
  "hooks", "plugin", "plugins", "marketplace", "release-notes", "add-dir", "rewind", "checkpoint", "ide", "terminal-setup", "vim", "theme",
  "privacy-settings", "statusline", "upgrade", "bug", "feedback", "install-github-app", "tasks", "bashes", "keybindings",
  // Codex's.
  "approvals", "review", "init", "undo", "mention", "fork", "experimental", "personality", "ps",
  // A teammate's.
  "deep-dive", "brainstorm",
  // The CLIs' session commands.
  "usage", "cost", "context", "config", "settings", "doctor", "stats", "output-style", "sandbox", "migrate-installer",
];

export type PluginDeckWidgetSpec = { id: string; title: string; icon?: IconSpec };

export type PluginCommandSpec = { id: string; title: string; icon?: IconSpec };

export type PluginHotkeySpec = { id: string; title: string; keys: string };

export type InstalledPlugin = {
  manifest: PluginManifest;
  dir: string;
  enabled: boolean;
  /** Whether it has logic to run; a plugin that only brings themes or backdrops has none, and gets no frame. */
  runs: boolean;
  installedAt: string;
  /** Set when it was installed from, or published to, a git repo. */
  source?: PluginSource;
  /** True when this plugin id is shipped bundled with CommandSlate. */
  bundled?: boolean;
};

/**
 * A plugin's git repo: its URL, the branch or tag (the repo's default when
 * unset), the commit installed, and whether new commits there install on
 * their own (so an agent that maintains it and pushes is picked up).
 */
export type PluginSource = GitPluginSource | FolderPluginSource;

export type GitPluginSource = { git: string; ref?: string; commit: string; follow: boolean };

/**
 * A plugin built in a Mod Space folder, a git repo on this computer: the
 * folder (the one holding plugin.json), the commit installed, and whether a
 * new commit there installs on its own. Only what is committed is installed.
 */
export type FolderPluginSource = { folder: string; commit: string; follow: boolean };

export const isFolderSource = (source: PluginSource): source is FolderPluginSource => typeof (source as Partial<FolderPluginSource>).folder === "string";

export const isGitSource = (source: PluginSource | undefined): source is GitPluginSource =>
  source !== undefined && typeof (source as Partial<GitPluginSource>).git === "string";

/** A URL git may clone a plugin from: https, ssh, or scp-like `git@host:path`; nothing local, nothing that reads as an option. */
export function isGitUrl(url: string): boolean {
  return /^(https:\/\/|ssh:\/\/|git@[\w.-]+:)[^\s]+$/.test(url) && !/[\s"'`$;|&<>\\]/.test(url);
}

/** A branch or tag name git may be given: no option, no range, no path escape. */
export function isGitRef(ref: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(ref) && !ref.includes("..") && !ref.endsWith(".lock") && !ref.endsWith("/");
}

/** A line a plugin puts on a thread's row. */
export type ThreadBadge = {
  /** Bold lead, such as an issue key. */
  label: string;
  text?: string;
  /** A status at the end, with its dot colour. */
  status?: string;
  color?: string;
  icon?: IconSpec;
  /** An image in the plugin's folder, such as a provider's mark, drawn as a mask. */
  image?: string;
  /** The mark's tint; the text colour when unset. */
  imageColor?: string;
  title?: string;
  /** The plugin knows the thread's work has landed; the row shows it merged. */
  merged?: boolean;
};

/** How a teammate's threads start: by itself (`auto`, a builder), on the developer's yes, or never. */
export type TeammateThreadStart = "auto" | "propose" | "never";

export const TEAMMATE_THREAD_STARTS: readonly TeammateThreadStart[] = ["auto", "propose", "never"];

/**
 * What a plugin adds to the brief of the agents [for]. With [slot] `handOff`
 * it is how a teammate hands work on, in place of its threads section, for a
 * teammate set to hand work on through a plugin. [threadStart] names which
 * teammates, by how their threads start; without it the entry is for those
 * that do not start threads themselves (`propose`, `never`). It never replaces
 * the threads section of a teammate that does (`auto`, a builder) unless it
 * lists `auto`: that teammate is then told to hand work on the plugin's way and,
 * once the ticket exists, to coordinate the work on a coordinator thread of its
 * own (one `cs.threads.start` can start for it with `teammateId`).
 */
export type AgentContextEntry = { for: ToolAudience[]; slot?: "handOff"; threadStart?: TeammateThreadStart[]; text: string };

/**
 * Why `cs.threads.start` cannot make a thread [teammateId]'s own, or null
 * when the open workspace's [team] has it. The engine holds the rest of the
 * rule (createThread's `teammateId`, tmown1): only a teammate whose threads
 * start straight away (`auto`, a builder) owns a thread a plugin starts.
 */
export function threadOwnerProblem(teammateId: unknown, team: readonly { id: string }[]): string | null {
  if (typeof teammateId !== "string" || !teammateId) return "teammateId names a teammate by its id";
  if (!team.some((t) => t.id === teammateId)) return `no teammate ${teammateId} in the open workspace`;
  return null;
}

/**
 * Why [raw] cannot be published as agent context, or null when it can. Only
 * the shape and `threadStart` are checked: the engine passes over an entry
 * with no audience or text, as it always has.
 */
export function agentContextProblem(raw: unknown): string | null {
  if (!Array.isArray(raw)) return "agent context is a list of entries";
  for (const [i, entry] of raw.entries()) {
    const at = `entry ${i + 1}`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return `${at} must be an object`;
    const e = entry as Record<string, unknown>;
    if (e.threadStart !== undefined) {
      if (e.slot !== "handOff") return `${at}: threadStart goes only on a handOff entry`;
      if (!Array.isArray(e.threadStart) || e.threadStart.length === 0 || !e.threadStart.every((s) => TEAMMATE_THREAD_STARTS.includes(s as TeammateThreadStart)))
        return `${at}: threadStart lists auto, propose or never`;
    }
  }
  return null;
}

/**
 * What a plugin publishes for the engine, by key: `threadBadge:<threadId>`
 * (a ThreadBadge), `agentContext:<workspaceDir>` (AgentContextEntry[]) and
 * `turnNote:<teammate or thread id>` (text). The engine reads them from
 * `<data>/plugin-data/<id>/published.json`.
 */
export const PUBLISHED_KEY = /^(threadBadge|agentContext|turnNote):[^\n]{1,1024}$/;

/** What a plugin's logic asks the main process for. */
export type PluginHostCall =
  | { op: "fetch"; url: string; method?: string; headers?: Record<string, string>; body?: string }
  | { op: "secretGet"; key: string }
  | { op: "secretSet"; key: string; value: string | null }
  | { op: "storageGet"; key: string }
  | { op: "storageSet"; key: string; value: unknown }
  /** [state] is checked on the callback; [pages] are the words the browser is shown after (`{title, eyebrow, heading, body}`). */
  | { op: "oauth"; authorizeUrl: string; callbackPath: string; state?: string; pages?: { done?: unknown; failed?: unknown } }
  | { op: "oauthCancel" }
  | { op: "publish"; key: string; value: unknown }
  | { op: "openUrl"; url: string }
  | { op: "file"; path: string; as: "text" | "dataUrl" };

export type FetchAnswer = { status: number; headers: Record<string, string>; body: string };

/**
 * The engine's hooks (rust/engine/src/plugin_hooks.rs, mod_events.rs;
 * docs/plugins/hooks.md). thread.creating, turn.sending, push.before and
 * merge.before are asked; the rest only tell; bot.trigger lets the plugin
 * ask teammates for turns (cs.team.trigger).
 */
export const PLUGIN_HOOKS = [
  "thread.creating",
  "turn.sending",
  "push.before",
  "merge.before",
  "thread.created",
  "thread.finished",
  "thread.archived",
  "thread.needsYou",
  "turn.ended",
  "check.failed",
  "check.passed",
  "pr.opened",
  "pr.merged",
  "run.failed",
  "bot.trigger",
] as const;
export type PluginHook = (typeof PLUGIN_HOOKS)[number];

/** The hooks that let a plugin stop a push or merge, or add to what the agents are told: the install card names them apart. */
export const PLUGIN_GATE_HOOKS: readonly PluginHook[] = ["push.before", "merge.before", "turn.sending"];

/** An agent's call of a plugin's tool, or the engine asking a hook ([hook] set, [tool] empty), as queued in the inbox. */
export type PluginToolCall = {
  requestId: string;
  plugin: string;
  tool: string;
  hook?: string;
  arguments: Record<string, unknown>;
  context: { paneId?: string; teammateId?: string; role: string; workspaceDir?: string; harness?: string };
};

/** One of a workspace's repos as `cs.repos.list` gives it (client/src/main/plugins/repos.ts). */
export type WorkspaceRepo = {
  path: string;
  name: string;
  /** Added to the workspace, so a thread can work in it; a found one is not, yet. */
  added: boolean;
  git: boolean;
  /** The origin's URL, without credentials. */
  remote: string | null;
  defaultBranch: string | null;
  /** The branch checked out. */
  branch: string | null;
};

/** What a tool answers: `isError` marks a failure the agent should see as one. */
export type PluginToolResult = { text: string; isError?: boolean };

/** Lower-case words joined by single hyphens. */
export const PLUGIN_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{1,62}$/;
/** A theme's or backdrop's id, as theme_save and backdrop_save take it. */
const LOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const HOST = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const HOTKEY = /^(?:(?:mod|ctrl|alt|shift|meta)\+){1,4}(?:[a-z0-9,./;'[\]=`\\-]|f(?:[1-9]|1[0-9]|2[0-4])|arrowup|arrowdown|arrowleft|arrowright|enter|space|backspace|delete|home|end|pageup|pagedown)$/;

/** A path inside the plugin's folder: relative, no `..`, no backslash. */
export const insidePath = (path: string): boolean =>
  path.length > 0 && path.length < 256 && !path.startsWith("/") && !path.includes("\\") && !path.split("/").some((p) => p === ".." || p === "" || p === ".");

const str = (v: unknown, max = 200): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

function iconOk(icon: unknown): boolean {
  if (icon === undefined || str(icon, 64)) return true;
  if (!icon || typeof icon !== "object" || Array.isArray(icon)) return false;
  const keys = Object.keys(icon);
  return keys.length > 0 && keys.every((k) => ["lucide", "material", "phosphor"].includes(k) && str((icon as Record<string, unknown>)[k], 64));
}

const num = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 360;
const flags = (o: Record<string, unknown>) => ["accent", "fill"].every((k) => o[k] === undefined || typeof o[k] === "boolean");

function glyphOk(glyph: unknown): boolean {
  if (!glyph || typeof glyph !== "object" || Array.isArray(glyph)) return false;
  const g = glyph as Record<string, unknown>;
  const paths = g.paths ?? [];
  const circles = g.circles ?? [];
  if (g.rotate !== undefined && !num(g.rotate)) return false;
  if (!Array.isArray(paths) || !Array.isArray(circles) || paths.length + circles.length === 0 || paths.length > 8 || circles.length > 8) return false;
  return (
    (paths as Record<string, unknown>[]).every((p) => p && str(p.d, 2000) && /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/.test(p.d) && flags(p)) &&
    (circles as Record<string, unknown>[]).every((c) => c && num(c.cx) && num(c.cy) && num(c.r) && flags(c))
  );
}

/** Why [raw] is not a plugin's manifest, or null when it is one; [reserved] are tool names the app already has. */
export function manifestProblem(raw: unknown, reserved: readonly string[] = []): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "plugin.json is not a JSON object";
  const m = raw as Record<string, unknown>;
  if (m.format !== MANIFEST_FORMAT) return `plugin.json's format must be "${MANIFEST_FORMAT}"`;
  if (!str(m.id, 40) || !PLUGIN_ID.test(m.id)) return "the id must be lower-case words joined by hyphens, at most 40 characters";
  if (!str(m.name, 60)) return "the name is missing or longer than 60 characters";
  if (!str(m.version, 32)) return "the version is missing";
  if (m.description !== undefined && !str(m.description, 500)) return "the description is longer than 500 characters";
  if (!iconOk(m.icon)) return "the icon must be a Lucide name or { lucide, material, phosphor } names";
  if (m.enabledByDefault !== undefined && typeof m.enabledByDefault !== "boolean") return "enabledByDefault must be true or false";
  const mains = typeof m.main === "string" ? [m.main] : m.main;
  if (mains !== undefined && !(Array.isArray(mains) && mains.length > 0 && mains.length <= 40 && mains.every((f) => typeof f === "string" && insidePath(f))))
    return "main must be a path inside the plugin, or a list of them";
  const p = (m.permissions ?? {}) as Record<string, unknown>;
  if (typeof p !== "object" || Array.isArray(p)) return "permissions must be an object";
  if (p.hosts !== undefined && !(Array.isArray(p.hosts) && p.hosts.length <= 40 && p.hosts.every((h) => typeof h === "string" && HOST.test(h))))
    return "permissions.hosts must be host names such as api.example.com or *.example.com";
  if (p.threads !== undefined && p.threads !== "read" && p.threads !== "write") return 'permissions.threads must be "read" or "write"';
  for (const flag of ["secrets", "oauth", "git", "themes", "files"]) if (p[flag] !== undefined && typeof p[flag] !== "boolean") return `permissions.${flag} must be true or false`;
  if (p.data !== undefined && p.data !== "read") return 'permissions.data can only be "read"';
  const c = (m.contributes ?? {}) as Record<string, unknown>;
  if (typeof c !== "object" || Array.isArray(c)) return "contributes must be an object";
  const settings = c.settings ?? [];
  if (!Array.isArray(settings) || settings.length > 30) return "contributes.settings must be a list of at most 30";
  for (const s of settings as Record<string, unknown>[]) {
    if (!s || !str(s.key, 64) || !KEY.test(s.key) || !str(s.label, 80)) return "each setting needs a key and a label";
    if (!["text", "url", "secret", "boolean", "select"].includes(s.type as string)) return `setting ${s.key} has an unknown type`;
    if (s.type === "select" && !(Array.isArray(s.options) && s.options.every((o) => o && str(o.value, 100) && str(o.label, 100)))) return `setting ${s.key} needs options`;
  }
  // Pages, deck widgets and commands share one shape: an id, a title and an icon.
  for (const [key, max] of [
    ["pages", 8],
    ["deckWidgets", 8],
    ["commands", 30],
  ] as const) {
    const list = c[key] ?? [];
    if (!Array.isArray(list) || list.length > max) return `contributes.${key} must be a list of at most ${max}`;
    for (const item of list as Record<string, unknown>[]) {
      if (!item || !str(item.id, 40) || !PLUGIN_ID.test(item.id) || !str(item.title, 60)) return `each of contributes.${key} needs an id and a title`;
      if (!iconOk(item.icon)) return `${key} ${item.id} has a bad icon`;
      if (key === "pages" && item.glyph !== undefined && !glyphOk(item.glyph)) return `page ${item.id}'s glyph must be paths and circles on a 24 grid`;
    }
    if (new Set((list as { id: string }[]).map((x) => x.id)).size !== list.length) return `two of contributes.${key} share an id`;
  }
  const hotkeys = c.hotkeys ?? [];
  if (!Array.isArray(hotkeys) || hotkeys.length > 20) return "contributes.hotkeys must be a list of at most 20";
  for (const h of hotkeys as Record<string, unknown>[]) {
    if (!h || !str(h.id, 40) || !PLUGIN_ID.test(h.id) || !str(h.title, 60)) return "each of contributes.hotkeys needs an id and a title";
    if (typeof h.keys !== "string" || !HOTKEY.test(h.keys)) return `hotkey ${h.id} has a bad keys chord`;
  }
  if (new Set((hotkeys as { id: string }[]).map((x) => x.id)).size !== hotkeys.length) return "two of contributes.hotkeys share an id";
  for (const flag of ["threadBadges", "agentContext", "cards"]) if (c[flag] !== undefined && typeof c[flag] !== "boolean") return `contributes.${flag} must be true or false`;
  if (c.hooks !== undefined && !(Array.isArray(c.hooks) && c.hooks.every((h) => (PLUGIN_HOOKS as readonly unknown[]).includes(h))))
    return `contributes.hooks must list hooks from: ${PLUGIN_HOOKS.join(", ")}`;
  const tools = c.agentTools ?? [];
  if (!Array.isArray(tools) || tools.length > 20) return "contributes.agentTools must be a list of at most 20";
  for (const t of tools as Record<string, unknown>[]) {
    if (!t || !str(t.name, 63) || !TOOL_NAME.test(t.name)) return "each agent tool needs a snake_case name";
    if (reserved.includes(t.name)) return `the agent tool ${t.name} is one of CommandSlate's own`;
    if (!str(t.description, 4000)) return `agent tool ${t.name} needs a description`;
    if (!t.inputSchema || typeof t.inputSchema !== "object" || (t.inputSchema as Record<string, unknown>).type !== "object") return `agent tool ${t.name}'s inputSchema must be an object schema`;
    if (t.for !== undefined && !(Array.isArray(t.for) && t.for.every((f) => ["thread", "worker", "teammate"].includes(f)))) return `agent tool ${t.name}'s for is not thread, worker or teammate`;
    if (t.proposes !== undefined && !(typeof t.proposes === "string" && /^[a-z-]{1,32}$/.test(t.proposes))) return `agent tool ${t.name}'s proposes must be a lowercase word`;
  }
  if (new Set((tools as { name: string }[]).map((x) => x.name)).size !== tools.length) return "two agent tools share a name";
  for (const key of ["themes", "backdrops"] as const) {
    const ids = c[key] ?? [];
    if (!Array.isArray(ids) || ids.length > 40 || !ids.every((id) => typeof id === "string" && LOOK_ID.test(id) && id !== "off"))
      return `contributes.${key} must be a list of at most 40 ids: lowercase letters, digits and dashes`;
    if (new Set(ids).size !== ids.length) return `two of contributes.${key} share an id`;
  }
  return pointsProblem(c) ?? connectorsProblem(c.connectors);
}

const SLASH_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** Why a `when` is not one, or null. */
function whenProblem(when: unknown): string | null {
  if (!when || typeof when !== "object" || Array.isArray(when)) return "must be an object of target fields";
  const entries = Object.entries(when);
  if (entries.length === 0 || entries.length > 8) return "must match 1 to 8 fields";
  for (const [key, v] of entries) {
    if (!/^[a-z][A-Za-z]{0,31}$/.test(key)) return `has a bad field name ${key}`;
    const ok =
      (typeof v === "string" && v.length <= 200) ||
      typeof v === "boolean" ||
      (typeof v === "number" && Number.isFinite(v)) ||
      (Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every((x) => typeof x === "string" && x.length <= 200));
    if (!ok) return `field ${key} must be a string, number, boolean or list of strings`;
  }
  return null;
}

const placesOk = (where: unknown, places: readonly string[], required: boolean): boolean =>
  where === undefined ? !required : Array.isArray(where) && where.length > 0 && where.every((w) => places.includes(w as string)) && new Set(where).size === where.length;

/** The extension points that hang on the app's own controls: menus, row actions, composer buttons and slash commands. */
function pointsProblem(c: Record<string, unknown>): string | null {
  const L = CONTRIBUTION_LIMITS;
  const listOf = (key: keyof typeof L): Record<string, unknown>[] | string => {
    const list = c[key] ?? [];
    return Array.isArray(list) && list.length <= L[key] ? (list as Record<string, unknown>[]) : `contributes.${key} must be a list of at most ${L[key]}`;
  };
  const ids = (key: string, list: Record<string, unknown>[], field = "id") =>
    new Set(list.map((x) => x[field])).size === list.length ? null : `two of contributes.${key} share ${field === "id" ? "an id" : `a ${field}`}`;
  const shaped = (key: string, item: Record<string, unknown>, iconRequired: boolean): string | null => {
    if (!item || typeof item !== "object" || !str(item.id, 40) || !PLUGIN_ID.test(item.id) || !str(item.title, 60)) return `each of contributes.${key} needs an id and a title`;
    if (iconRequired && item.icon === undefined) return `${key} ${item.id} needs an icon`;
    if (!iconOk(item.icon)) return `${key} ${item.id} has a bad icon`;
    return null;
  };

  const menus = listOf("menus");
  if (typeof menus === "string") return menus;
  for (const m of menus) {
    const bad = shaped("menus", m, false);
    if (bad) return bad;
    if (!placesOk(m.where, MENU_PLACES, true)) return `menu ${m.id}'s where must list places from: ${MENU_PLACES.join(", ")}`;
    const when = m.when === undefined ? null : whenProblem(m.when);
    if (when) return `menu ${m.id}'s when ${when}`;
  }
  const rows = listOf("rowActions");
  if (typeof rows === "string") return rows;
  for (const r of rows) {
    const bad = shaped("rowActions", r, true);
    if (bad) return bad;
  }
  const buttons = listOf("composer");
  if (typeof buttons === "string") return buttons;
  for (const b of buttons) {
    const bad = shaped("composer", b, true);
    if (bad) return bad;
    if (!placesOk(b.where, COMPOSER_PLACES, false)) return `composer ${b.id}'s where must list thread or teammate`;
  }
  const slash = listOf("slashCommands");
  if (typeof slash === "string") return slash;
  for (const s of slash) {
    if (!s || typeof s !== "object" || !str(s.name, 32) || !SLASH_NAME.test(s.name)) return "each slash command needs a name: lower-case words joined by hyphens, at most 32 characters";
    if (RESERVED_SLASH_NAMES.includes(s.name)) return `the slash command /${s.name} is one of CommandSlate's or a CLI's own`;
    if (!str(s.description, 120)) return `slash command /${s.name} needs a description of at most 120 characters`;
    if (s.args !== undefined && !str(s.args, 60)) return `slash command /${s.name}'s args is a hint of at most 60 characters`;
    if (!placesOk(s.where, COMPOSER_PLACES, false)) return `slash command /${s.name}'s where must list thread or teammate`;
  }
  return ids("menus", menus) ?? ids("rowActions", rows) ?? ids("composer", buttons) ?? ids("slashCommands", slash, "name");
}

/** The plugin's logic scripts in run order; [has] says whether the default `main.js` is there. */
export const mainScripts = (manifest: PluginManifest, has: (path: string) => boolean): string[] =>
  manifest.main === undefined ? (has("main.js") ? ["main.js"] : []) : typeof manifest.main === "string" ? [manifest.main] : manifest.main;

/** Whether [host] is one the manifest lets a plugin reach. */
export function hostAllowed(manifest: PluginManifest, host: string): boolean {
  const h = host.toLowerCase();
  return (manifest.permissions?.hosts ?? []).some((rule) => (rule.startsWith("*.") ? h.endsWith(rule.slice(1)) && h.length > rule.length - 1 : h === rule));
}
