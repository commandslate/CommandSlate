import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { effortName, modelName, useProvider } from "../../providers/providers.ts";
import { Divider } from "./Divider.tsx";
import styles from "./ModelSwitchMarker.module.scss";

type Switched = NonNullable<ChatMessage["switched"]>;

/**
 * The line under the message whose turn was the first to go to the agent on
 * a new model or reasoning level: a pick made in the model menu, or with
 * `/model` and `/effort`, takes hold with the next turn, and this is where.
 * It names only what changed.
 */
export function ModelSwitchMarker(props: { switched: Switched }) {
  const { provider: id, model, effort } = props.switched;
  const provider = useProvider(id);
  const named = model && modelName(provider, model);
  const level = effort && effortName(effort);
  const words = named && level ? l10n.modelSwitch.both(named, level) : named ? l10n.modelSwitch.model(named) : level ? l10n.modelSwitch.effort(level) : "";
  if (!words) return null;
  return (
    <Divider>
      <span className={styles.words} data-message="model-switch" data-provider={id} data-model={model} data-effort={effort}>
        <ProviderLogo id={id} size={12} />
        <span className={styles.text}>{words}</span>
      </span>
    </Divider>
  );
}
