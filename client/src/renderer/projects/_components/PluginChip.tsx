import { Puzzle } from "lucide-react";

import { l10n } from "../../l10n.ts";
import styles from "./CoordinateChip.module.scss";

/**
 * Whether the request is a plugin or theme for CommandSlate, so the new
 * thread's agent builds it with the plugin and theme tools rather than as code
 * in a repo. Off until clicked: the request's words never turn it on, unlike
 * the Coordinate chip. Drawn as the Coordinate chip is.
 */
export function PluginChip(props: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button className={styles.chip} aria-pressed={props.on} title={l10n.ideaPluginWhy} data-action="plugin" onClick={() => props.onChange(!props.on)}>
      <Puzzle size={13} />
      {l10n.ideaPlugin}
    </button>
  );
}
