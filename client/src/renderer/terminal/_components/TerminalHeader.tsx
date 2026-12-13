import { Ellipsis, Maximize2, Minimize2, Play, Plus, X } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { toggleRunTools, useRunTools } from "../../run/_lib/runTools.ts";
import { closeTerminals, hideTerminalPanel, newTerminal, toggleTerminalMax, useStore } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import type { TerminalEntry } from "../TerminalPanel.tsx";
import styles from "./TerminalHeader.module.scss";
import { TerminalName } from "./TerminalName.tsx";

/** The panel's header: the terminal in use, then New terminal, the options, Maximize and Hide. */
export function TerminalHeader(props: { selected: TerminalEntry | undefined; all: TerminalEntry[]; renaming: boolean; onRenaming: (on: boolean) => void }) {
  const { selected, all } = props;
  const maximized = useStore((s) => s.terminalMax);
  const runToolsOffered = useStore((s) => s.status?.capabilities?.includes("runt1") ?? false);
  const runToolsOpen = useRunTools((s) => s.open);
  const exited = all.filter((e) => e.exited).map((e) => e.id);
  return (
    <div className={styles.header}>
      <div className={styles.lead}>
        {selected ? <TerminalName entry={selected} renaming={props.renaming} onRenaming={props.onRenaming} /> : <span className={styles.none}>{l10n.terminalsEmpty}</span>}
      </div>
      {runToolsOffered && (
        <IconButton title={runToolsOpen ? l10n.runToolsHide : l10n.runToolsShow} aria-pressed={runToolsOpen} data-action="toggle-run-tools" onClick={toggleRunTools}>
          <Play size={14} />
        </IconButton>
      )}
      <IconButton title={l10n.newTerminal} data-action="new-terminal" onClick={() => void newTerminal()}>
        <Plus size={15} />
      </IconButton>
      <Menu
        right
        trigger={(open, toggle) => (
          <IconButton title={l10n.terminalsOptions} aria-expanded={open} data-action="terminal-options" onClick={toggle}>
            <Ellipsis size={15} />
          </IconButton>
        )}
      >
        {(close) => (
          <>
            <MenuItem disabled={!selected} onClick={() => (close(), void newTerminal(selected?.id))}>
              {l10n.terminalSplit}
            </MenuItem>
            <MenuSeparator />
            <MenuItem disabled={exited.length === 0} onClick={() => (close(), void closeTerminals(exited))}>
              {l10n.terminalsCloseExited}
            </MenuItem>
            <MenuItem danger disabled={all.length === 0} onClick={() => (close(), void closeTerminals(all.map((e) => e.id)))}>
              {l10n.terminalsCloseAll}
            </MenuItem>
          </>
        )}
      </Menu>
      <IconButton title={maximized ? l10n.terminalRestore : l10n.terminalMaximize} aria-pressed={maximized} data-action="maximize-terminal" onClick={toggleTerminalMax}>
        {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
      </IconButton>
      <IconButton title={l10n.terminalsHide} data-action="hide-terminal" onClick={hideTerminalPanel}>
        <X size={15} />
      </IconButton>
    </div>
  );
}
