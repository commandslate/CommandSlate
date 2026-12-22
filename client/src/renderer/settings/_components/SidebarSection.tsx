import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { pluginPageKey } from "../../lib/pluginPages.ts";
import { SIDEBAR_ROWS, useHiddenPluginPages, useSidebarRows, type SidebarRow } from "../../lib/settings.ts";
import { usePlugins } from "../../plugins/_lib/plugins.ts";
import { setPluginPageShown } from "../../plugins/_lib/switches.ts";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useSave } from "../_lib/useSave.ts";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";
import { SubThreadRowsGroup } from "./SubThreadRowsGroup.tsx";
import { ThreadRowsGroup } from "./ThreadRowsGroup.tsx";

const ROW_NAMES: Record<SidebarRow, string> = {
  team: l10n.prefs.sidebarTeam,
};

/**
 * A row for each installed plugin's page that has one in the thread list:
 * shown while its plugin is on and the page is not hidden. Turning one on turns
 * its plugin on too; turning it off hides the row and leaves the plugin running.
 */
function PluginPageRows() {
  const installed = usePlugins((s) => s.installed);
  const hidden = useHiddenPluginPages();
  const [refused, setRefused] = useState<string | null>(null);
  const pages = (installed ?? []).flatMap((p) => (p.manifest.contributes?.pages ?? []).filter((page) => page.sidebar !== false).map((page) => ({ p, page })));
  return (
    <>
      {pages.map(({ p, page }) => {
        const plugin = p.manifest.id;
        const shown = p.enabled && !hidden.includes(pluginPageKey(plugin, page.id));
        const set = (on: boolean) => {
          setRefused(null);
          setPluginPageShown(plugin, page.id, on, p.enabled).catch((e: Error) => setRefused(e.message));
        };
        return (
          <SettingRow key={`${plugin}/${page.id}`} name={page.title} about={l10n.prefs.sidebarPluginPage(p.manifest.name, p.enabled)}>
            <Switch on={shown} label={page.title} data-setting={`pluginPages.${plugin}/${page.id}`} onChange={set} />
          </SettingRow>
        );
      })}
      {refused && <Refusal>{refused}</Refusal>}
    </>
  );
}

/** Settings > Sidebar: which views have a row in it, and how its thread and sub-thread rows are laid out. */
export function SidebarSection() {
  const rows = useSidebarRows();
  const { refused, save } = useSave();
  const setRow = (row: SidebarRow, on: boolean) =>
    save(
      "sidebarRows",
      SIDEBAR_ROWS.filter((each) => (each === row ? on : rows.includes(each))),
    );
  return (
    <>
      <SettingGroup title={l10n.prefs.sidebarViews} note={l10n.prefs.sidebarNote} compact>
        {SIDEBAR_ROWS.map((row) => (
          <SettingRow key={row} name={ROW_NAMES[row]}>
            <Switch on={rows.includes(row)} label={ROW_NAMES[row]} data-setting={`sidebarRows.${row}`} onChange={(on) => setRow(row, on)} />
          </SettingRow>
        ))}
        <PluginPageRows />
        {refused && <Refusal>{refused}</Refusal>}
      </SettingGroup>
      {/* Thread menus deep-link here: `sidebar#threadRows`. */}
      <div data-settings-part="threadRows">
        <ThreadRowsGroup />
      </div>
      <div data-settings-part="subThreadRows">
        <SubThreadRowsGroup />
      </div>
    </>
  );
}
