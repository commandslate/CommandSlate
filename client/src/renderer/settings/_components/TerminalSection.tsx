import { Minus, Plus } from "lucide-react";

import { AGENT_RUN_IDLE_CHOICES, AGENT_RUN_IDLE_DEFAULT, TERMINAL_FONT_SIZES, useSetting } from "../../lib/settings.ts";
import { l10n } from "../../l10n.ts";
import { fontStack } from "../../terminal/_lib/grid.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import styles from "./TerminalSection.module.scss";

/** The monospace faces offered by name. */
const FAMILIES = [
  "Cascadia Code",
  "Cascadia Mono",
  "Consolas",
  "Fira Code",
  "Hack",
  "Iosevka",
  "JetBrains Mono",
  "Menlo",
  "Monaco",
  "SF Mono",
  "Source Code Pro",
  "Ubuntu Mono",
];

type Cursor = "block" | "bar" | "underline";

const SAMPLE = '$ git status --short && echo "a -> b != c"';

/** The terminals' font and cursor (a change shows in every open terminal), then what happens to the runs agents start. */
export function TerminalSection() {
  const family = useSetting("terminalFontFamily").trim();
  const size = useSetting("terminalFontSize");
  const ligatures = useSetting("terminalLigatures");
  const stored = useSetting("terminalCursorStyle");
  const cursor: Cursor = stored === "bar" || stored === "underline" ? stored : "block";
  const blink = useSetting("terminalCursorBlink");
  const closeRuns = useSetting("closeAgentRunsOnExit");
  const storedIdle = useSetting("agentRunIdleMinutes");
  // A hand-set value not offered stays shown.
  const idle = typeof storedIdle === "number" && storedIdle >= 0 ? storedIdle : AGENT_RUN_IDLE_DEFAULT;
  const idleChoices = AGENT_RUN_IDLE_CHOICES.includes(idle) ? AGENT_RUN_IDLE_CHOICES : [idle, ...AGENT_RUN_IDLE_CHOICES];
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  const setSize = (next: number) => save("terminalFontSize", Math.max(TERMINAL_FONT_SIZES.min, Math.min(TERMINAL_FONT_SIZES.max, next)));
  // A hand-set family not in the list stays offered.
  const families = family && !FAMILIES.includes(family) ? [...FAMILIES, family] : FAMILIES;
  return (
    <>
      <SettingGroup title={l10n.terminal}>
        <SettingRow name={l10n.prefs.fontSize} about={l10n.prefs.fontSizeSubtitle} words="text size zoom" {...defaultOf("terminalFontSize")}>
          <IconButton title={l10n.prefs.fontSmaller} disabled={size <= TERMINAL_FONT_SIZES.min} onClick={() => setSize(size - 1)}>
            <Minus size={14} />
          </IconButton>
          <span className={styles.size} data-setting="terminalFontSize">
            {l10n.prefs.fontPoints(size)}
          </span>
          <IconButton title={l10n.prefs.fontLarger} disabled={size >= TERMINAL_FONT_SIZES.max} onClick={() => setSize(size + 1)}>
            <Plus size={14} />
          </IconButton>
        </SettingRow>
        <SettingRow name={l10n.prefs.terminalFont} about={l10n.prefs.terminalFontSubtitle} words="typeface family monospace" {...defaultOf("terminalFontFamily")}>
          <Select
            label={l10n.prefs.terminalFont}
            value={family}
            options={[{ value: "", label: l10n.prefs.terminalFontDefault }, ...families.map((f) => ({ value: f, label: f }))]}
            onChange={(picked) => save("terminalFontFamily", picked || null)}
          />
        </SettingRow>
        <SettingRow name={l10n.prefs.terminalLigatures} about={l10n.prefs.terminalLigaturesSubtitle} words="ligatures" {...defaultOf("terminalLigatures")}>
          <Switch on={ligatures} label={l10n.prefs.terminalLigatures} data-setting="terminalLigatures" onChange={(on) => save("terminalLigatures", on)} />
        </SettingRow>
        <SettingRow name={l10n.prefs.cursorStyle} about={l10n.prefs.cursorStyleSubtitle} words="cursor style block bar underline" {...defaultOf("terminalCursorStyle")}>
          <Select
            label={l10n.prefs.cursorStyle}
            value={cursor}
            options={[
              { value: "block", label: l10n.prefs.cursorBlock },
              { value: "bar", label: l10n.prefs.cursorBar },
              { value: "underline", label: l10n.prefs.cursorUnderline },
            ]}
            onChange={(picked) => save("terminalCursorStyle", picked)}
          />
        </SettingRow>
        <SettingRow name={l10n.prefs.cursorBlink} about={l10n.prefs.cursorBlinkSubtitle} words="cursor blink" {...defaultOf("terminalCursorBlink")}>
          <Switch on={blink} label={l10n.prefs.cursorBlink} data-setting="terminalCursorBlink" onChange={(on) => save("terminalCursorBlink", on)} />
        </SettingRow>
        <SettingBlock>
          <div
            className={styles.sample}
            data-ligatures={ligatures}
            style={{ fontFamily: fontStack(family), fontSize: size }}
          >
            {SAMPLE}
          </div>
        </SettingBlock>
      </SettingGroup>
      <SettingGroup title={l10n.prefs.agentRuns}>
        <SettingRow name={l10n.prefs.closeAgentRuns} about={l10n.prefs.closeAgentRunsSubtitle} words="dev server run quit" {...defaultOf("closeAgentRunsOnExit")}>
          <Switch on={closeRuns} label={l10n.prefs.closeAgentRuns} data-setting="closeAgentRunsOnExit" onChange={(on) => save("closeAgentRunsOnExit", on)} />
        </SettingRow>
        <SettingRow name={l10n.prefs.agentRunIdle} about={l10n.prefs.agentRunIdleSubtitle} words="dev server run idle stop" {...defaultOf("agentRunIdleMinutes")}>
          <Select
            label={l10n.prefs.agentRunIdle}
            value={String(idle)}
            options={idleChoices.map((minutes) => ({
              value: String(minutes),
              label:
                minutes === 0
                  ? l10n.prefs.agentRunIdleNever
                  : minutes < 60 || minutes % 60 !== 0
                    ? l10n.prefs.durationMinutes(minutes)
                    : l10n.prefs.durationHours(minutes / 60),
            }))}
            onChange={(picked) => save("agentRunIdleMinutes", Number(picked))}
          />
        </SettingRow>
      </SettingGroup>
      {refused && <Refusal>{refused}</Refusal>}
    </>
  );
}
