/** The plugin and page a `plugin:<plugin>/<page>` view names. */
export function pageOfView(view: string): { plugin: string; page: string } | null {
  if (!view.startsWith("plugin:")) return null;
  const [plugin, page] = view.slice("plugin:".length).split("/");
  return plugin && page ? { plugin, page } : null;
}
