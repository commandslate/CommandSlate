import { useSetting } from "../../lib/settings.ts";
import { l10n } from "../../l10n.ts";
import { showSettings } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { DiagnosticsSection } from "./DiagnosticsSection.tsx";
import { SettingAdvanced, SettingGroup, SettingPart, SettingRow } from "./SettingRow.tsx";

/** Privacy & Diagnostics: screen sharing, then recorded failures, then the local event log folded under Advanced. */
export function PrivacySection() {
  const eventLog = useSetting("eventLogEnabled");
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  const logReset = defaultOf("eventLogEnabled");
  return (
    <>
      <SettingPart id="privacy">
        <SettingGroup title={l10n.prefs.screenSharing}>
          {/* A named account never shows its email, so naming them is how emails stay off a stream. */}
          <SettingRow name={l10n.prefs.nameAccounts} about={l10n.prefs.nameAccountsSubtitle} words="streaming recording content creator hide email account names">
            <Button variant="subtle" data-action="privacy-name-accounts" onClick={() => showSettings(true, "connections#integrations")}>
              {l10n.prefs.nameAccountsAction}
            </Button>
          </SettingRow>
        </SettingGroup>
      </SettingPart>
      <SettingPart id="diagnostics" title={l10n.settingsParts.diagnostics}>
        <DiagnosticsSection />
        <SettingAdvanced changed={logReset.changed}>
          <SettingGroup>
            {/* The subtitle says what is written now, and that nothing is sent. */}
            <SettingRow name={l10n.prefs.eventLogTitle} about={eventLog ? l10n.prefs.eventLogOn : l10n.prefs.eventLogOff} words="event log logging" {...logReset}>
              <Switch on={eventLog} label={l10n.prefs.eventLogTitle} data-setting="eventLogEnabled" onChange={(on) => save("eventLogEnabled", on)} />
            </SettingRow>
          </SettingGroup>
        </SettingAdvanced>
      </SettingPart>
      {refused && <Refusal>{refused}</Refusal>}
    </>
  );
}
