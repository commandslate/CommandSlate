// Settings > Plugins, below the built-in ones: the deck panels the open
// workspace's agents made. Each has its switch (kept in plugins/disabled.json),
// Show in deck for the thread on screen, and Delete.
import { Trash2 } from "lucide-react";
import { useState } from "react";

import { pluginSurface } from "../../deck/_lib/layout.ts";
import { l10n } from "../../l10n.ts";
import { deletePlugin, setPluginEnabled, showable, useUserPlugins } from "../../plugins/_lib/userPlugins.ts";
import { showSettings, showSurface, useStore } from "../../store.ts";
import type { UserPluginSummary } from "../../../engine/wire.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";
import styles from "./UserPluginsGroup.module.scss";

export function UserPluginsGroup() {
  const workspaceDir = useStore((s) => s.workspaceDir);
  const threads = useStore((s) => s.threads);
  const onThread = useStore((s) => s.view === "thread" && s.threadId !== null);
  const plugins = useUserPlugins((s) => s.plugins);
  const [deleting, setDeleting] = useState<UserPluginSummary | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  const attempt = (run: () => Promise<void>) => {
    setRefused(null);
    run().catch((e: unknown) => setRefused(e instanceof Error ? e.message : String(e)));
  };

  const rows = () => {
    if (!workspaceDir) return <Note>{l10n.plugins.user.noWorkspace}</Note>;
    if (plugins && plugins.length === 0) return <Note>{l10n.plugins.user.empty}</Note>;
    return (plugins ?? []).map((plugin) => {
      const owner = threads.find((t) => t.id === plugin.createdBy.threadId);
      const madeBy = owner ? l10n.plugins.user.madeBy(owner.title || l10n.untitled) : l10n.plugins.user.madeByGone;
      const canShow = onThread && showable(plugin);
      return (
        <SettingRow
          key={plugin.id}
          name={plugin.name}
          about={
            plugin.broken ? (
              <>
                <span className={styles.line}>{l10n.plugins.user.broken}</span>
                <span className={styles.line}>{l10n.plugins.user.brokenReason(plugin.broken)}</span>
              </>
            ) : (
              <>
                {plugin.description && <span className={styles.line}>{plugin.description}</span>}
                <span className={styles.line}>{madeBy}</span>
              </>
            )
          }
        >
          <div className={styles.controls}>
            <Button
              variant="subtle"
              disabled={!canShow}
              // Only the missing thread is explained; an off or broken plugin says so in its row.
              title={onThread ? undefined : l10n.plugins.user.showNoThread}
              data-action={`plugin-user-show-${plugin.id}`}
              onClick={() => {
                showSettings(false);
                showSurface(pluginSurface(plugin.id));
              }}
            >
              {l10n.plugins.user.show}
            </Button>
            <IconButton title={l10n.plugins.user.delete} aria-label={l10n.plugins.user.delete} data-action={`plugin-user-delete-${plugin.id}`} onClick={() => setDeleting(plugin)}>
              <Trash2 size={16} />
            </IconButton>
            <Switch
              on={plugin.enabled}
              label={plugin.name}
              disabled={!!plugin.broken}
              data-setting={`plugin.user.${plugin.id}`}
              onChange={(on) => attempt(() => setPluginEnabled(plugin.id, on))}
            />
          </div>
        </SettingRow>
      );
    });
  };

  return (
    <>
      <SettingGroup title={l10n.plugins.user.group}>{rows()}</SettingGroup>
      {refused && <Refusal>{refused}</Refusal>}
      {deleting && (
        <Confirm
          title={l10n.plugins.user.deleteTitle(deleting.name)}
          body={l10n.plugins.user.deleteBody}
          action={l10n.plugins.user.deleteConfirm}
          danger
          onConfirm={() => deletePlugin(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}
