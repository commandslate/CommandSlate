import { Plus, SquareTerminal } from "lucide-react";
import { useEffect } from "react";

import { l10n } from "../../l10n.ts";
import { TerminalView } from "../../terminal/TerminalView.tsx";
import { getState, newDeckShell, openDeckTabs, openDeckTerminal, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { tabOf } from "../_lib/terminalTab.ts";
import { DeckTerminalStrip } from "./DeckTerminalStrip.tsx";
import styles from "./DeckTerminal.module.scss";

/**
 * The deck's Terminal: the open thread's terminals as tabs, its own shells
 * in its checkout and the runs its agent started. The engine holds each, so
 * it runs on behind another tab or thread and reattaches with its scrollback.
 */
export function DeckTerminal() {
  const tabs = useStore(openDeckTabs);
  const sessions = useStore((s) => s.sessions);
  const names = useStore((s) => s.terminalNames);
  const titles = useStore((s) => s.terminalTitles);
  const threadId = useStore((s) => s.threadId);

  // Brought to the front with no tab, as on a thread's first look, it starts a shell. Its last
  // shell closed while it shows, it stays empty: the empty state starts the next one.
  useEffect(() => {
    if (threadId && openDeckTabs(getState()).ids.length === 0) void openDeckTerminal();
  }, [threadId]);

  if (tabs.ids.length === 0)
    return (
      <EmptyState
        icon={SquareTerminal}
        headline={l10n.terminalEmpty}
        data-empty="terminal"
        action={
          <Button data-action="deck-terminal-start" onClick={() => void newDeckShell()}>
            <Plus size={14} />
            {l10n.newTerminal}
          </Button>
        }
      >
        {l10n.terminalEmptyBody}
      </EmptyState>
    );
  return (
    <div className={styles.terminal}>
      <DeckTerminalStrip tabs={tabs.ids.map((id) => tabOf(id, tabs, sessions, names, titles))} selected={tabs.active} />
      <div className={styles.screens}>
        {tabs.ids.map((id) => {
          const shown = id === tabs.active;
          return (
            <div key={id} className={cx(styles.screen, !shown && styles.behind)} data-terminal={id}>
              <TerminalView sessionId={id} shown={shown} active={shown} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
