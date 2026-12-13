// What the teammate form holds while it is open: a teammate's settings as
// the operator is changing them, started from a role, a saved teammate or a
// blank page, and turned back into what the engine saves.
import type { TeammateSettings, TeamRole } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import type { TeammateValues } from "../../store.ts";
import { faceOf, STANDARD_FACE, type Face } from "./face.ts";

export type Draft = {
  name: string;
  intent: string;
  style: string;
  mayDo: string;
  /** The role it started from; null when its job was written from scratch. */
  role: string | null;
  hue: number;
  face: Face;
  providerId: string;
  model?: string;
  effort?: string;
  threadStart: "never" | "propose" | "auto";
  /** It may change files; a teammate that only reads says so on the form. */
  edits: boolean;
};

const DEFAULT_PROVIDER = "claude";

export const BLANK: Draft = {
  name: "",
  intent: "",
  style: "",
  mayDo: "",
  role: null,
  hue: 0,
  face: STANDARD_FACE,
  providerId: DEFAULT_PROVIDER,
  threadStart: "propose",
  edits: true,
};

/** A new teammate's draft: on [space], the space's default pick where it sets one, else on Claude. */
export function blankDraft(space: { provider: string; model?: string; effort?: string } | null): Draft {
  return space ? { ...BLANK, providerId: space.provider, model: space.model, effort: space.effort } : BLANK;
}

/** A saved teammate's settings as a draft. */
export function draftOf(teammate: TeammateSettings): Draft {
  return {
    name: teammate.name,
    intent: teammate.intent,
    style: teammate.style ?? "",
    mayDo: teammate.mayDo ?? "",
    role: teammate.role ?? null,
    hue: teammate.hue ?? 0,
    face: faceOf(teammate.face),
    providerId: teammate.providerId ?? DEFAULT_PROVIDER,
    model: teammate.model,
    effort: teammate.effort,
    threadStart: teammate.threadStart ?? "propose",
    edits: teammate.edits,
  };
}

/** The role that builds through threads: one plain thread per idea (a coordinator only when asked or too large for one agent), whose pull request it opens. */
export const BUILDER_ROLE = "builder";

type RoleWords = { name: string; blurb: string };

/** A role's name and what it does; a role this client has no words for reads as its key. */
export function roleWords(key: string): RoleWords {
  return (l10n.teamRoles as Record<string, RoleWords>)[key] ?? { name: key, blurb: "" };
}

/** [draft] restarted from [role]: its words, colour and how it starts threads. The look and the model stay. */
export function fromRole(draft: Draft, role: TeamRole): Draft {
  return { ...draft, role: role.key, intent: role.intent, style: role.style, mayDo: role.mayDo, hue: role.hue, threadStart: role.threadStart, edits: role.edits };
}

/** [draft] back on a blank page, keeping its name, look and model. */
export function fromScratch(draft: Draft): Draft {
  return { ...draft, role: null, intent: "", style: "", mayDo: "", threadStart: "propose", edits: true };
}

/** The name it is saved under: the one typed, else its role's. */
export function nameOf(draft: Draft): string {
  return draft.name.trim() || (draft.role ? roleWords(draft.role).name : "");
}

/** The harnesses that hold a teammate to read-only themselves: Claude Code by its deny rules, Codex by its sandbox. */
const READ_ONLY_HARNESSES = ["claude", "codex"];

/** Whether [providerId] itself stops a teammate that may not edit from editing; elsewhere it is only told. */
export function holdsReadOnly(providerId: string): boolean {
  return READ_ONLY_HARNESSES.includes(providerId);
}

/**
 * Whether [draft] may edit, as the engine decides it: a known role says so,
 * else what it may do, written, does. [roles] are the engine's; a role it
 * has not listed yet keeps what the draft was given.
 */
export function editsOf(draft: Draft, roles: TeamRole[]): boolean {
  if (draft.role === null) return draft.mayDo.trim() !== "";
  return roles.find((r) => r.key === draft.role)?.edits ?? draft.edits;
}

/** What the engine saves. An empty value clears the key, so a model or a role taken off does not linger. */
export function valuesOf(draft: Draft): TeammateValues {
  return {
    name: nameOf(draft),
    intent: draft.intent.trim(),
    style: draft.style.trim(),
    mayDo: draft.mayDo.trim(),
    role: draft.role ?? "",
    hue: draft.hue,
    face: draft.face,
    providerId: draft.providerId,
    model: draft.model ?? "",
    effort: draft.effort ?? "",
    threadStart: draft.threadStart,
  };
}
