// What a paired phone may ask, and the engine request each ask becomes.
//
// An allow-list: a verb not named here is refused, and so is a field its verb
// does not list, so nothing can ride along on an allowed ask (a standing
// "always allow", a file's path, a model or access level). The engine request
// is then built from the checked values alone; no object a phone sent is ever
// passed on.
import type { RequestBody } from "../../shared/bridge.ts";
import { isPhoneTermKey, PHONE_GIT_OPS, PHONE_LOCAL, PHONE_PREFS, PHONE_SNOOZE_HOURS, phoneFace, type PhoneAct, type PhoneGitOp, type PhonePref, type PhoneVerb, type PhoneWhenSet } from "../../shared/phone.ts";
import { nameFromLink } from "../../shared/newProject.ts";
import { MAX_PHOTO, MAX_PHOTOS } from "./photos.ts";

/** A reply this long is a paste gone wrong. */
export const MAX_REPLY = 100_000;
const MAX_ID = 300;
const MAX_PICKS = 50;
/** The engine's own cap on the threads one message refers to. */
const MAX_REFS = 8;
/** A picture's bytes as base64 text. */
export const MAX_PHOTO_TEXT = Math.ceil(MAX_PHOTO / 3) * 4;
/** A model or reasoning level as an agent's CLI names one: a plain token, never a flag or a path. */
const setting = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:\[\]@-]{0,99}$/.test(v);
const MAX_REPOS = 20;
const photoId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
/** A computer as the list names one: this one, or a paired one's digest. */
const computerId = (v: unknown): v is string => v === PHONE_LOCAL || photoId(v);
/** A new thread is titled from its first line, this much of it, until its agent names it. */
const MAX_TITLE = 80;
/** A title the operator types. */
const MAX_NAME = 200;
/** A project's name, which its folder is named from. */
const MAX_PROJECT_NAME = 80;
/** How many turns one page of a chat holds. */
export const PAGE_TURNS = 8;

const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_ID;
/** The most a phone types into a terminal in one go. */
export const MAX_TERM_TEXT = 4000;
/** The most text a phone saves into one file. */
export const MAX_FILE_TEXT = 512 * 1024;
/** A path that stays inside a checkout: relative, `/` between its parts, no `.`, `..` or `.git`. */
export const inside = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= 1024 && !/[\\\0:]/.test(v) && !v.startsWith("/") && v.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const words = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_REPLY;

/**
 * Commands a phone never sends, whatever the chat offers: each changes the
 * agent's model, access, settings, account, tools or memory, or ends its
 * conversation, which this file keeps on the computer.
 */
const KEPT_COMMANDS = new Set([
  "permissions", "allowed-tools", "model", "effort", "fast", "config", "settings", "login", "logout", "add-dir", "mcp", "hooks", "agents", "memory", "plugin", "plugins",
  "sandbox", "bypass", "privacy-settings", "output-style", "statusline", "terminal-setup", "install-github-app", "install-slack-app", "ide", "vim", "upgrade", "migrate-installer",
  "clear", "reset", "new", "exit", "quit", "resume", "rewind", "init", "doctor", "bug", "feedback", "release-notes", "goal", "approvals", "apps",
]);

/** The command [text] starts with, lowercased and without its slash; null when it starts with none. */
export function slashOf(text: string): string | null {
  const found = /^\/([^\s/]+)/.exec(text.trim());
  return found ? found[1]!.toLowerCase() : null;
}

/** Whether a phone may send the command [name]; the chat must also offer it, which the feed checks. */
export const sendable = (name: string): boolean => /^[a-z0-9][a-z0-9:_.-]{0,80}$/.test(name) && !KEPT_COMMANDS.has(name) && !KEPT_COMMANDS.has(name.split(":").pop()!);

/** What [text] says to an agent, or null: nothing, or a slash command, which is the agent CLI's own to run, and some change its model, settings or permissions. */
function said(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === "" || trimmed.startsWith("/") ? null : trimmed;
}

/** As [said], but with a command a phone may send let through. */
function saidOrCommand(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return said(text);
  const name = slashOf(trimmed);
  return name !== null && sendable(name) ? trimmed : null;
}

const MAX_LINK = 500;
/** A host's own name, with a port when it has one: never a flag. */
const HOST = "[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?";
const REPO_PATH = "[A-Za-z0-9._~%+-]+(?:/[A-Za-z0-9._~%+-]+)*";
const LINKS = [new RegExp(`^https://${HOST}(?::\\d{1,5})?/${REPO_PATH}$`), new RegExp(`^ssh://(?:[A-Za-z0-9_][A-Za-z0-9._-]*@)?${HOST}(?::\\d{1,5})?/${REPO_PATH}$`), new RegExp(`^[A-Za-z0-9_][A-Za-z0-9._-]*@${HOST}:${REPO_PATH}$`)];

/**
 * A link a phone may have cloned, tidied, or null: `https://`, `ssh://` or
 * `git@host:owner/repo`. Never a path or file on this computer, a helper that
 * runs a command (`ext::`), a flag, or a password or token in the link. The
 * engine's own check is looser: it takes http, git and a password.
 */
export function repoLink(v: unknown): string | null {
  if (typeof v !== "string" || v.length > MAX_LINK) return null;
  const link = v.trim().replace(/\/+$/, "").replace(/^(https|ssh):/i, (scheme) => scheme.toLowerCase());
  if (!LINKS.some((shape) => shape.test(link))) return null;
  const parts = link.slice(link.indexOf(":") + 1).split("/");
  if (parts.some((part) => part.startsWith("-") || part === "." || part === "..")) return null;
  // Its folder's name, as git takes it from the link.
  return /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(nameFromLink(link)) && !nameFromLink(link).endsWith(".") ? link : null;
}

/** What to tell a phone of an ask [phoneAct] turned down, where the operator typed what was wrong. */
export function whyNot(body: unknown): string | undefined {
  const { verb, clone } = (typeof body === "object" && body !== null ? body : {}) as Fields;
  return verb === "projectNew" && clone !== undefined && repoLink(clone) === null ? "that link cannot be cloned from a phone: use https://, ssh:// or git@host:owner/repo, with no password or token in it" : undefined;
}

type Fields = Record<string, unknown>;

/** Each verb's fields beside `verb`, and the act they make: null when a value is not one it takes. */
const VERBS: Record<PhoneVerb, { fields: readonly string[]; act: (f: Fields) => PhoneAct | null }> = {
  // The link is the one address a phone may give (`repoLink`). Where the project goes on disk is the server's to pick.
  projectNew: {
    fields: ["name", "text", "clone", "environment", "agent", "model", "effort", "boost"],
    act: ({ name, text, clone, environment, agent, model, effort, boost }) => {
      const called = typeof name === "string" && name.length <= MAX_NAME && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name) ? name.trim() : "";
      if (called === "" || called.length > MAX_PROJECT_NAME || (text === undefined) === (clone === undefined)) return null;
      if (environment !== undefined && !computerId(environment)) return null;
      const place = environment === undefined || environment === PHONE_LOCAL ? {} : { environment };
      if (clone !== undefined) {
        const link = repoLink(clone);
        return link === null || [agent, model, effort, boost].some((one) => one !== undefined) ? null : { verb: "projectNew", name: called, clone: link, ...place };
      }
      const saying = words(text) ? said(text) : null;
      if (saying === null || (agent !== undefined && !id(agent)) || (boost !== undefined && boost !== true)) return null;
      if ((model !== undefined || effort !== undefined || boost !== undefined) && agent === undefined) return null;
      if ((model !== undefined && !setting(model)) || (effort !== undefined && !setting(effort))) return null;
      return { verb: "projectNew", name: called, text: saying, ...(agent === undefined ? {} : { agent }), ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }), ...(boost ? { boost: true as const } : {}), ...place };
    },
  },
  movePlan: { fields: ["thread"], act: ({ thread }) => (id(thread) ? { verb: "movePlan", thread } : null) },
  // Where to, by the id a phone was given: no address, folder, branch or remote, and the push still waits on its card.
  moveThread: {
    fields: ["thread", "environment", "when"],
    act: ({ thread, environment, when }) => (id(thread) && computerId(environment) && (when === undefined || when === "stop" || when === "wait") ? { verb: "moveThread", thread, environment, ...(when ? { when } : {}) } : null),
  },
  moveCancel: { fields: ["thread"], act: ({ thread }) => (id(thread) ? { verb: "moveCancel", thread } : null) },
  earlier: {
    fields: ["thread", "before"],
    act: ({ thread, before }) => (id(thread) && id(before) ? { verb: "earlier", thread, before } : null),
  },
  reply: {
    fields: ["thread", "text", "research", "diagram", "refs", "photos"],
    act: ({ thread, text, research, diagram, refs, photos }) => {
      const saying = id(thread) && words(text) ? saidOrCommand(text) : null;
      if (saying === null) return null;
      if ((research !== undefined && research !== true) || (diagram !== undefined && diagram !== true)) return null;
      if (refs !== undefined && (!Array.isArray(refs) || refs.length === 0 || refs.length > MAX_REFS || !refs.every(id) || new Set(refs).size !== refs.length)) return null;
      if (photos !== undefined && (!Array.isArray(photos) || photos.length === 0 || photos.length > MAX_PHOTOS || !photos.every(photoId) || new Set(photos).size !== photos.length)) return null;
      return { verb: "reply", thread: thread as string, text: saying, ...(research ? { research } : {}), ...(diagram ? { diagram } : {}), ...(refs ? { refs: [...(refs as string[])] } : {}), ...(photos ? { photos: [...(photos as string[])] } : {}) };
    },
  },
  photo: {
    fields: ["data"],
    act: ({ data }) => (typeof data === "string" && data.length > 0 && data.length <= MAX_PHOTO_TEXT && /^[A-Za-z0-9+/]+={0,2}$/.test(data) ? { verb: "photo", data } : null),
  },
  unqueue: {
    fields: ["thread", "queued"],
    act: ({ thread, queued }) => (id(thread) && id(queued) ? { verb: "unqueue", thread, queued } : null),
  },
  sendNow: {
    fields: ["thread", "queued"],
    act: ({ thread, queued }) => (id(thread) && id(queued) ? { verb: "sendNow", thread, queued } : null),
  },
  stopTurn: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "stopTurn", thread } : null),
  },
  answer: {
    fields: ["thread", "requestId", "dismissed", "selected", "freeText"],
    act: ({ thread, requestId, dismissed, selected, freeText }) => {
      if (!id(thread) || !id(requestId)) return null;
      if (dismissed !== undefined) return dismissed === true && selected === undefined && freeText === undefined ? { verb: "answer", thread, requestId, dismissed } : null;
      const picks = selected ?? [];
      if (!Array.isArray(picks) || picks.length > MAX_PICKS || !picks.every(words)) return null;
      if (freeText !== undefined && !words(freeText)) return null;
      const own = freeText?.trim();
      if (picks.length === 0 && !own) return null;
      return { verb: "answer", thread, requestId, selected: [...picks], ...(own ? { freeText: own } : {}) };
    },
  },
  approve: {
    fields: ["thread", "requestId", "allow"],
    act: ({ thread, requestId, allow }) => (id(thread) && id(requestId) && typeof allow === "boolean" ? { verb: "approve", thread, requestId, allow } : null),
  },
  // Where, what and which agent: the model, access, repos and folders stay the computer's defaults.
  start: {
    fields: ["project", "text", "agent", "model", "effort", "boost", "repos", "local", "research", "diagram", "photos", "environment"],
    act: ({ project, text, agent, model, effort, boost, repos, local, research, diagram, photos, environment }) => {
      const saying = id(project) && words(text) ? said(text) : null;
      if (saying === null || (agent !== undefined && !id(agent))) return null;
      if (environment !== undefined && !computerId(environment)) return null;
      // A model is one of a named agent's own.
      if ((model !== undefined || effort !== undefined || boost !== undefined) && agent === undefined) return null;
      if ((model !== undefined && !setting(model)) || (effort !== undefined && !setting(effort))) return null;
      if (repos !== undefined && (!Array.isArray(repos) || repos.length === 0 || repos.length > MAX_REPOS || !repos.every(photoId) || new Set(repos).size !== repos.length)) return null;
      if ([local, research, diagram, boost].some((flag) => flag !== undefined && flag !== true) || (local && !repos)) return null;
      if (photos !== undefined && (!Array.isArray(photos) || photos.length === 0 || photos.length > MAX_PHOTOS || !photos.every(photoId) || new Set(photos).size !== photos.length)) return null;
      return {
        verb: "start",
        project: project as string,
        text: saying,
        ...(agent === undefined ? {} : { agent }),
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(boost ? { boost: true as const } : {}),
        ...(repos ? { repos: [...(repos as string[])] } : {}),
        ...(local ? { local: true as const } : {}),
        ...(research ? { research: true as const } : {}),
        ...(diagram ? { diagram: true as const } : {}),
        ...(photos ? { photos: [...(photos as string[])] } : {}),
        // Named this computer, or none: the same start.
        ...(environment === undefined || environment === PHONE_LOCAL ? {} : { environment }),
      };
    },
  },
  tuning: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "tuning", thread } : null),
  },
  tune: {
    fields: ["thread", "agent", "model", "effort", "boost"],
    act: ({ thread, agent, model, effort, boost }) => {
      if (!id(thread) || (agent === undefined && model === undefined && effort === undefined && boost === undefined)) return null;
      if (agent !== undefined && !id(agent)) return null;
      if (boost !== undefined && typeof boost !== "boolean") return null;
      if ((model !== undefined && !setting(model)) || (effort !== undefined && !setting(effort))) return null;
      return { verb: "tune", thread, ...(agent === undefined ? {} : { agent }), ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }), ...(boost === undefined ? {} : { boost }) };
    },
  },
  rename: {
    fields: ["thread", "title"],
    act: ({ thread, title }) => {
      const named = id(thread) && typeof title === "string" && title.length <= MAX_NAME ? title.trim() : "";
      return named === "" ? null : { verb: "rename", thread: thread as string, title: named };
    },
  },
  archive: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "archive", thread } : null),
  },
  // Reads only, and of the thread's own turns: no path, file or folder is the phone's to name.
  changes: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "changes", thread } : null),
  },
  // The one ask that lets work leave a thread, and only as a yes or no to the card the engine itself
  // put up: a phone names no branch, repo, remote or command, and cannot start a push or a merge.
  confirm: {
    fields: ["confirm", "approve"],
    act: ({ confirm, approve }) => (id(confirm) && typeof approve === "boolean" ? { verb: "confirm", confirm, approve } : null),
  },
  // Git in a thread's own checkouts, named by the repo's digest: never a path, a branch, a remote or a file.
  git: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "git", thread } : null),
  },
  gitDo: {
    fields: ["thread", "repo", "op", "message"],
    act: ({ thread, repo, op, message }) => {
      if (!id(thread) || !id(repo) || typeof op !== "string" || !(PHONE_GIT_OPS as readonly string[]).includes(op)) return null;
      const words = typeof message === "string" ? message.trim() : "";
      // A commit has its message, and nothing else takes one.
      if ((op === "commit") !== words.length > 0 || words.length > 2000 || (message !== undefined && typeof message !== "string")) return null;
      return { verb: "gitDo", thread, repo, op: op as PhoneGitOp, ...(words ? { message: words } : {}) };
    },
  },
  mergeBase: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "mergeBase", thread } : null),
  },
  repos: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "repos", thread } : null),
  },
  repoSet: {
    fields: ["thread", "repo", "on"],
    act: ({ thread, repo, on }) => (id(thread) && id(repo) && typeof on === "boolean" ? { verb: "repoSet", thread, repo, on } : null),
  },
  prs: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "prs", thread } : null),
  },
  sides: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "sides", thread } : null),
  },
  // A side question is words alone: no attachment, command or reference rides on it.
  sideAsk: {
    fields: ["thread", "text", "side"],
    act: ({ thread, text, side }) => {
      const asked = words(text) ? text.trim() : "";
      return id(thread) && asked && (side === undefined || id(side)) ? { verb: "sideAsk", thread, text: asked, ...(side ? { side } : {}) } : null;
    },
  },
  // A terminal is one the thread already has, named by a digest: a phone opens none, and names
  // no command, folder or shell to start. What it types there is the operator's own typing.
  terms: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "terms", thread } : null),
  },
  // One named setting and a plain value: which setting and which values is `PHONE_PREFS`'s to say.
  prefs: {
    fields: ["thread"],
    act: ({ thread }) => (thread === undefined ? { verb: "prefs" } : id(thread) ? { verb: "prefs", thread } : null),
  },
  prefSet: {
    fields: ["pref", "value", "thread"],
    act: ({ pref, value, thread }) => {
      if (typeof pref !== "string" || !Object.hasOwn(PHONE_PREFS, pref)) return null;
      const rule = PHONE_PREFS[pref as PhonePref];
      const fits = value === null ? rule.of === "space" : rule.values === "bool" ? typeof value === "boolean" : rule.values === "agent" ? id(value) : typeof value === "string" && (rule.values as readonly string[]).includes(value);
      if (!fits || (rule.of === "space" ? !id(thread) : thread !== undefined)) return null;
      return { verb: "prefSet", pref: pref as PhonePref, value: value as string | boolean | null, ...(thread ? { thread: thread as string } : {}) };
    },
  },
  snooze: { fields: ["thread", "hours"], act: ({ thread, hours }) => (id(thread) && (PHONE_SNOOZE_HOURS as readonly unknown[]).includes(hours) ? { verb: "snooze", thread, hours: hours as number } : null) },
  tidy: { fields: ["thread", "tidied"], act: ({ thread, tidied }) => (id(thread) && typeof tidied === "boolean" ? { verb: "tidy", thread, tidied } : null) },
  groups: { fields: ["thread"], act: ({ thread }) => (id(thread) ? { verb: "groups", thread } : null) },
  group: { fields: ["thread", "group"], act: ({ thread, group }) => (id(thread) && (group === undefined || id(group)) ? { verb: "group", thread, ...(group === undefined ? {} : { group }) } : null) },
  insights: { fields: [], act: () => ({ verb: "insights" }) },
  team: { fields: [], act: () => ({ verb: "team" }) },
  mateForm: { fields: ["mate"], act: ({ mate }) => (mate === undefined ? { verb: "mateForm" } : id(mate) ? { verb: "mateForm", mate } : null) },
  mateRemove: { fields: ["mate"], act: ({ mate }) => (id(mate) ? { verb: "mateRemove", mate } : null) },
  mateSave: {
    fields: ["mate", "project", "name", "role", "job", "hue", "agent", "face", "mayDo", "style", "threadStart"],
    act: ({ mate, project, name, role, job, hue, agent, face, mayDo, style, threadStart }) => {
      if (threadStart !== undefined && threadStart !== "propose" && threadStart !== "auto") return null;
      if ((mayDo !== undefined && (typeof mayDo !== "string" || mayDo.length > 4000)) || (style !== undefined && (typeof style !== "string" || style.length > 4000))) return null;
      // One it names, or a new one in a project it names: never both.
      if ((mate === undefined) === (project === undefined) || (mate !== undefined && !id(mate)) || (project !== undefined && !id(project))) return null;
      if (typeof name !== "string" || name.trim() === "" || name.length > 80 || !id(agent)) return null;
      if (role !== undefined && (typeof role !== "string" || !/^[a-zA-Z0-9_-]{1,40}$/.test(role))) return null;
      if (job !== undefined && (typeof job !== "string" || job.length > 4000)) return null;
      if (typeof hue !== "number" || !Number.isInteger(hue) || hue < 0 || hue > 7) return null;
      const look = phoneFace(face);
      if (!look) return null;
      return { verb: "mateSave", ...(mate === undefined ? { project: project as string } : { mate }), name: name.trim(), ...(role === undefined ? {} : { role }), ...(job === undefined ? {} : { job }), ...(mayDo === undefined ? {} : { mayDo: (mayDo as string).trim() }), ...(style === undefined ? {} : { style: (style as string).trim() }), ...(threadStart === undefined ? {} : { threadStart }), hue, agent, face: look };
    },
  },
  mate: { fields: ["mate"], act: ({ mate }) => (id(mate) ? { verb: "mate", mate } : null) },
  mateStop: { fields: ["mate"], act: ({ mate }) => (id(mate) ? { verb: "mateStop", mate } : null) },
  // Words alone: a teammate's own rails (read-only, no push) are the engine's and stay as they are.
  mateSay: {
    fields: ["mate", "text", "photos", "refs"],
    act: ({ mate, text, photos, refs }) => {
      if (refs !== undefined && (!Array.isArray(refs) || refs.length === 0 || refs.length > MAX_REFS || !refs.every(id) || new Set(refs).size !== refs.length)) return null;
      const said = id(mate) && typeof text === "string" && text.length <= MAX_REPLY ? text.trim() : "";
      if (photos !== undefined && (!Array.isArray(photos) || photos.length === 0 || photos.length > MAX_PHOTOS || !photos.every(photoId) || new Set(photos).size !== photos.length)) return null;
      return said === "" ? null : { verb: "mateSay", mate: mate as string, text: said, ...(photos ? { photos: [...(photos as string[])] } : {}), ...(refs ? { refs: [...(refs as string[])] } : {}) };
    },
  },
  mateTune: {
    fields: ["mate", "agent", "model", "effort"],
    act: ({ mate, agent, model, effort }) => {
      if (!id(mate) || (agent === undefined && model === undefined && effort === undefined)) return null;
      if ((agent !== undefined && !setting(agent)) || (model !== undefined && !setting(model)) || (effort !== undefined && !setting(effort))) return null;
      return { verb: "mateTune", mate, ...(agent === undefined ? {} : { agent }), ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
    },
  },
  mateClear: { fields: ["mate"], act: ({ mate }) => (id(mate) ? { verb: "mateClear", mate } : null) },
  mateAccess: { fields: ["mate", "access"], act: ({ mate, access }) => (id(mate) && (access === "ask" || access === "full") ? { verb: "mateAccess", mate, access } : null) },
  // A name, a prompt and one of the shapes of phoneWhen: never a watched path, a mod's trigger or a webhook, which stay the computer's.
  mateAutoSave: {
    fields: ["mate", "automation", "name", "prompt", "when"],
    act: ({ mate, automation, name, prompt, when }) => {
      if (!id(mate) || (automation !== undefined && !id(automation))) return null;
      if (typeof name !== "string" || name.trim() === "" || name.length > 120 || typeof prompt !== "string" || prompt.trim() === "" || prompt.length > 20_000) return null;
      const shaped = when === undefined ? undefined : phoneWhen(when);
      if (shaped === null || (shaped === undefined && automation === undefined)) return null;
      return { verb: "mateAutoSave", mate, ...(automation === undefined ? {} : { automation }), name: name.trim(), prompt: prompt.trim(), ...(shaped ? { when: shaped } : {}) };
    },
  },
  mateAutoRemove: { fields: ["mate", "automation"], act: ({ mate, automation }) => (id(mate) && id(automation) ? { verb: "mateAutoRemove", mate, automation } : null) },
  mateShown: { fields: ["mate", "message"], act: ({ mate, message }) => (id(mate) && id(message) ? { verb: "mateShown", mate, message } : null) },
  mateAccounts: { fields: ["mate"], act: ({ mate }) => (id(mate) ? { verb: "mateAccounts", mate } : null) },
  // As a thread's: an account by the digest the list gave, and the chat alone moves.
  mateAccount: { fields: ["mate", "agent", "slot"], act: ({ mate, agent, slot }) => (id(mate) && setting(agent) && photoId(slot) ? { verb: "mateAccount", mate, agent, slot } : null) },
  mateHome: { fields: ["mate"], act: ({ mate }) => (id(mate) ? { verb: "mateHome", mate } : null) },
  // One of pause, resume or run now, on an automation by its id: its name, prompt and schedule are never a phone's to write.
  mateAuto: {
    fields: ["mate", "automation", "paused", "run"],
    act: ({ mate, automation, paused, run }) => {
      if (!id(mate) || !id(automation) || (paused === undefined) === (run === undefined)) return null;
      if (run !== undefined) return run === true ? { verb: "mateAuto", mate, automation, run } : null;
      return typeof paused === "boolean" ? { verb: "mateAuto", mate, automation, paused } : null;
    },
  },
  mateMemory: { fields: ["mate"], act: ({ mate }) => (id(mate) ? { verb: "mateMemory", mate } : null) },
  mateMemorySave: {
    fields: ["mate", "text", "undo"],
    act: ({ mate, text, undo }) => {
      if (!id(mate) || (text === undefined) === (undo === undefined)) return null;
      if (undo !== undefined) return undo === true ? { verb: "mateMemorySave", mate, undo } : null;
      return typeof text === "string" && text.length <= MAX_REPLY ? { verb: "mateMemorySave", mate, text } : null;
    },
  },
  mateRefused: { fields: ["mate", "refused", "allow"], act: ({ mate, refused, allow }) => (id(mate) && id(refused) && (allow === undefined || allow === true) ? { verb: "mateRefused", mate, refused, ...(allow ? { allow } : {}) } : null) },
  // A yes or a no alone: "always allow" is never a phone's.
  mateApprove: { fields: ["mate", "requestId", "allow"], act: ({ mate, requestId, allow }) => (id(mate) && id(requestId) && typeof allow === "boolean" ? { verb: "mateApprove", mate, requestId, allow } : null) },
  // The repo and branch stay the proposal's own: a phone changes the words alone.
  mateProposal: {
    fields: ["mate", "proposal", "start", "title", "brief"],
    act: ({ mate, proposal, start, title, brief }) => {
      if (!id(mate) || !id(proposal) || typeof start !== "boolean") return null;
      if (title !== undefined && (!start || typeof title !== "string" || title.trim() === "" || title.length > MAX_TITLE)) return null;
      if (brief !== undefined && (!start || typeof brief !== "string" || brief.trim() === "" || brief.length > MAX_REPLY)) return null;
      return { verb: "mateProposal", mate, proposal, start, ...(title === undefined ? {} : { title: (title as string).trim() }), ...(brief === undefined ? {} : { brief: (brief as string).trim() }) };
    },
  },
  accounts: { fields: ["thread"], act: ({ thread }) => (id(thread) ? { verb: "accounts", thread } : null) },
  // An account is named by the digest the list gave: a phone never adds one, signs one in or out, renames or removes one.
  account: {
    fields: ["thread", "agent", "slot", "all"],
    act: ({ thread, agent, slot, all }) => (id(thread) && setting(agent) && photoId(slot) && (all === undefined || all === true) ? { verb: "account", thread, agent, slot, ...(all ? { all } : {}) } : null),
  },
  stash: { fields: [], act: () => ({ verb: "stash" }) },
  // Words alone: a stashed prompt from a phone names no file, folder or thread.
  stashKeep: {
    fields: ["text"],
    act: ({ text }) => {
      const kept = typeof text === "string" && text.length <= MAX_REPLY ? text.trim() : "";
      return kept === "" ? null : { verb: "stashKeep", text: kept };
    },
  },
  stashDrop: { fields: ["stash"], act: ({ stash }) => (photoId(stash) ? { verb: "stashDrop", stash } : null) },
  archived: { fields: [], act: () => ({ verb: "archived" }) },
  restore: { fields: ["thread"], act: ({ thread }) => (id(thread) ? { verb: "restore", thread } : null) },
  pin: { fields: ["thread", "pinned"], act: ({ thread, pinned }) => (id(thread) && typeof pinned === "boolean" ? { verb: "pin", thread, pinned } : null) },
  search: {
    fields: ["text"],
    act: ({ text }) => {
      const asked = typeof text === "string" && text.length <= MAX_NAME ? text.trim() : "";
      return asked.length < 2 ? null : { verb: "search", text: asked };
    },
  },
  usage: { fields: [], act: () => ({ verb: "usage" }) },
  retitle: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "retitle", thread } : null),
  },
  // The shell and where it starts are this computer's to choose.
  termOpen: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "termOpen", thread } : null),
  },
  termEnd: {
    fields: ["thread", "term"],
    act: ({ thread, term }) => (id(thread) && id(term) ? { verb: "termEnd", thread, term } : null),
  },
  term: {
    fields: ["thread", "term"],
    act: ({ thread, term }) => (id(thread) && id(term) ? { verb: "term", thread, term } : null),
  },
  termType: {
    fields: ["thread", "term", "text", "key"],
    act: ({ thread, term, text, key }) => {
      if (!id(thread) || !id(term)) return null;
      if (text !== undefined && (typeof text !== "string" || text.length === 0 || text.length > MAX_TERM_TEXT)) return null;
      if (key !== undefined && !isPhoneTermKey(key)) return null;
      if (text === undefined && key === undefined) return null;
      return { verb: "termType", thread, term, ...(text !== undefined ? { text } : {}), ...(key !== undefined ? { key } : {}) };
    },
  },
  checks: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "checks", thread } : null),
  },
  // A thread's own files, by a path inside one of its checkouts: relative, with no `..`, and never
  // git's own store. The disk is checked again where the file is opened (`checkoutText.ts`).
  files: {
    fields: ["thread", "repo", "path"],
    act: ({ thread, repo, path }) => (id(thread) && id(repo) && (path === undefined || path === "" || inside(path)) ? { verb: "files", thread, repo, ...(path ? { path } : {}) } : null),
  },
  file: {
    fields: ["thread", "repo", "path"],
    act: ({ thread, repo, path }) => (id(thread) && id(repo) && inside(path) ? { verb: "file", thread, repo, path } : null),
  },
  fileSave: {
    fields: ["thread", "repo", "path", "text", "version"],
    act: ({ thread, repo, path, text, version }) => (id(thread) && id(repo) && inside(path) && typeof text === "string" && text.length <= MAX_FILE_TEXT && id(version) ? { verb: "fileSave", thread, repo, path, text, version } : null),
  },
  // A web app a thread's own run serves, named by that run: never an address or a port.
  runs: {
    fields: ["thread"],
    act: ({ thread }) => (id(thread) ? { verb: "runs", thread } : null),
  },
  preview: {
    fields: ["thread", "run"],
    act: ({ thread, run }) => (id(thread) && id(run) ? { verb: "preview", thread, run } : null),
  },
  // A read of a file the agent itself showed, named by the message it came on: never by a path.
  shown: {
    fields: ["thread", "message"],
    act: ({ thread, message }) => (id(thread) && id(message) ? { verb: "shown", thread, message } : null),
  },
  diff: {
    fields: ["thread", "turn", "repo"],
    act: ({ thread, turn, repo }) => (id(thread) && id(turn) && id(repo) ? { verb: "diff", thread, turn, repo } : null),
  },
};

/** The act [body] asks for, rebuilt from its checked fields; null for anything a phone may not ask. */
export function phoneAct(body: unknown): PhoneAct | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { verb, ...fields } = body as Fields;
  if (typeof verb !== "string" || !Object.hasOwn(VERBS, verb)) return null;
  const rule = VERBS[verb as PhoneVerb];
  if (Object.keys(fields).some((name) => !rule.fields.includes(name))) return null;
  return rule.act(fields);
}

/**
 * The engine request that makes the thread a `start` asks for, in
 * [workspaceDir]. [folders]: the repos it works in, as the server found each
 * among the project's own; with none it is a plain chat on no repo.
 * [setsUp]: the first thread of a new project, which makes its repos itself.
 */
export function createRequest(act: Extract<PhoneAct, { verb: "start" }>, workspaceDir: string, folders: string[] = [], setsUp = false): RequestBody {
  const line = act.text.split("\n", 1)[0]!.trim();
  const where = folders.length === 0 ? {} : act.local ? { folders } : { repos: folders };
  return { type: "createThread", workspaceDir, title: line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line, provisionalTitle: true, ...(act.agent ? { provider: act.agent } : {}), ...where, ...(setsUp ? { coordinator: true, newSpace: true } : {}) };
}

/** When an automation runs, rebuilt from the fields a phone may set, or null. */
export function phoneWhen(v: unknown): PhoneWhenSet | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const { every, at, day, cron, on, ...rest } = v as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (on !== undefined) return every === undefined && at === undefined && day === undefined && cron === undefined && (on === "thread.finished" || on === "thread.blocked" || on === "check.failed") ? { on } : null;
  if (cron !== undefined) return every === undefined && at === undefined && day === undefined && typeof cron === "string" && cron.length <= 100 && /^[0-9*\/,\-A-Za-z ]+$/.test(cron) && cron.trim().split(/\s+/).length === 5 ? { cron: cron.trim() } : null;
  if (typeof at !== "string") return null;
  if (every === "hourly") return day === undefined && /^:[0-5]\d$/.test(at) ? { every, at } : null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return null;
  if (every === "daily" || every === "weekdays") return day === undefined ? { every, at } : null;
  if (every === "weekly") return typeof day === "string" && /^(mon|tue|wed|thu|fri|sat|sun)$/.test(day) ? { every, day, at } : null;
  return null;
}

/** A new thread's first message. */
export function firstTurn(act: Extract<PhoneAct, { verb: "start" }>, workspaceDir: string, threadId: string, files: string[] = []): Extract<RequestBody, { type: "queueTurn" }> {
  return { type: "queueTurn", workspaceDir, threadId, text: act.text, ...(act.research ? { research: true } : {}), ...(act.diagram ? { diagram: true } : {}), ...(files.length > 0 ? { attachments: files } : {}) };
}

/** Sets what a thread runs on. [provider] is the thread's own agent, as the engine names it; only its model and level are a phone's to pick. */
export function tuneRequest(pick: { model?: string; effort?: string; boost?: boolean }, workspaceDir: string, threadId: string, provider: string): RequestBody {
  return { type: "setThreadTuning", workspaceDir, threadId, provider, ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}), ...(pick.boost === undefined ? {} : { boost: pick.boost }) };
}

/** The engine request [act] is, on a thread of [workspaceDir]. The space is the server's to name, never the phone's. */
/**
 * [refs]: the threads a reply refers to, as the server looked each up; a
 * phone's own ids never reach the engine unchecked. [files]: its pictures, as
 * the paths this app gave them.
 */
export function engineRequest(act: Exclude<PhoneAct, { verb: "projectNew" | "movePlan" | "moveThread" | "moveCancel" | "start" | "photo" | "tune" | "shown" | "confirm" | "runs" | "preview" | "git" | "gitDo" | "mergeBase" | "repos" | "repoSet" | "files" | "file" | "fileSave" | "checks" | "prs" | "sides" | "sideAsk" | "terms" | "term" | "termType" | "termOpen" | "termEnd" | "retitle" | "prefs" | "prefSet" | "archived" | "restore" | "pin" | "search" | "usage" | "team" | "mate" | "mateSay" | "mateStop" | "mateForm" | "mateSave" | "mateRemove" | "snooze" | "tidy" | "groups" | "group" | "insights" | "mateTune" | "mateClear" | "accounts" | "account" | "stash" | "stashKeep" | "stashDrop" | "mateApprove" | "mateProposal" | "mateHome" | "mateAuto" | "mateMemory" | "mateMemorySave" | "mateRefused" | "mateShown" | "mateAccounts" | "mateAccount" | "mateAccess" | "mateAutoSave" | "mateAutoRemove" }>, workspaceDir: string, refs: { threadId: string; title: string }[] = [], files: string[] = []): RequestBody {
  const at = { workspaceDir, threadId: act.thread };
  switch (act.verb) {
    case "earlier":
      return { type: "readThreadChat", ...at, turns: PAGE_TURNS, before: act.before };
    case "reply":
      // Sent at once when no turn runs, and held behind one that does.
      return { type: "queueTurn", ...at, text: act.text, ...(act.research ? { research: true } : {}), ...(act.diagram ? { diagram: true } : {}), ...(refs.length > 0 ? { threadRefs: refs } : {}), ...(files.length > 0 ? { attachments: files } : {}) };
    case "tuning":
      return { type: "threadTuning", ...at };
    case "unqueue":
      return { type: "removeQueuedTurn", ...at, queuedId: act.queued };
    case "sendNow":
      return { type: "sendQueuedTurnNow", ...at, queuedId: act.queued };
    case "stopTurn":
      return { type: "stopThread", ...at };
    case "answer":
      return "dismissed" in act
        ? { type: "answerQuestion", ...at, requestId: act.requestId, dismissed: true }
        : { type: "answerQuestion", ...at, requestId: act.requestId, selected: act.selected, ...(act.freeText ? { freeText: act.freeText } : {}) };
    case "approve":
      return { type: "answerApproval", ...at, requestId: act.requestId, allow: act.allow };
    case "rename":
      return { type: "renameThread", ...at, title: act.title };
    case "archive":
      return { type: "archiveThread", ...at, archived: true };
    case "changes":
      return { type: "threadWork", ...at, read: "turns" };
    case "diff":
      return { type: "threadWork", ...at, read: "turnDiff", turn: act.turn, repo: act.repo };
  }
}
