import { Check, EllipsisVertical, Play, Plus, SquareTerminal, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type Ref } from "react";

import { l10n } from "../../l10n.ts";
import { closeDeckTerminal, newDeckShell, selectDeckTerminal } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { fitting } from "../_lib/fold.ts";
import type { DeckTerminalTab } from "../_lib/terminalTab.ts";
import styles from "./DeckTerminalStrip.module.scss";

export type { DeckTerminalTab };

/** The more and new buttons' width, held back from the tabs' room. */
const BUTTON = 26;

/**
 * The strip over the deck's terminals: a tab each, and the new-terminal
 * button straight after the last. Tabs that do not fit fold behind a menu
 * that lists every terminal; the one on screen always stays out.
 */
export function DeckTerminalStrip(props: { tabs: DeckTerminalTab[]; selected: string | null }) {
  const { tabs, selected } = props;
  const [room, setRoom] = useState(Infinity);
  const [widths, setWidths] = useState(new Map<string, number>());
  const box = useRef<HTMLDivElement>(null);
  const measured = useRef(new Map<string, HTMLDivElement>());

  useLayoutEffect(() => {
    const strip = box.current;
    if (!strip) return;
    const observer = new ResizeObserver(() => setRoom(strip.clientWidth));
    observer.observe(strip);
    return () => observer.disconnect();
  }, []);
  const shape = tabs.map((t) => `${t.id}=${t.label}`).join();
  useLayoutEffect(() => {
    setWidths(new Map(tabs.map((t) => [t.id, measured.current.get(t.id)?.offsetWidth ?? 0])));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the tabs' ids and names are what change a width.
  }, [shape]);

  const ids = tabs.map((t) => t.id);
  // Each tab and the gap after it.
  const shown = fitting(ids, selected ?? undefined, (id) => (widths.get(id) ?? 0) + 2, room - BUTTON, BUTTON);
  const hidden = ids.length - shown.length;

  return (
    <div className={styles.strip} ref={box} role="tablist" data-part="deck-terminal-strip">
      {tabs
        .filter((t) => shown.includes(t.id))
        .map((tab) => (
          <Tab key={tab.id} tab={tab} on={tab.id === selected} />
        ))}
      {hidden > 0 && (
        <Menu
          right
          trigger={(_, toggle) => (
            <IconButton title={l10n.deckTerminalMore(hidden)} data-action="deck-terminal-all" onClick={toggle}>
              <EllipsisVertical size={14} />
            </IconButton>
          )}
        >
          {(shut) =>
            tabs.map((tab) => (
              <MenuItem
                key={tab.id}
                icon={tab.run ? <Play size={14} /> : <SquareTerminal size={14} />}
                checked={tab.id === selected}
                onClick={() => (selectDeckTerminal(tab.id), shut())}
              >
                <span className={styles.menuRow}>
                  {tab.label}
                  {tab.id === selected && <Check size={14} />}
                </span>
              </MenuItem>
            ))
          }
        </Menu>
      )}
      <IconButton title={l10n.newTerminal} data-action="deck-terminal-new" onClick={() => void newDeckShell()}>
        <Plus size={14} />
      </IconButton>
      {/* Every tab laid out unseen at its full width, for the strip to know what fits. */}
      <div className={styles.measure} aria-hidden inert>
        {tabs.map((tab) => (
          <Tab
            key={tab.id}
            tab={tab}
            on={false}
            measure={(el) => {
              if (el) measured.current.set(tab.id, el);
              else measured.current.delete(tab.id);
            }}
          />
        ))}
      </div>
    </div>
  );
}

/** One tab. Its close shows on hover in its icon's place, so a tab is as wide hovered as not and the rest of it still shows it. */
function Tab(props: { tab: DeckTerminalTab; on: boolean; measure?: Ref<HTMLDivElement> }) {
  const { tab, on } = props;
  const close = l10n.deckTerminalClose(tab.label);
  return (
    <div ref={props.measure} className={styles.tab} role="tab" aria-selected={on} data-exited={tab.exited || undefined} data-deck-terminal-tab={tab.id}>
      <button className={styles.show} title={tab.label} onClick={() => selectDeckTerminal(tab.id)}>
        {tab.run ? <Play size={14} /> : <SquareTerminal size={14} />}
        <span className={styles.label}>{tab.label}</span>
      </button>
      <span className={styles.closeBox}>
        <button className={styles.close} title={close} aria-label={close} data-action="deck-terminal-close" onClick={() => void closeDeckTerminal(tab.id)}>
          <X size={12} />
        </button>
      </span>
    </div>
  );
}
