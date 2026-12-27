// What a paired phone may ask, and the engine request each ask becomes.
//
// An allow-list: a verb not named here is refused, and so is a field its verb
// does not list, so nothing can ride along on an allowed ask (a standing
// "always allow", an attachment, a model or access level). The engine request
// is then built from the checked values alone; no object a phone sent is ever
// passed on.
import type { RequestBody } from "../../shared/bridge.ts";
import type { PhoneAct, PhoneVerb } from "../../shared/phone.ts";

/** A reply this long is a paste gone wrong. */
export const MAX_REPLY = 100_000;
const MAX_ID = 300;
const MAX_PICKS = 50;
/** A new thread is titled from its first line, this much of it, until its agent names it. */
const MAX_TITLE = 80;
/** How many turns one page of a chat holds. */
export const PAGE_TURNS = 8;

const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_ID;
const words = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_REPLY;

/** What [text] says to an agent, or null: nothing, or a slash command, which is the agent CLI's own to run, and some change its model, settings or permissions. */
function said(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === "" || trimmed.startsWith("/") ? null : trimmed;
}

type Fields = Record<string, unknown>;

/** Each verb's fields beside `verb`, and the act they make: null when a value is not one it takes. */
const VERBS: Record<PhoneVerb, { fields: readonly string[]; act: (f: Fields) => PhoneAct | null }> = {
  earlier: {
    fields: ["thread", "before"],
    act: ({ thread, before }) => (id(thread) && id(before) ? { verb: "earlier", thread, before } : null),
  },
  reply: {
    fields: ["thread", "text"],
    act: ({ thread, text }) => {
      const saying = id(thread) && words(text) ? said(text) : null;
      return saying === null ? null : { verb: "reply", thread: thread as string, text: saying };
    },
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
  // Only where and what: the provider, model, access, repos and folders stay the computer's defaults.
  start: {
    fields: ["project", "text"],
    act: ({ project, text }) => {
      const saying = id(project) && words(text) ? said(text) : null;
      return saying === null ? null : { verb: "start", project: project as string, text: saying };
    },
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

/** The engine request [act] is, on a thread of [workspaceDir]. The space is the server's to name, never the phone's. */
/** The engine request that makes the thread a `start` asks for, in [workspaceDir]: a plain chat on no repo, as the app's own empty thread is. */
export function createRequest(act: Extract<PhoneAct, { verb: "start" }>, workspaceDir: string): RequestBody {
  const line = act.text.split("\n", 1)[0]!.trim();
  return { type: "createThread", workspaceDir, title: line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line, provisionalTitle: true };
}

export function engineRequest(act: Exclude<PhoneAct, { verb: "start" }>, workspaceDir: string): RequestBody {
  const at = { workspaceDir, threadId: act.thread };
  switch (act.verb) {
    case "earlier":
      return { type: "readThreadChat", ...at, turns: PAGE_TURNS, before: act.before };
    case "reply":
      // Sent at once when no turn runs, and held behind one that does.
      return { type: "queueTurn", ...at, text: act.text };
    case "stopTurn":
      return { type: "stopThread", ...at };
    case "answer":
      return "dismissed" in act
        ? { type: "answerQuestion", ...at, requestId: act.requestId, dismissed: true }
        : { type: "answerQuestion", ...at, requestId: act.requestId, selected: act.selected, ...(act.freeText ? { freeText: act.freeText } : {}) };
    case "approve":
      return { type: "answerApproval", ...at, requestId: act.requestId, allow: act.allow };
  }
}
