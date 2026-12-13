import { l10n } from "../../l10n.ts";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useWorkspaceSettings } from "../_lib/useWorkspaceSettings.ts";
import { PromptSetting } from "./PromptSetting.tsx";
import { SettingGroup } from "./SettingRow.tsx";

/** How this workspace's threads are named and how their pull requests are written. */
export function ThreadsSection() {
  const settings = useWorkspaceSettings();
  return (
    <>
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
