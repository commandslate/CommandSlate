import { useSetting } from "../../lib/settings.ts";
import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { useWorkspaceSettings } from "../_lib/useWorkspaceSettings.ts";
import { PromptSetting } from "./PromptSetting.tsx";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";

/** In days; 0 is never. */
const QUIET_DAYS = [0, 7, 14, 30, 60, 90];

/** Which finished threads leave the list by themselves (shelf1); the app's, for every space. */
function TidyGroup() {
  const can = useStore((s) => s.status?.capabilities?.includes("shelf1") ?? false);
  const merged = useSetting("tidyMergedThreads");
  const quiet = useSetting("tidyQuietDays");
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  if (!can) return null;
  const words = l10n.shelf;
  // One written by hand is offered as it stands.
  const days = QUIET_DAYS.includes(quiet) ? QUIET_DAYS : [...QUIET_DAYS, quiet].sort((a, b) => a - b);
  return (
    <SettingGroup title={words.settings} note={words.settingsNote}>
      <SettingRow name={words.settingsMerged} about={words.settingsMergedAbout} words="tidy away merged finished hide clean" {...defaultOf("tidyMergedThreads")}>
        <Switch on={merged} label={words.settingsMerged} data-setting="tidyMergedThreads" onChange={(on) => save("tidyMergedThreads", on)} />
      </SettingRow>
      <SettingRow name={words.settingsQuiet} about={words.settingsQuietAbout} words="tidy away quiet idle old days hide" {...defaultOf("tidyQuietDays")}>
        <Select
          label={words.settingsQuiet}
          value={String(quiet)}
          options={days.map((n) => ({ value: String(n), label: n === 0 ? words.settingsNever : words.settingsDays(n) }))}
          onChange={(picked) => save("tidyQuietDays", Number(picked))}
        />
      </SettingRow>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}

/** How this workspace's threads are named and how their pull requests are written. */
export function ThreadsSection() {
  const settings = useWorkspaceSettings();
  return (
    <>
      <TidyGroup />
      {!settings.ready && <Note>{settings.open ? l10n.settingsWorkspaceLoading : l10n.settingsWorkspaceNoWorkspace}</Note>}
      <SettingGroup title={l10n.settingsThreadNaming} workspace>
        <PromptSetting
          name={l10n.settingsThreadNamerTitle}
          about={l10n.settingsThreadNamerSubtitle}
          customNote={l10n.settingsThreadNamerCustom}
          stored={settings.text("thread_namer_prompt")}
          builtIn={settings.defaults.thread_namer_prompt ?? ""}
          disabled={!settings.ready}
          setting="thread_namer_prompt"
          onSave={(value) => settings.save("thread_namer_prompt", value)}
        />
      </SettingGroup>
      <SettingGroup title={l10n.settingsPrText} workspace>
        <PromptSetting
          name={l10n.settingsPrTextTitle}
          about={l10n.settingsPrTextSubtitle}
          customNote={l10n.settingsPrTextCustom}
          stored={settings.text("pr_text_prompt")}
          builtIn={settings.defaults.pr_text_prompt ?? ""}
          disabled={!settings.ready}
          setting="pr_text_prompt"
          onSave={(value) => settings.save("pr_text_prompt", value)}
        />
      </SettingGroup>
      {settings.refused && <Refusal>{settings.refused}</Refusal>}
    </>
  );
}
