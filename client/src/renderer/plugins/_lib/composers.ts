// The composers a plugin may write in: only one that invoked it (a click on
// its button, its slash command), on the chat it was on then, for a while
// after. `cs.composer` names one by the token its event carried, or means the
// last that invoked it.
import type { CardTarget } from "./plugins.ts";

/** What a mounted composer lets a plugin do with its box. */
export type ComposerHandle = {
  chatKey: () => string;
  target: () => CardTarget | undefined;
  /** At the caret, or at the end with no caret. */
  insert: (text: string) => void;
  replace: (text: string) => void;
  /** [text] sent as the operator's message, or the box's own words without it; false when the chat refused it. */
  send: (text?: string) => Promise<boolean>;
};

/** How long a composer stays the plugin's to write in after it invoked it. */
export const GRANT_MS = 10 * 60_000;
/** The most a plugin may put in a box at once. */
export const COMPOSER_TEXT_MAX = 100_000;

const mounted = new Map<number, ComposerHandle>();
let mountSeq = 0;

type Grant = { plugin: string; composer: number; chatKey: string; until: number };
const grants = new Map<string, Grant>();
const latest = new Map<string, string>();
let grantSeq = 0;

/** Called by a composer as it mounts; the function it returns, as it goes. */
export function mountComposer(handle: ComposerHandle): { id: number; unmount: () => void } {
  const id = ++mountSeq;
  mounted.set(id, handle);
  return { id, unmount: () => void mounted.delete(id) };
}

/** [plugin] was invoked from composer [composer]: the token its event carries. */
export function grantComposer(plugin: string, composer: number, now = Date.now()): string {
  const handle = mounted.get(composer);
  const token = `c${++grantSeq}`;
  grants.set(token, { plugin, composer, chatKey: handle?.chatKey() ?? "", until: now + GRANT_MS });
  latest.set(plugin, token);
  return token;
}

/** The composer [plugin] may write in through [token] (its last when unset), or why not. */
function granted(plugin: string, token: unknown, now: number): ComposerHandle {
  const key = typeof token === "string" && token ? token : latest.get(plugin);
  const grant = key ? grants.get(key) : undefined;
  if (!grant || grant.plugin !== plugin) throw new Error("no composer invoked this plugin");
  const handle = mounted.get(grant.composer);
  if (now > grant.until || !handle || handle.chatKey() !== grant.chatKey) throw new Error("the composer that invoked this plugin is gone");
  return handle;
}

/** `cs.composer.insert`, `replace` or `send`, held to the grant. */
export async function composerCall(plugin: string, op: unknown, text: unknown, token: unknown, now = Date.now()): Promise<boolean | null> {
  const handle = granted(plugin, token, now);
  if (text !== undefined && text !== null && (typeof text !== "string" || text.length > COMPOSER_TEXT_MAX)) throw new Error(`composer text is a string of at most ${COMPOSER_TEXT_MAX} characters`);
  const words = typeof text === "string" ? text : undefined;
  if (op === "insert" || op === "replace") {
    if (words === undefined) throw new Error(`composer.${op} takes the text`);
    handle[op](words);
    return null;
  }
  if (op === "send") return handle.send(words);
  throw new Error(`no composer.${String(op)}`);
}

/** Every grant [plugin] holds goes: it stopped. */
export function dropGrants(plugin: string): void {
  for (const [token, grant] of grants) if (grant.plugin === plugin) grants.delete(token);
  latest.delete(plugin);
}
