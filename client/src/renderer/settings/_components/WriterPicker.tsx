// Who writes a piece of git text (commit messages, pull request text): a
// row of tiles, Automatic, Claude's fastest and balanced models, and any
// other model through the composer's model picker. The pick is stored as
// {provider, model, effort?}; no pick is Automatic.
import { Gauge, Sparkles, Zap } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { useObject } from "../../lib/settings.ts";
import { ModelPicker } from "../../providers/ModelPicker.tsx";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { modelName, picked, threadsOnly, type Tuning, type TuningPick } from "../../providers/providers.ts";
import { useStore } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import styles from "./WriterPicker.module.scss";

/** A stored pick, or null for Automatic. */
function pickOf(stored: Record<string, unknown> | null): Tuning | null {
  const text = (key: string) => (typeof stored?.[key] === "string" && (stored[key] as string).trim()) || undefined;
  const provider = text("provider");
  const model = text("model");
  return provider && model ? { provider, model, effort: text("effort") } : null;
}

/** Claude's two quick tiers, when Claude Code is on this machine. */
const PRESETS = [
  { model: "haiku", hint: () => l10n.prefs.writerFastest, Icon: Zap },
  { model: "sonnet", hint: () => l10n.prefs.writerBalanced, Icon: Gauge },
] as const;

function Tile(props: { on: boolean; title: string; hint: string; icon: ReactNode; action: string; disabled?: boolean; onClick?: () => void; children?: ReactNode }) {
  const body = (
    <>
      <span className={styles.tileTop}>
        <span className={styles.tileIcon}>{props.icon}</span>
        <span className={cx(styles.radio, props.on && styles.radioOn)} />
      </span>
      <span className={styles.tileTitle}>{props.title}</span>
      <span className={styles.tileHint}>{props.hint}</span>
    </>
  );
  // The other-model tile holds the picker's own button, so it is not one itself.
  if (props.children) {
    return (
      <div className={cx(styles.tile, props.on && styles.on)} data-writer={props.action} aria-disabled={props.disabled || undefined}>
        {body}
        <div className={styles.tileControl}>{props.children}</div>
      </div>
    );
  }
  return (
    <button className={cx(styles.tile, props.on && styles.on)} role="radio" aria-checked={props.on} data-writer={props.action} disabled={props.disabled} onClick={props.onClick}>
      {body}
    </button>
  );
}

/** [settingKey]'s tiles. */
export function WriterPicker(props: { settingKey: string; autoHint: string; disabled?: boolean; onSave: (value: Tuning | null) => void }) {
  const providers = useStore((s) => s.providers);
  const pick = pickOf(useObject(props.settingKey));
  const claude = providers.find((p) => p.id === "claude" && p.installed);
  const presets = claude ? PRESETS.filter((preset) => claude.models.some((m) => m.id === preset.model)) : [];
  const isPreset = pick?.provider === "claude" && presets.some((preset) => preset.model === pick.model);
  const other = pick !== null && !isPreset;
  // The picker opens on the pick, else on Claude or the first installed agent.
  const base = providers.find((p) => p.id === "claude" && p.installed) ?? providers.find((p) => p.installed) ?? providers[0];
  const tuning: Tuning | null = other ? pick : base ? { provider: base.id, model: base.defaultModel } : null;
  const onPick = (change: TuningPick) => {
    if (!tuning) return;
    const next = picked(tuning, change, providers);
    const provider = providers.find((p) => p.id === next.provider);
    const model = next.model ?? provider?.defaultModel;
    if (model) props.onSave({ provider: next.provider, model, ...(next.effort ? { effort: next.effort } : {}) });
  };
  const otherProvider = providers.find((p) => p.id === pick?.provider);
  // The chip under it names the model, so the hint names the agent.
  const otherHint = other && pick ? (otherProvider?.name ?? pick.provider) : l10n.prefs.writerOtherHint;
  return (
    <div className={styles.tiles} role="radiogroup" aria-disabled={props.disabled || undefined}>
      <Tile on={pick === null} title={l10n.prefs.writerAuto} hint={props.autoHint} icon={<Sparkles size={15} />} action="auto" disabled={props.disabled} onClick={() => props.onSave(null)} />
      {presets.map(({ model, hint, Icon }) => (
        <Tile
          key={model}
          on={pick?.provider === "claude" && pick.model === model}
          title={modelName(claude, model)}
          hint={hint()}
          icon={
            <>
              <ProviderLogo id="claude" size={15} />
              <Icon size={12} className={styles.tierIcon} />
            </>
          }
          action={model}
          disabled={props.disabled}
          onClick={() => props.onSave({ provider: "claude", model })}
        />
      ))}
      <Tile on={other} title={l10n.prefs.writerOther} hint={otherHint} icon={<ProviderLogo id={other && pick ? pick.provider : (base?.id ?? "claude")} size={15} />} action="other" disabled={props.disabled}>
        {!props.disabled && <ModelPicker tuning={tuning} onPick={onPick} noBoost barred={threadsOnly} />}
      </Tile>
    </div>
  );
}
