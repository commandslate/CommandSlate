import { X } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { closeTerminal, newTerminal, showTerminal, unsplitTerminal } from "../../store.ts";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { usePluginMenuItems } from "../../plugins/_components/PluginMenuItems.tsx";
import type { TerminalEntry } from "../TerminalPanel.tsx";
import styles from "./TerminalList.module.scss";
import { TerminalName } from "./TerminalName.tsx";

/** Where a row sits on its group's tree line. */
type Tree = "first" | "middle" | "last";

/** The list beside the terminals: a row each, those split together joined by a tree line. */
export function TerminalList(props: {
  groups: TerminalEntry[][];
  selectedId: string | null;
  /** The terminals on screen: the selected one's group. */
  onScreen: string[];
  renaming: string | null;
  onRenaming: (id: string | null) => void;
}) {
  return (
    <div className={styles.list} role="listbox" aria-label={l10n.terminal}>
      {props.groups.map((group) =>
        group.map((entry, at) => (
          <Row
            key={entry.id}
            entry={entry}
            tree={group.length < 2 ? undefined : at === 0 ? "first" : at === group.length - 1 ? "last" : "middle"}
            selected={entry.id === props.selectedId}
            onScreen={props.onScreen.includes(entry.id)}
            renaming={props.renaming === entry.id}
            onRenaming={(on) => props.onRenaming(on ? entry.id : null)}
          />
        )),
      )}
    </div>
  );
}

/** A terminal's row; a right-click opens its menu where the pointer is. */
function Row(props: { entry: TerminalEntry; tree: Tree | undefined; selected: boolean; onScreen: boolean; renaming: boolean; onRenaming: (on: boolean) => void }) {
  const { entry } = props;
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const pluginItems = usePluginMenuItems("terminal", menuAt ? { kind: "terminal", id: entry.id, title: entry.name } : null);
  return (
    <>
      <div
        className={styles.row}
        role="option"
        aria-selected={props.selected}
        data-on-screen={props.onScreen}
        data-terminal-row={entry.id}
        onClick={() => showTerminal(entry.id)}
        onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
      >
        {props.tree && <i className={styles.tree} data-tree={props.tree} />}
        <span className={styles.name}>
          <TerminalName entry={entry} renaming={props.renaming} onRenaming={props.onRenaming} />
        </span>
        {entry.exited && <span className={styles.exited}>{entry.exitCode === undefined ? l10n.terminalExited : l10n.terminalExitedWith(entry.exitCode)}</span>}
        <button className={styles.close} title={l10n.closeTerminal} data-action="close-terminal" onClick={(e) => (e.stopPropagation(), void closeTerminal(entry.id, true))}>
          <X size={12} />
        </button>
      </div>
      {/* The context menu shuts itself on any click inside it. */}
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="terminal-menu">
          <MenuItem data-action="split-terminal" onClick={() => void newTerminal(entry.id)}>
            {l10n.terminalSplit}
          </MenuItem>
          {props.tree && (
            <MenuItem data-action="unsplit-terminal" onClick={() => unsplitTerminal(entry.id)}>
              {l10n.terminalUnsplit}
            </MenuItem>
          )}
          <MenuItem data-action="rename-terminal" onClick={() => props.onRenaming(true)}>
            {l10n.terminalRename}
          </MenuItem>
          <MenuSeparator />
          <MenuItem danger data-action="close-terminal-menu" onClick={() => void closeTerminal(entry.id, true)}>
            {l10n.closeTerminal}
          </MenuItem>
          {pluginItems}
        </ContextMenu>
      )}
    </>
  );
}
