import { useMemo } from "react";

import { l10n } from "../../l10n.ts";
import { TicketChips } from "../../plugins/_components/ThreadBadges.tsx";
import { RowLines, type RowFacts } from "../../sidebar/_components/RowLines.tsx";
import { MAX_LINES, presetLayout, presetOf, ROW_DENSITIES, ROW_ITEMS, ROW_PRESET_NAMES, storedRowLayout, useRowLayout, type RowDensity, type RowLayout } from "../../sidebar/rowLayout.ts";
import { useRowFill, type RowFill } from "../../sidebar/rowFill.ts";
import type { RowTone } from "../../sidebar/rowStatus.ts";
import rowStyles from "../../sidebar/ThreadRow.module.scss";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useSave } from "../_lib/useSave.ts";
import { PartsEditor } from "./PartsEditor.tsx";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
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
        ship: "auto",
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
 * Settings > Appearance > Thread rows: three sample threads drawn as the
 * list draws them, over the row drawn large as its own editor. Each line of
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

  return (
    <SettingGroup
      title={l10n.prefs.threadRows.title}
      action={
        <span className={styles.presets} role="group" aria-label={l10n.prefs.threadRows.layout}>
          <span className={styles.presetsLabel}>{l10n.prefs.threadRows.layout}</span>
          {ROW_PRESET_NAMES.map((name) => (
            <Button key={name} variant="subtle" aria-pressed={preset === name} data-row-preset={name} onClick={() => write(presetLayout(name, layout.density))}>
              {l10n.prefs.threadRows.presets[name]}
            </Button>
          ))}
        </span>
      }
    >
      <SettingBlock about={l10n.prefs.threadRows.note}>
        <div className={styles.stage}>
          <div className={styles.preview} role="img" aria-label={l10n.prefs.threadRows.preview} data-row-preview>
            {shown.map((sample) => (
              <div key={sample.facts.title} className={rowStyles.row} data-tone={sample.tone} data-density={layout.density} data-fill={fill} aria-current={sample.current}>
                <RowLines layout={layout} facts={sample.facts} />
              </div>
            ))}
          </div>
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
        </div>
        <div className={styles.hint}>{l10n.prefs.threadRows.hint}</div>
      </SettingBlock>
      <SettingRow name={l10n.prefs.threadRows.density} about={l10n.prefs.threadRows.densityAbout}>
        <Select<RowDensity>
          label={l10n.prefs.threadRows.density}
          value={layout.density}
          options={ROW_DENSITIES.map((value) => ({ value, label: l10n.prefs.threadRows.densities[value] }))}
          onChange={(density) => write({ lines: layout.lines, density })}
        />
      </SettingRow>
      <SettingRow name={l10n.prefs.threadRows.fill} about={l10n.prefs.threadRows.fillAbout}>
        <Select<RowFill>
          label={l10n.prefs.threadRows.fill}
          value={fill}
          options={FILL_ORDER.map((value) => ({ value, label: l10n.prefs.threadRows.fills[value] }))}
          onChange={(next) => save("threadRowFill", next)}
        />
      </SettingRow>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}
