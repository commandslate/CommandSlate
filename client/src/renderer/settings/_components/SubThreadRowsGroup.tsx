import { useMemo } from "react";

import { l10n } from "../../l10n.ts";
import { RowLines } from "../../sidebar/_components/RowLines.tsx";
import { useRowFill } from "../../sidebar/rowFill.ts";
import {
  DEFAULT_SUB_ROW_LAYOUT,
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
  type SubRowPreset,
} from "../../sidebar/rowLayout.ts";
import subStyles from "../../sidebar/SubThreadRow.module.scss";
import { Select } from "../../ui/Select.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { copiedLines } from "../../lib/partLayout.ts";
import { useSave } from "../_lib/useSave.ts";
import { PartsEditor } from "./PartsEditor.tsx";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import { samples } from "./ThreadRowsGroup.tsx";
import styles from "./ThreadRowsGroup.module.scss";

/**
 * Settings > Sidebar > Sub-thread rows: how the threads under a
 * coordinator or a bot are laid out, edited as thread rows are. The sample
 * threads are drawn as sub-threads, the second one open, beside the pickers
 * and over the same folded editor; every change is stored as it is made, and the list follows.
 */
export function SubThreadRowsGroup() {
  const layout = useSubRowLayout();
  const density = useRowLayout().density;
  const fill = useRowFill();
  const { refused, save } = useSave();
  const preset = subPresetOf(layout);
  const shown = useMemo(() => samples(Date.now()), []);
  const words = l10n.prefs.subThreadRows;
  const common = l10n.prefs.threadRows;
  const write = (next: SubRowLayout) => save("subThreadRows", storedSubRowLayout(next));
  const pick = (name: SubRowPreset) => write({ lines: copiedLines<RowItem>(SUB_ROW_PRESETS[name]), detail: layout.detail });

  return (
    <SettingGroup
      title={words.title}
      note={words.note}
      compact
    >
      <div className={styles.stage}>
        <div className={styles.preview} role="img" aria-label={words.preview} data-density={density} data-sub-row-preview>
          {shown.map((sample) => (
            <div key={sample.facts.title} className={subStyles.row} data-tone={sample.tone === "needsYou" ? "needsYou" : undefined} data-fill={fill} aria-current={sample.current}>
              <RowLines layout={subRowLines(layout, !!sample.current)} facts={sample.facts} />
            </div>
          ))}
        </div>
        <div className={styles.controls}>
          <SettingRow name={common.layout} changed={preset !== "simple"} onReset={() => pick("simple")}>
            <Select<SubRowPreset | "custom">
              label={common.layout}
              value={preset ?? "custom"}
              options={[...SUB_ROW_PRESET_NAMES.map((value) => ({ value, label: words.presets[value] })), ...(preset ? [] : [{ value: "custom" as const, label: common.custom }])]}
              onChange={(picked) => picked !== "custom" && pick(picked)}
            />
          </SettingRow>
          <SettingRow name={words.detail} about={words.detailAbout} changed={layout.detail !== DEFAULT_SUB_ROW_LAYOUT.detail} onReset={() => write({ lines: layout.lines, detail: DEFAULT_SUB_ROW_LAYOUT.detail })}>
            <Select<SubRowDetail>
              label={words.detail}
              value={layout.detail}
              options={SUB_ROW_DETAILS.map((value) => ({ value, label: words.details[value] }))}
              onChange={(detail) => write({ lines: layout.lines, detail })}
            />
          </SettingRow>
        </div>
      </div>
      <SettingAdvanced title={common.arrange}>
        <SettingBlock about={common.hint} words={Object.values(common.parts).join(" ")}>
          <PartsEditor
            lines={layout.lines}
            parts={ROW_ITEMS}
            required="title"
            maxLines={MAX_LINES}
            names={common.parts}
            about={common.partAbout}
            words={common}
            onChange={(lines) => write({ lines, detail: layout.detail })}
          />
        </SettingBlock>
      </SettingAdvanced>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}
