import { FilePen } from "lucide-react";

import { useChatDiffLook } from "../../chat/_lib/chatDiffs.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { ChangeCount } from "../../ui/ChangeCount.tsx";
import { DiffBlock } from "../../ui/DiffBlock.tsx";
import {
  DIFF_DENSITIES,
  DIFF_HEIGHTS,
  DIFF_MARKS,
  DIFF_PRESET_NAMES,
  diffPresetLook,
  diffPresetOf,
  storedDiffLook,
  type DiffDensity,
  type DiffHeight,
  type DiffLook,
  type DiffMarks,
} from "../../ui/diffLook.ts";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useSave } from "../_lib/useSave.ts";
import styles from "./ChatDiffsGroup.module.scss";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

const SAMPLE_PATH = "src/settings.ts";

/** An edit that shows every part a look changes: the file's names, two hunks, lines added and removed, an empty one and one too long for the block. */
const SAMPLE = `--- a/${SAMPLE_PATH}
+++ b/${SAMPLE_PATH}
@@ -1,7 +1,9 @@
 import { readFile } from "node:fs/promises";

-const DEFAULTS = { retries: 3 };
+const DEFAULTS = { retries: 5, verbose: false };
+
+/** Read once at start; a key the file leaves out keeps its default. */
 export async function loadSettings(path: string) {
   const text = await readFile(path, "utf8");
-  return JSON.parse(text);
+  return { ...DEFAULTS, ...JSON.parse(text) };
 }
@@ -24,3 +26,3 @@
 export function describe(settings: Settings): string {
-  return "retries " + settings.retries;
+  return \`retries \${settings.retries}, verbose \${settings.verbose ? "on" : "off"}, read from \${settings.path ?? "the defaults"}\`;
 }
`;

/** The switches, in the order their rows stand. */
const FLAGS = ["numbers", "colors", "wrap", "headers"] as const;

/**
 * Settings > Chat > Chat diffs: an edit step drawn open as the chat
 * draws it, over what its diff shows and how. Every change is stored as it
 * is made, and the diffs in every chat follow.
 */
export function ChatDiffsGroup() {
  const look = useChatDiffLook();
  const { refused, save } = useSave();
  const preset = diffPresetOf(look);
  const words = l10n.prefs.chatDiffs;
  const write = (next: DiffLook) => save("chatDiffs", storedDiffLook(next));
  return (
    <SettingGroup
      title={words.title}
      action={
        <span className={styles.presets} role="group" aria-label={words.layout}>
          <span className={styles.presetsLabel}>{words.layout}</span>
          {DIFF_PRESET_NAMES.map((name) => (
            <Button key={name} variant="subtle" aria-pressed={preset === name} data-diff-preset={name} onClick={() => write(diffPresetLook(name, look))}>
              {words.presets[name]}
            </Button>
          ))}
        </span>
      }
    >
      <SettingBlock about={words.note}>
        <div className={styles.preview} role="img" aria-label={words.preview} data-diff-preview>
          <div className={styles.step}>
            <FilePen size={15} className={styles.icon} />
            <span className={styles.verb}>{words.sampleVerb}</span>
            <span className={styles.detail}>{SAMPLE_PATH}</span>
            <ChangeCount added={5} removed={3} />
          </div>
          <div className={styles.body}>
            <DiffBlock diff={SAMPLE} path={SAMPLE_PATH} look={look} />
          </div>
        </div>
      </SettingBlock>
      {FLAGS.map((flag) => (
        <SettingRow key={flag} name={words[flag]} about={words.about[flag]}>
          <Switch on={look[flag]} label={words[flag]} data-setting={`chatDiffs.${flag}`} onChange={(on) => write({ ...look, [flag]: on })} />
        </SettingRow>
      ))}
      <SettingRow name={words.marks} about={words.about.marks}>
        <Select<DiffMarks> label={words.marks} value={look.marks} options={DIFF_MARKS.map((value) => ({ value, label: words.markNames[value] }))} onChange={(marks) => write({ ...look, marks })} />
      </SettingRow>
      <SettingRow name={words.density} about={words.about.density}>
        <Select<DiffDensity>
          label={words.density}
          value={look.density}
          options={DIFF_DENSITIES.map((value) => ({ value, label: words.densities[value] }))}
          onChange={(density) => write({ ...look, density })}
        />
      </SettingRow>
      <SettingRow name={words.height} about={words.about.height}>
        <Select<DiffHeight> label={words.height} value={look.height} options={DIFF_HEIGHTS.map((value) => ({ value, label: words.heights[value] }))} onChange={(height) => write({ ...look, height })} />
      </SettingRow>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}
