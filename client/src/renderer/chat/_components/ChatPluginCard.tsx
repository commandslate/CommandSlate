import { PanelRight } from "lucide-react";
import { useEffect, useState } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { PluginPanel } from "../../plugins/LazyPluginPanel.ts";
import { pluginIcon } from "../../plugins/_lib/icons.ts";
import { loadUserPlugins, openPluginInDeck, showable, useUserPlugins } from "../../plugins/_lib/userPlugins.ts";
import { POPPED_WINDOW } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Note } from "../../ui/Text.tsx";
import styles from "./ChatPluginCard.module.scss";
import { ToolStep } from "./ToolStep.tsx";

/**
 * A plugin its agent saved into the chat (`placement: "chat"`), drawn live at
 * its latest save: its icon and name, Open in deck, and the same A2UI panel
 * a deck tab draws, with the same checks, typing saves and actions. Before
 * the plugins list is read (or reread for a plugin it lacks), or once the plugin is
 * saved as a deck tab, the plain step shows instead; a plugin that cannot be
 * drawn says why in a line.
 */
export function ChatPluginCard(props: { step: ChatMessage; pluginId: string }) {
  const { step, pluginId } = props;
  const list = useUserPlugins((s) => s.plugins);
  const plugin = list?.find((m) => m.id === pluginId);
  // A save the list has not caught up with yet is read again before the card calls the plugin deleted.
  const [reread, setReread] = useState<"no" | "reading" | "done">("no");
  const missing = !!list && !plugin;
  useEffect(() => {
    if (!missing || reread !== "no") return;
    setReread("reading");
    void loadUserPlugins().finally(() => setReread("done"));
  }, [missing, reread]);
  if (!list || (plugin && plugin.placement !== "chat") || (!plugin && reread !== "done")) return <ToolStep message={step} />;
  const Icon = pluginIcon(plugin?.icon);
  const body = !plugin ? (
    <Note>{l10n.plugins.user.chatGone}</Note>
  ) : !plugin.enabled ? (
    <Note>{l10n.plugins.user.chatOff(plugin.name)}</Note>
  ) : plugin.broken ? (
    <Note>
      {l10n.plugins.user.broken}
      <br />
      {l10n.plugins.user.brokenReason(plugin.broken)}
    </Note>
  ) : (
    <PluginPanel pluginId={pluginId} inChat />
  );
  return (
    <div className={styles.frame} data-item="chat-plugin" data-plugin={pluginId}>
      <div className={styles.card}>
        <div className={styles.head}>
          <div className={styles.title}>
            <Icon size={16} className={styles.icon} />
            <span className={styles.name}>{plugin?.name ?? pluginId}</span>
          </div>
          {showable(plugin) && !POPPED_WINDOW && (
            <Button variant="subtle" data-action="chat-plugin-open-in-deck" onClick={() => openPluginInDeck(pluginId)}>
              <PanelRight size={14} />
              {l10n.plugins.user.chatOpenInDeck}
            </Button>
          )}
        </div>
        <div className={styles.body}>{body}</div>
      </div>
    </div>
  );
}
