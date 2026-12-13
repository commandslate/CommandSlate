import { TurnCard } from "../../chat/_components/TurnChanges.tsx";
import {
  CARD_DENSITIES,
  CARD_ITEMS,
  CARD_PRESET_NAMES,
  cardPresetLayout,
  cardPresetOf,
  MAX_CARD_LINES,
  storedCardLayout,
  useCardLayout,
  type CardDensity,
  type CardLayout,
} from "../../chat/_lib/turnCard.ts";
import { l10n } from "../../l10n.ts";
import type { Turn } from "../../turn-diffs/_lib/turns.ts";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useSave } from "../_lib/useSave.ts";
import { PartsEditor } from "./PartsEditor.tsx";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import styles from "./TurnCardGroup.module.scss";

/** A turn across two repos, so every part has something to show. */
const SAMPLE: Turn = {
  id: "sample",
  number: 1,
  endedAt: 1,
  repos: [
    { name: "acme-api", files: 4, added: 86, removed: 12 },
    { name: "acme-docs", files: 2, added: 9, removed: 31 },
  ],
};
const SAMPLE_REPOS = SAMPLE.repos.map((r) => r.name);

/**
 * Settings > Chat > Changes card: the card a turn leaves, drawn as a chat
 * draws it, over the card drawn large as its own editor (PartsEditor). Every
 * change is stored as it is made, and the cards in every chat follow.
 */
export function TurnCardGroup() {
  const layout = useCardLayout();
  const { refused, save } = useSave();
  const preset = cardPresetOf(layout);
  const words = l10n.prefs.turnCard;
  const write = (next: CardLayout) => save("turnCard", storedCardLayout(next));
  return (
    <SettingGroup
      title={words.title}
      action={
        <span className={styles.presets} role="group" aria-label={words.layout}>
          <span className={styles.presetsLabel}>{words.layout}</span>
          {CARD_PRESET_NAMES.map((name) => (
            <Button key={name} variant="subtle" aria-pressed={preset === name} data-card-preset={name} onClick={() => write(cardPresetLayout(name, layout.density))}>
              {words.presets[name]}
            </Button>
          ))}
        </span>
      }
    >
      <SettingBlock about={words.note}>
        {/* Shown, not worked: its buttons open nothing here. */}
        <div className={styles.preview} role="img" aria-label={words.preview} data-card-preview inert>
          <TurnCard turn={SAMPLE} layout={layout} openable={SAMPLE_REPOS} />
        </div>
        <PartsEditor
          lines={layout.lines}
          parts={CARD_ITEMS}
          required="summary"
          maxLines={MAX_CARD_LINES}
          names={words.parts}
          about={words.partAbout}
          words={words}
          onChange={(lines) => write({ lines, density: layout.density })}
        />
        <div className={styles.hint}>{words.hint}</div>
      </SettingBlock>
      <SettingRow name={words.density}>
        <Select<CardDensity>
          label={words.density}
          value={layout.density}
          options={CARD_DENSITIES.map((value) => ({ value, label: words.densities[value] }))}
          onChange={(density) => write({ lines: layout.lines, density })}
        />
      </SettingRow>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}
