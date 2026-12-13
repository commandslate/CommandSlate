import { useMemo } from "react";

import { l10n } from "../../l10n.ts";
import { RowLines } from "../../sidebar/_components/RowLines.tsx";
import { useRowFill } from "../../sidebar/rowFill.ts";
import {
  MAX_LINES,
  ROW_ITEMS,
  storedSubRowLayout,
  SUB_ROW_DETAILS,
  SUB_ROW_PRESET_NAMES,
  SUB_ROW_PRESETS,
  subPresetOf,
  subRowLines,
  useRowLayout,
  useSubRowLayout,
  type RowItem,
  type SubRowDetail,
  type SubRowLayout,
} from "../../sidebar/rowLayout.ts";
import subStyles from "../../sidebar/SubThreadRow.module.scss";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { copiedLines } from "../../lib/partLayout.ts";
import { useSave } from "../_lib/useSave.ts";
import { PartsEditor } from "./PartsEditor.tsx";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import { samples } from "./ThreadRowsGroup.tsx";
import styles from "./ThreadRowsGroup.module.scss";

/**
 * Settings > Appearance > Sub-thread rows: how the threads under a
 * coordinator or a bot are laid out, edited as thread rows are. The sample
 * threads are drawn as sub-threads, the second one open, over the same
 * editor; every change is stored as it is made, and the list follows.
 */
export function SubThreadRowsGroup() {
  const layout = useSubRowLayout();
  const density = useRowLayout().density;
  const fill = useRowFill();
  const { refused, save } = useSave();
  const preset = subPresetOf(layout);
  const shown = useMemo(() => samples(Date.now()), []);
  const words = l10n.prefs.subThreadRows;
  const write = (next: SubRowLayout) => save("subThreadRows", storedSubRowLayout(next));

  return (
    <SettingGroup
      title={words.title}
      action={
        <span className={styles.presets} role="group" aria-label={l10n.prefs.threadRows.layout}>
          <span className={styles.presetsLabel}>{l10n.prefs.threadRows.layout}</span>
          {SUB_ROW_PRESET_NAMES.map((name) => (
            <Button
              key={name}
              variant="subtle"
              aria-pressed={preset === name}
              data-sub-row-preset={name}
              onClick={() => write({ lines: copiedLines<RowItem>(SUB_ROW_PRESETS[name]), detail: layout.detail })}
            >
              {words.presets[name]}
            </Button>
          ))}
        </span>
      }
    >
      <SettingBlock about={words.note}>
        <div className={styles.stage}>
          <div className={styles.preview} role="img" aria-label={words.preview} data-density={density} data-sub-row-preview>
            {shown.map((sample) => (
              <div key={sample.facts.title} className={subStyles.row} data-tone={sample.tone === "needsYou" ? "needsYou" : undefined} data-fill={fill} aria-current={sample.current}>
                <RowLines layout={subRowLines(layout, !!sample.current)} facts={sample.facts} />
              </div>
            ))}
          </div>
          <PartsEditor
            lines={layout.lines}
            parts={ROW_ITEMS}
            required="title"
            maxLines={MAX_LINES}
            names={l10n.prefs.threadRows.parts}
            about={l10n.prefs.threadRows.partAbout}
            words={l10n.prefs.threadRows}
            onChange={(lines) => write({ lines, detail: layout.detail })}
          />
        </div>
        <div className={styles.hint}>{l10n.prefs.threadRows.hint}</div>
      </SettingBlock>
      <SettingRow name={words.detail} about={words.detailAbout}>
        <Select<SubRowDetail>
          label={words.detail}
          value={layout.detail}
          options={SUB_ROW_DETAILS.map((value) => ({ value, label: words.details[value] }))}
          onChange={(detail) => write({ lines: layout.lines, detail })}
        />
      </SettingRow>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}
