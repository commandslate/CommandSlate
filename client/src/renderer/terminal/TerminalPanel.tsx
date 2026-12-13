// The terminal panel across the window's foot, laid out as an editor's is: a
// header with the terminal in use and the panel's actions, Run Tools at the
// left when shown, the terminals themselves, and beside them a list once
// there is more than one. Terminals
// split together share the screen. Each is a PTY the engine holds, so it
// outlives this window and reattaches with its scrollback.
import { useState } from "react";

import type { SessionInfo } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { useRunTools } from "../run/_lib/runTools.ts";
import { RunTools } from "../run/RunTools.tsx";
import { showTerminal, useStore } from "../store.ts";
import { cx } from "../ui/cx.ts";
import { Panel } from "../ui/Panel.tsx";
import { Splitter } from "../ui/Splitter.tsx";
import { Note } from "../ui/Text.tsx";
import { TerminalHeader } from "./_components/TerminalHeader.tsx";
import { TerminalList } from "./_components/TerminalList.tsx";
import styles from "./TerminalPanel.module.scss";
import { TerminalView } from "./TerminalView.tsx";

/** One terminal as the header and the list name it. */
export type TerminalEntry = { id: string; name: string; exited: boolean; exitCode?: number; cwd?: string };

/** The operator's name for it, else what an AI CLI in it calls it, else its own. */
function entryOf(id: string, sessions: SessionInfo[], names: Record<string, string>, titles: Record<string, string>): TerminalEntry {
  const session = sessions.find((s) => s.sessionId === id);
  return { id, name: names[id] ?? titles[id] ?? (session?.label || l10n.terminal), exited: session ? !session.running : false, exitCode: session?.exitCode, cwd: session?.cwd };
}

export function TerminalPanel() {
  const groups = useStore((s) => s.terminalGroups);
  const terminalId = useStore((s) => s.terminalId);
  const sessions = useStore((s) => s.sessions);
  const names = useStore((s) => s.terminalNames);
  const titles = useStore((s) => s.terminalTitles);
  const listWidth = useStore((s) => s.sizes.terminalList);
  const runToolsWidth = useStore((s) => s.sizes.runTools);
  const runToolsOpen = useRunTools((s) => s.open);
  // The list's row asks for a rename; the header takes it when there is no list.
  const [renaming, setRenaming] = useState<string | null>(null);

  const entries = groups.map((group) => group.map((id) => entryOf(id, sessions, names, titles)));
  const all = entries.flat();
  const selected = all.find((e) => e.id === terminalId);
  const onScreen = groups.find((g) => terminalId !== null && g.includes(terminalId)) ?? [];
  const listed = all.length > 1;
  return (
    <Panel className={styles.panel}>
      <TerminalHeader selected={selected} all={all} renaming={!listed && renaming === selected?.id} onRenaming={(on) => setRenaming(on && selected ? selected.id : null)} />
      <div className={styles.body}>
        {runToolsOpen && (
          <>
            <div className={styles.runTools} style={{ width: runToolsWidth }}>
              <RunTools />
            </div>
            <Splitter panel="runTools" axis="x" grows={1} label={l10n.resizeRunTools} />
          </>
        )}
        <div className={styles.screens}>
          {all.length === 0 && <Note>{l10n.terminalsEmpty}</Note>}
          {all.map((entry) => {
            const shown = onScreen.includes(entry.id);
            return (
              <div key={entry.id} className={cx(styles.screen, !shown && styles.behind)} data-terminal={entry.id} aria-current={entry.id === terminalId} onMouseDown={() => entry.id !== terminalId && showTerminal(entry.id)}>
                <TerminalView sessionId={entry.id} shown={shown} active={entry.id === terminalId} />
              </div>
            );
          })}
        </div>
        {listed && (
          <>
            <Splitter panel="terminalList" axis="x" grows={-1} label={l10n.resizeTerminalList} />
            <div className={styles.list} style={{ width: listWidth }}>
              <TerminalList groups={entries} selectedId={terminalId} onScreen={onScreen} renaming={renaming} onRenaming={setRenaming} />
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
