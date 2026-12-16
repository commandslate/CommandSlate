// Settings > Plugins: the plugins installed from the catalog, then the deck
// panels the workspace's agents made.
import { InstalledPluginsGroup } from "./InstalledPluginsGroup.tsx";
import { UserPluginsGroup } from "./UserPluginsGroup.tsx";

export function PluginsSection() {
  return (
    <>
      <InstalledPluginsGroup />
      <UserPluginsGroup />
    </>
  );
}
