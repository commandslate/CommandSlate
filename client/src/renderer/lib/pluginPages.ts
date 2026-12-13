// Installed plugins' pages kept out of the thread list: the `hiddenPluginPages`
// setting, each as `<plugin>/<page>` (hidden in every space) or
// `<plugin>/<page>@<space>` (hidden under that space alone, by its name, which
// never changes). Every page not named shows.

/** The setting's key for [page] of [plugin]; with [space], for that space alone. */
export const pluginPageKey = (plugin: string, page: string, space?: string): string => (space === undefined ? `${plugin}/${page}` : `${plugin}/${page}@${space}`);

/** Whether [page] of [plugin] shows under [space]: hidden neither everywhere nor there. */
export const pluginPageShownIn = (hidden: readonly string[], plugin: string, page: string, space: string): boolean =>
  !hidden.includes(pluginPageKey(plugin, page)) && !hidden.includes(pluginPageKey(plugin, page, space));

/** [hidden] without [plugin]'s pages, in every space: what a plugin turned on shows with. */
export const withPluginShown = (hidden: readonly string[], plugin: string): string[] => hidden.filter((key) => !key.startsWith(`${plugin}/`));
