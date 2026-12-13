import { Maximize2, Minimize2, PanelRight, X } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { menuHint, SURFACE_KEYS, useBindings } from "../../lib/keybindings.ts";
import { deckAllows, hideDeck, showSurface, THREAD_TABS, toggleDeckMax, useStore } from "../../store.ts";
import { useFlyoverClose } from "../../ui/Flyover.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { SURFACES, type BuiltInSurface } from "../_lib/layout.ts";
import { offered, surfaces } from "../surfaces.ts";
import styles from "./DeckEmpty.module.scss";

/**
 * A thread's deck with every tab closed. It stays open rather than shutting
 * under the pointer, and shows what it can open as a quiet list in its
 * middle: a row per tab (icon, name and, where it has one, its live
 * shortcut from Settings > Keyboard). Its strip keeps maximize and hide
 * where a group's corner has them.
 */
export function DeckEmpty() {
  const max = useStore((s) => s.deckMax);
  const flyoverClose = useFlyoverClose();
  const { chords } = useBindings();
  const platform = useStore((s) => s.machine?.platform);
  // The tabs a thread's deck starts with, then any other it offers now (Turn diffs, Workflows); joined, so the selector compares equal.
  const listed = useStore((s) =>
    [...THREAD_TABS.filter((t) => deckAllows(s, t)), ...SURFACES.filter((t) => !THREAD_TABS.includes(t) && offered(t, s))].join(),
  )
    .split(",")
    .filter(Boolean) as BuiltInSurface[];
  return (
    <section className={styles.empty} data-empty="deck">
      <div className={styles.strip}>
        <IconButton title={max ? l10n.deckRestore : l10n.deckMaximize} data-action="deck-max" onClick={toggleDeckMax}>
          {max ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </IconButton>
        <IconButton
          className={flyoverClose ? undefined : styles.hide}
          title={flyoverClose ? l10n.deckClose : l10n.deckHide}
          aria-label={flyoverClose ? l10n.deckClose : l10n.deckHide}
          data-action="deck-hide"
          data-flyover-close={flyoverClose ? "" : undefined}
          onClick={flyoverClose ?? hideDeck}
        >
          {flyoverClose ? <X size={16} /> : <PanelRight size={16} />}
        </IconButton>
      </div>
      <div className={styles.body} data-card="deck">
        <div className={styles.content} role="list">
          {listed.map((surface) => {
            const { title, icon: Icon } = surfaces[surface];
            const action = SURFACE_KEYS[surface];
            return (
              <button key={surface} className={styles.row} role="listitem" data-open={surface} onClick={() => showSurface(surface)}>
                <Icon className={styles.icon} size={18} strokeWidth={1.5} aria-hidden />
                <span className={styles.title}>{title}</span>
                {action && <kbd className={styles.chord}>{menuHint(chords[action], platform)}</kbd>}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
