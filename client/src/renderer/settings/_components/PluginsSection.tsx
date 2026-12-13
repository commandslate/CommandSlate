// Settings > Plugins: the plugins that ship inside CommandSlate, each with an
// on/off switch and its own version. Deploy plugins and the default-on ones keep the off set; the rest keep
// the on set. Below them, the deck panels the workspace's agents made.
import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useSave } from "../_lib/useSave.ts";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";
import { InstalledPluginsGroup } from "./InstalledPluginsGroup.tsx";
import { UserPluginsGroup } from "./UserPluginsGroup.tsx";

type Store = "disabledDeployPlugins" | "disabledBuiltInPlugins" | "enabledBuiltInPlugins";

/** In Settings order, with the set each one is kept in. */
const PLUGINS: { id: string; label: string; version: string; about: string; store: Store }[] = [
  { id: "cloudflare", label: "Cloudflare", version: "1.5.0", about: l10n.plugins.cloudflare, store: "disabledDeployPlugins" },
  { id: "vercel", label: "Vercel", version: "1.0.0", about: l10n.plugins.vercel, store: "disabledDeployPlugins" },
];

const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** With no saved set, both deploy plugins are off. */
const DEFAULT_DISABLED_DEPLOY_PLUGINS = ["cloudflare", "vercel"];

/** A store's set as saved, or its default when it was never saved. */
const stored = (settings: Record<string, unknown>, store: Store): string[] =>
  store === "disabledDeployPlugins" && !Array.isArray(settings[store]) ? DEFAULT_DISABLED_DEPLOY_PLUGINS : names(settings[store]);

export function PluginsSection() {
  const settings = useStore((s) => s.settings);
  const { refused, save } = useSave();

  const enabled = (plugin: (typeof PLUGINS)[number]) => {
    const set = stored(settings, plugin.store);
    return plugin.store === "enabledBuiltInPlugins" ? set.includes(plugin.id) : !set.includes(plugin.id);
  };
  const setEnabled = (plugin: (typeof PLUGINS)[number], on: boolean) => {
    const set = new Set(stored(settings, plugin.store));
    // The on set gains an enabled plugin; an off set loses it.
    if (on === (plugin.store === "enabledBuiltInPlugins")) set.add(plugin.id);
    else set.delete(plugin.id);
    save(plugin.store, [...set].sort());
  };

  return (
    <>
      <SettingGroup title={l10n.plugins.builtIn}>
        {PLUGINS.map((plugin) => {
          const name = l10n.plugins.labelVersion(plugin.label, plugin.version);
          return (
            <SettingRow key={plugin.id} name={name} about={plugin.about}>
              <Switch on={enabled(plugin)} label={name} data-setting={`plugin.${plugin.id}`} onChange={(on) => setEnabled(plugin, on)} />
            </SettingRow>
          );
        })}
      </SettingGroup>
      {refused && <Refusal>{refused}</Refusal>}
      <InstalledPluginsGroup />
      <UserPluginsGroup />
    </>
  );
}
