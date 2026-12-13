// Installed plugins' items in one of the app's right-click menus, after its
// own: a rule, then a row under each plugin's name that opens its items. They
// are MenuSub and MenuItem rows, so a native menu (macOS) has them too, and
// the keyboard reaches them as it does the app's. And the icon buttons
// plugins put on a thread row, shown while it is pointed at or focused.
import type { MouseEvent, ReactNode } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import type { MenuPlace } from "../../../shared/plugins.ts";
import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { deckCheckouts, getState } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { MenuItem, MenuSeparator, MenuSub } from "../../ui/Menu.tsx";
import { PluginIcon } from "../_lib/iconSpec.tsx";
import { pluginsState, usePlugins } from "../_lib/plugins.ts";
import { chooseMenuItem, chooseRowAction, menuGroups, rowActions, threadTarget, type MenuTarget } from "../_lib/points.ts";

export { threadTarget };

const ICON = 14;

/**
 * A file named in a chat as a target, its path as the workspace has it
 * (`<repo>/<path in it>`, as the Explorer names it). An absolute path in one
 * of the open checkouts is made so; one outside them is no target.
 */
export function fileTarget(written: string): MenuTarget | null {
  const path = written.replace(/\\/g, "/");
  const checkouts = deckCheckouts(getState()).map((c) => ({ repo: leaf(c.folder), root: c.path.replace(/\\/g, "/").replace(/\/$/, "") }));
  if (/^(\/|~|[A-Za-z]:)/.test(path)) {
    const inside = checkouts.find((c) => path.toLowerCase().startsWith(`${c.root.toLowerCase()}/`));
    return inside ? { kind: "file", path: `${inside.repo}/${path.slice(inside.root.length + 1)}`, repo: inside.repo } : null;
  }
  const clean = path.replace(/^\.\//, "");
  const repo = checkouts.find((c) => clean.startsWith(`${c.repo}/`))?.repo ?? null;
  return { kind: "file", path: clean, repo };
}

/**
 * The rows plugins add to a menu at [where] on [target] (none for no
 * target): spread them at the end of the menu's children.
 */
export function usePluginMenuItems(where: MenuPlace, target: MenuTarget | null): ReactNode[] {
  const installed = usePlugins((s) => s.installed);
  const stalled = usePlugins((s) => s.stalled);
  if (!target) return [];
  const groups = menuGroups({ installed, stalled }, where, target);
  if (groups.length === 0) return [];
  return [
    <MenuSeparator key="plugins:rule" />,
    ...groups.map((group) => (
      <MenuSub key={`plugin:${group.plugin}`} label={group.name} icon={<PluginIcon icon={group.icon ?? "puzzle"} size={ICON} />} data-action={`plugin-menu:${group.plugin}`}>
        {group.items.map((item) => (
          <MenuItem
            key={item.id}
            icon={item.icon ? <PluginIcon icon={item.icon} size={ICON} /> : undefined}
            data-action={`plugin:${group.plugin}/${item.id}`}
            onClick={() => void chooseMenuItem(group, item.id, where)}
          >
            {item.title}
          </MenuItem>
        ))}
      </MenuSub>
    )),
  ];
}

/** The plugins' icon buttons on a thread's row, in a [className] the row lays out; nothing when none has one. */
export function PluginRowActions(props: { thread: ThreadRecord; className?: string }) {
  const installed = usePlugins((s) => s.installed);
  const stalled = usePlugins((s) => s.stalled);
  const actions = rowActions({ installed, stalled });
  if (actions.length === 0) return null;
  // A click here is the button's own: it neither opens the thread nor starts a drag.
  const own = (e: MouseEvent) => e.stopPropagation();
  return (
    <span className={props.className} data-plugin-row-actions onClick={own} onDoubleClick={own} onMouseDown={own}>
      {actions.map((row) => {
        const words = l10n.plugins.points.button(row.action.title, row.name);
        return (
          <IconButton
            key={`${row.plugin}/${row.action.id}`}
            aria-label={words}
            title={words}
            data-action={`plugin-row:${row.plugin}/${row.action.id}`}
            onClick={() => chooseRowAction(pluginsState(), row, threadTarget(props.thread))}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <PluginIcon icon={row.action.icon} size={ICON} />
          </IconButton>
        );
      })}
    </span>
  );
}
