// Turning a plugin on and off, and its pages' rows in the thread list: a plugin
// turned on shows every page it has, whatever was hidden before, so turning
// it on is all it takes to see it. A page's row is hidden, never the plugin.
import { pluginPageKey, withPluginShown } from "../../lib/pluginPages.ts";
import { getState, setSetting } from "../../store.ts";
import { loadPlugins } from "./plugins.ts";

const hiddenNow = (): string[] => {
  const stored = getState().settings.hiddenPluginPages;
  return Array.isArray(stored) ? stored.filter((v): v is string => typeof v === "string") : [];
};

/** Clears [plugin]'s hidden pages, when it has any. */
export async function showPluginPages(plugin: string): Promise<void> {
  const hidden = hiddenNow();
  const next = withPluginShown(hidden, plugin);
  if (next.length !== hidden.length) await setSetting("hiddenPluginPages", next);
}

/** Turns [plugin] on or off; on, its pages all show in the thread list. */
export async function setPluginOn(plugin: string, on: boolean): Promise<void> {
  await window.commandslate.setPluginEnabled(plugin, on);
  if (on) await showPluginPages(plugin);
}

/**
 * Shows or hides one page's row (`<plugin>/<page>`). Shown on a plugin that is
 * off turns the plugin on, since its row is not there otherwise.
 */
export async function setPluginPageShown(plugin: string, page: string, shown: boolean, pluginOn: boolean): Promise<void> {
  const key = pluginPageKey(plugin, page);
  const others = hiddenNow().filter((each) => each !== key);
  if (shown && !pluginOn) {
    await window.commandslate.setPluginEnabled(plugin, true);
    await loadPlugins();
  }
  await setSetting("hiddenPluginPages", shown ? others : [...others, key]);
}

/** Shows or hides one page's row under [space] alone (`<plugin>/<page>@<space>`); the other spaces keep theirs. */
export async function setPluginPageShownIn(plugin: string, page: string, space: string, shown: boolean): Promise<void> {
  const key = pluginPageKey(plugin, page, space);
  const others = hiddenNow().filter((each) => each !== key);
  await setSetting("hiddenPluginPages", shown ? others : [...others, key]);
}
