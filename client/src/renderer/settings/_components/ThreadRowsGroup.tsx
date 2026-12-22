import { useMemo } from "react";

import { l10n } from "../../l10n.ts";
import { TicketChips } from "../../plugins/_components/ThreadBadges.tsx";
import { RowLines, type RowFacts } from "../../sidebar/_components/RowLines.tsx";
import { DEFAULT_ROW_LAYOUT, MAX_LINES, presetLayout, presetOf, ROW_DENSITIES, ROW_ITEMS, ROW_PRESET_NAMES, storedRowLayout, useRowLayout, type RowDensity, type RowLayout, type RowPreset } from "../../sidebar/rowLayout.ts";
import { DEFAULT_ROW_FILL, useRowFill, type RowFill } from "../../sidebar/rowFill.ts";
import type { RowTone } from "../../sidebar/rowStatus.ts";
import rowStyles from "../../sidebar/ThreadRow.module.scss";
import { useStore } from "../../store.ts";
import { Select } from "../../ui/Select.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useSave } from "../_lib/useSave.ts";
import { PartsEditor } from "./PartsEditor.tsx";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import styles from "./ThreadRowsGroup.module.scss";

const MINUTE = 60_000;
const GIT = { changed: 0, ahead: 0, behind: 0, behindBase: 0, conflictFiles: [] };

/** The fills as the picker lists them, the default first. */
const FILL_ORDER: readonly RowFill[] = ["none", "tone", "soft", "card"];

/** Three threads that between them show every part: one waiting on the operator, one on a turn with its ticket, one with its PR merged. */
export function samples(now: number): { tone?: RowTone; current?: boolean; facts: RowFacts }[] {
  const ago = (minutes: number) => new Date(now - minutes * MINUTE).toISOString();
  return [
    {
      tone: "needsYou",
      facts: {
        title: l10n.prefs.threadRows.sampleNeedsYou,
        provider: "codex",
        busy: false,
        status: { kind: "needsYou", text: l10n.prefs.threadRows.sampleQuestion },
        work: { ...GIT, added: 48, deleted: 6, ahead: 1 },
        workedMs: 18 * MINUTE,
        repo: "acme-api",
        branch: "fix/webhook-retry",
        model: "GPT-5.5",
        lastActiveAt: ago(10),
      },
    },
    {
      current: true,
      facts: {
        title: l10n.prefs.threadRows.sampleWorking,
        provider: "claude",
        busy: true,
        status: { kind: "worked", millis: 42 * MINUTE },
        work: { ...GIT, added: 214, deleted: 37, changed: 3, ahead: 2 },
        workedMs: 42 * MINUTE,
        ci: "running",
        repo: "acme-api",
        branch: "feature/rate-limit",
        tickets: <TicketChips badges={[["sample", { label: l10n.prefs.threadRows.sampleTicket, status: l10n.prefs.threadRows.sampleTicketStatus, color: "#3b82f6" }]]} />,
        model: "Opus 5.5",
        lastActiveAt: ago(0),
      },
    },
    {
      tone: "merged",
      facts: {
        title: l10n.prefs.threadRows.sampleMerged,
        provider: "claude",
        busy: false,
        status: { kind: "merged" },
        work: { ...GIT, added: 1_260, deleted: 85, ahead: 4 },
        workedMs: 185 * MINUTE,
        ci: "passed",
        repo: l10n.rowRepoMore("acme-docs", 1),
        branch: "docs/getting-started",
        request: { ref: "PR #128", merged: true },
        model: "Sonnet 5.5",
        lastActiveAt: ago(40),
        asleep: true,
      },
    },
  ];
}

/**
 * Settings > Sidebar > Thread rows: three sample threads drawn as the
 * list draws them, beside the pickers for their layout, density and
 * background. Folded under them is the row drawn large as its own editor: each line of
 * that row has a start side and an end side; a part is carried onto a side,
 * between two lines to make a line of its own, or off the row, and the
 * arrow keys do the same for the part in focus. Every change is stored as
 * it is made, and the real list follows.
 */
export function ThreadRowsGroup() {
  const layout = useRowLayout();
  const fill = useRowFill();
  const { refused, save } = useSave();
  const preset = presetOf(layout);
  const shown = useMemo(() => samples(Date.now()), []);
  const words = l10n.prefs.threadRows;
  const write = (next: RowLayout) => save("threadRows", storedRowLayout(next));
  const pick = (name: RowPreset) => write(presetLayout(name, layout.density));
  // A thread menu's Edit row layout asks for the editor, so it opens unfolded.
  const editing = useStore((s) => s.settingsPage === "sidebar#threadRows");

  return (
    <SettingGroup
      title={words.title}
      note={words.note}
      compact
    >
      <div className={styles.stage}>
        <div className={styles.preview} role="img" aria-label={words.preview} data-row-preview>
          {shown.map((sample) => (
            <div key={sample.facts.title} className={rowStyles.row} data-tone={sample.tone} data-density={layout.density} data-fill={fill} aria-current={sample.current}>
              <RowLines layout={layout} facts={sample.facts} />
            </div>
          ))}
        </div>
        <div className={styles.controls}>
          <SettingRow name={words.layout} changed={preset !== "standard"} onReset={() => pick("standard")}>
            <Select<RowPreset | "custom">
              label={words.layout}
              value={preset ?? "custom"}
              options={[...ROW_PRESET_NAMES.map((value) => ({ value, label: words.presets[value] })), ...(preset ? [] : [{ value: "custom" as const, label: words.custom }])]}
              onChange={(picked) => picked !== "custom" && pick(picked)}
            />
          </SettingRow>
          <SettingRow name={words.density} changed={layout.density !== DEFAULT_ROW_LAYOUT.density} onReset={() => write({ lines: layout.lines, density: DEFAULT_ROW_LAYOUT.density })}>
            <Select<RowDensity>
              label={words.density}
              value={layout.density}
              options={ROW_DENSITIES.map((value) => ({ value, label: words.densities[value] }))}
              onChange={(density) => write({ lines: layout.lines, density })}
            />
          </SettingRow>
          <SettingRow name={words.fill} about={words.fillAbout} changed={fill !== DEFAULT_ROW_FILL} onReset={() => save("threadRowFill", null)}>
            <Select<RowFill>
              label={words.fill}
              value={fill}
              options={FILL_ORDER.map((value) => ({ value, label: words.fills[value] }))}
              onChange={(next) => save("threadRowFill", next)}
            />
          </SettingRow>
        </div>
      </div>
      <SettingAdvanced title={words.arrange} open={editing}>
        <SettingBlock about={words.hint} words={Object.values(words.parts).join(" ")}>
          <PartsEditor
            lines={layout.lines}
            parts={ROW_ITEMS}
            required="title"
            maxLines={MAX_LINES}
            names={words.parts}
            about={words.partAbout}
            words={words}
            onChange={(lines) => write({ lines, density: layout.density })}
          />
        </SettingBlock>
      </SettingAdvanced>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}
