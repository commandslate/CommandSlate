// What installed plugins add to a composer: their slash commands, listed with
// the chat's own under the plugin's name, and their buttons beside the mic.
// The composer registers itself (composers.ts) so a plugin it invoked can
// write in it through cs.composer.
import { useEffect, useMemo, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { findCommand, type SlashCommand } from "../../chat/_lib/slash.ts";
import { PluginIcon } from "../_lib/iconSpec.tsx";
import { mountComposer, type ComposerHandle } from "../_lib/composers.ts";
import { pressComposerButton } from "../_lib/composerPoints.ts";
import { pluginsState, usePlugins, type CardTarget } from "../_lib/plugins.ts";
import { chatOf, composerButtons, slashCommands, type ComposerButton, type PluginSlash } from "../_lib/points.ts";

/** A plugin's slash command as the composer's list has it. */
export function asSlashCommand(entry: PluginSlash): SlashCommand {
  return { name: entry.command.name, description: entry.command.description, hint: entry.command.args ?? "", aliases: [], kind: "mod", source: entry.name, plugin: entry.plugin };
}

export type PluginComposer = {
  /** The chat's own commands, then the plugins'. */
  commands: SlashCommand[] | undefined;
  /** The plugin command a name runs, if it is one. */
  entry: (name: string) => PluginSlash | undefined;
  buttons: ComposerButton[];
  /** This composer, as plugins' grants name it. */
  composer: number;
};

/**
 * The plugins' part of a composer in [target]'s chat; none where it has no
 * target (a draft, a preview). [own] are the chat's commands, which keep a
 * name a plugin's would take. [handle] is read when a plugin writes.
 */
export function usePluginComposer(target: CardTarget | undefined, own: SlashCommand[] | undefined, handle: ComposerHandle): PluginComposer {
  const installed = usePlugins((s) => s.installed);
  const stalled = usePlugins((s) => s.stalled);
  const latest = useRef(handle);
  latest.current = handle;
  const [composer, setComposer] = useState(0);
  useEffect(() => {
    const mounted = mountComposer({
      chatKey: () => latest.current.chatKey(),
      target: () => latest.current.target(),
      insert: (text) => latest.current.insert(text),
      replace: (text) => latest.current.replace(text),
      send: (text) => latest.current.send(text),
    });
    setComposer(mounted.id);
    return mounted.unmount;
  }, []);
  const place = target ? chatOf(target).kind : null;
  // Kept while nothing they come from changes, as the box's own list would be.
  return useMemo(() => {
    if (!place) return { commands: own, entry: () => undefined, buttons: [], composer };
    const entries = slashCommands({ installed, stalled }, place, (name) => findCommand(name, own ?? []) !== undefined);
    const commands = entries.length === 0 ? own : [...(own ?? []), ...entries.map(asSlashCommand)];
    return { commands, entry: (name: string) => entries.find((e) => e.command.name === name), buttons: composerButtons({ installed, stalled }, place), composer };
  }, [place, own, installed, stalled, composer]);
}

/** The plugins' buttons beside the mic: each sends its plugin a `composer` event. */
export function PluginComposerButtons(props: { buttons: ComposerButton[]; target: CardTarget; composer: number; draft: () => string; className: string; buttonClassName: string }) {
  if (props.buttons.length === 0) return null;
  return (
    <div className={props.className}>
      {props.buttons.map((b) => {
        const label = l10n.plugins.points.button(b.button.title, b.name);
        return (
          <button
            key={`${b.plugin}/${b.button.id}`}
            type="button"
            className={props.buttonClassName}
            title={label}
            aria-label={label}
            data-action={`plugin-composer:${b.plugin}/${b.button.id}`}
            onClick={() => pressComposerButton(pluginsState(), b, props.target, props.composer, props.draft())}
          >
            <PluginIcon icon={b.button.icon} size={16} />
          </button>
        );
      })}
    </div>
  );
}
