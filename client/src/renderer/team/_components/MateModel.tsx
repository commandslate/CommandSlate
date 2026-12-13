// The agent and model a bot runs on, in one line: the agent's mark, its
// name and the model's, with the reasoning level when one is picked.
import type { Teammate } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { effortName, modelName, useProvider } from "../../providers/providers.ts";
import { cx } from "../../ui/cx.ts";
import styles from "./MateModel.module.scss";

export function MateModel(props: { mate: Pick<Teammate, "provider" | "model" | "effort">; pill?: boolean }) {
  const { provider: id, model, effort } = props.mate;
  const provider = useProvider(id);
  if (!id) return null;
  // No model picked runs the agent's default, named when the agent says which.
  const shown = model ?? provider?.defaultModel;
  const words = [provider?.name ?? id, shown ? modelName(provider, shown) : l10n.mateModelDefault, effort && effortName(effort)].filter(Boolean).join(" · ");
  return (
    <span className={cx(styles.model, props.pill && styles.pill)} title={words} data-mate-model>
      <ProviderLogo id={id} size={props.pill ? 14 : 12} />
      <span className={styles.words}>{words}</span>
    </span>
  );
}
