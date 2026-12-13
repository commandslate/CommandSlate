import { PanelRight } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { PluginPanel } from "../../plugins/LazyPluginPanel.ts";
import { pluginIcon } from "../../plugins/_lib/icons.ts";
import { openPluginInDeck, showable, useUserPlugins } from "../../plugins/_lib/userPlugins.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./SidebarPlugins.module.scss";

/**
 * The plugins its agents placed in the sidebar (`placement: "sidebar"`), last
 * in the Elsewhere fold whichever thread is open: each its icon, name and Open in
 * deck, over the same A2UI panel a deck tab draws. Nothing when there are
 * none; a plugin switched off or broken is left out, as Settings > Plugins says why.
 */
export function SidebarPlugins() {
  const plugins = useUserPlugins((s) => s.plugins);
  const placed = (plugins ?? []).filter((m) => m.placement === "sidebar" && showable(m));
  if (placed.length === 0) return null;
  return (
    <div className={styles.plugins} data-panel="sidebar-plugins">
      {placed.map((plugin) => {
        const Icon = pluginIcon(plugin.icon);
        return (
          <section key={plugin.id} className={styles.plugin} data-plugin={plugin.id}>
            <div className={styles.head}>
              <Icon size={13} className={styles.icon} />
              <span className={styles.name}>{plugin.name}</span>
              <IconButton className={styles.open} title={l10n.plugins.user.chatOpenInDeck} data-action="sidebar-plugin-open-in-deck" onClick={() => openPluginInDeck(plugin.id)}>
                <PanelRight size={13} />
              </IconButton>
            </div>
            <PluginPanel pluginId={plugin.id} inSidebar />
          </section>
        );
      })}
    </div>
  );
}
