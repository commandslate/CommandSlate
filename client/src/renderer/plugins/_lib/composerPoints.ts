// A composer's plugin buttons and slash commands: a click or a command goes
// to the plugin with the chat it was in and a token for that composer
// (composers.ts), and a slash command's answer says what the box does next.
// A plugin that does not answer in a few seconds leaves the box as it was.
import type { ComposerPlace } from "../../../shared/plugins.ts";
import { COMPOSER_TEXT_MAX, grantComposer } from "./composers.ts";
import type { CardTarget, PluginsState } from "./plugins.ts";
import { chatOf, composerTarget, type ComposerButton, type PluginSlash } from "./points.ts";
import { askPlugin, emitTo } from "./runtime.ts";

/** How long a slash command waits on its plugin. */
export const SLASH_MS = 4000;

/** What a slash command's plugin answered: what to put in the box, or send, or nothing (the command is done). */
export type SlashAnswer = { op: "insert" | "replace" | "send"; text: string } | { op: "none" };

/** A plugin's answer as one thing to do; anything else is nothing. */
export function slashAnswerOf(raw: unknown): SlashAnswer {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { op: "none" };
  const a = raw as Record<string, unknown>;
  for (const op of ["replace", "insert", "send"] as const) {
    const text = a[op];
    if (typeof text === "string" && text.length <= COMPOSER_TEXT_MAX && (op !== "send" || text.trim())) return { op, text };
  }
  return { op: "none" };
}

const placeOf = (chat: CardTarget): ComposerPlace => chatOf(chat).kind;

const manifestOf = (s: Pick<PluginsState, "installed">, plugin: string) => s.installed?.find((p) => p.manifest.id === plugin)?.manifest;

/**
 * Runs [entry] with what was typed after its name: `slash` `{ name, args,
 * where, target, composer }`, answered within SLASH_MS. Throws the plugin's
 * refusal, or that it did not answer in time.
 */
export async function runSlash(s: Pick<PluginsState, "installed">, entry: PluginSlash, args: string, chat: CardTarget, composer: number): Promise<SlashAnswer> {
  const manifest = manifestOf(s, entry.plugin);
  if (!manifest) return { op: "none" };
  const payload = { name: entry.command.name, args, where: placeOf(chat), target: composerTarget(manifest, chat), composer: grantComposer(entry.plugin, composer) };
  return slashAnswerOf(await askPlugin(entry.plugin, "slash", (rid) => ({ rid, payload }), SLASH_MS));
}

/**
 * A plugin's composer button was pressed: `composer` `{ id, where, target,
 * composer, text? }`. The box's words go only to a plugin that may read
 * threads, as a message's do.
 */
export function pressComposerButton(s: Pick<PluginsState, "installed">, button: ComposerButton, chat: CardTarget, composer: number, draft: string): void {
  const manifest = manifestOf(s, button.plugin);
  if (!manifest) return;
  const text = manifest.permissions?.threads ? { text: draft } : {};
  emitTo(button.plugin, "composer", { id: button.button.id, where: placeOf(chat), target: composerTarget(manifest, chat), composer: grantComposer(button.plugin, composer), ...text });
}
