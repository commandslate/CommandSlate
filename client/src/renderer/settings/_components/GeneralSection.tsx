import { AppearanceSection } from "./AppearanceSection.tsx";
import { SettingPart } from "./SettingRow.tsx";

/** Settings > Interface (id "general", kept for deep links): how the app looks and how its menus open. Notifications are a page of their own. */
export function GeneralSection() {
  return (
    <SettingPart id="appearance">
      <AppearanceSection />
    </SettingPart>
  );
}
