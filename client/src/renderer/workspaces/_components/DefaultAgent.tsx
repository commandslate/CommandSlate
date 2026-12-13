// A space's default agent, model and reasoning level: a Settings row whose
// control is the composer's own model picker, at full size. Unset reads as
// Automatic in the control itself: the pick every start falls back to
// (Claude Code, else the first agent installed). Set, the row's quiet Reset
// goes back to it.
import type { Provider } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ModelPicker } from "../../providers/ModelPicker.tsx";
import { picked, providerName, type Tuning } from "../../providers/providers.ts";
import { SettingRow } from "../../settings/_components/SettingRow.tsx";
import styles from "./DefaultAgent.module.scss";

/** The pick a start with nothing set goes on, as the picker shows it. */
export function automaticTuning(providers: readonly Provider[]): Tuning | null {
  const agent = providers.find((p) => p.id === "claude" && p.installed) ?? providers.find((p) => p.installed) ?? providers[0];
  return agent ? { provider: agent.id, model: agent.defaultModel, effort: agent.defaultEffort } : null;
}

/** [pick] is the space's default, null when unset. A pick in the picker sets it; Reset clears it. */
export function DefaultAgent(props: { pick: Tuning | null; providers: Provider[]; onChange: (next: Tuning | null) => void }) {
  const { pick, providers } = props;
  const shown = pick ?? automaticTuning(providers);
  const listed = pick ? providers.find((p) => p.id === pick.provider) : undefined;
  const missing = pick && !listed?.installed;
  return (
    <SettingRow
      name={l10n.wsDefaultAgent}
      about={missing ? <span className={styles.warning}>{l10n.wsDefaultAgentNotHere(providerName(providers, pick.provider))}</span> : l10n.wsDefaultAgentHint}
      changed={pick !== null}
      onReset={() => props.onChange(null)}
    >
      <div className={styles.control} data-part="space-default-agent">
        {shown && (
          <ModelPicker
            field
            noBoost
            tuning={shown}
            label={pick ? undefined : l10n.wsDefaultAgentAutomatic(providerName(providers, shown.provider))}
            onPick={(change) => props.onChange({ ...picked(shown, change, providers), boost: undefined })}
          />
        )}
      </div>
    </SettingRow>
  );
}
