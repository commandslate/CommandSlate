// The thread and its deck in one panel: one fill, the deck parted from the
// chat by a line. The workspace window and a popped thread's window share it.
import { Deck } from "../deck/Deck.tsx";
import { l10n } from "../l10n.ts";
import { DECK_SQUEEZED, deckBelongs, deckDocks, deckShown, hideDeck, useStore } from "../store.ts";
import { ThreadView } from "../thread/ThreadView.tsx";
import { cx } from "../ui/cx.ts";
import { PanelJoin } from "../ui/Panel.tsx";
import { Splitter } from "../ui/Splitter.tsx";
import { DeckFlyover } from "./DeckFlyover.tsx";
import { Sized } from "./Sized.tsx";
import styles from "./ThreadPanel.module.scss";

/** The chat's own floor, as `main.view` sets it in View.module.scss. */
const CHAT_MIN = 240;

export function ThreadPanel() {
  const deckOpen = useStore(deckShown);
  const deckMax = useStore((s) => s.deckMax);
  const width = useStore((s) => s.sizes.dock);
  // The chat is core glass only while a thread is open in it; anything else here (a page, or no thread picked) is a page (`threadFront`).
  const threadFront = useStore((s) => s.view === "thread" && s.threadId !== null);
  // The deck is about the open thread, so it shows beside a thread, and on the Projects hub beside a clicked project.
  const belongs = useStore(deckBelongs);
  // With no room beside the chat it opens over it instead (`deckDocks`).
  const fits = useStore(deckDocks);
  const docked = deckOpen && belongs && fits;
  return (
    <div
      className={cx(styles.joined, !threadFront && styles.page, docked && deckMax && styles.deckMax, docked && !deckMax && styles.docked)}
      style={docked && !deckMax ? { minWidth: CHAT_MIN + DECK_SQUEEZED } : undefined}
    >
      <PanelJoin.Provider value>
        <ThreadView />
        {docked && !deckMax && <Splitter seam grip panel="dock" axis="x" grows={-1} label={l10n.resizeDock} fold={hideDeck} />}
        {docked && (
          <Sized width={deckMax ? undefined : width} minWidth={deckMax ? undefined : DECK_SQUEEZED} fill={deckMax}>
            <Deck />
          </Sized>
        )}
      </PanelJoin.Provider>
      {deckOpen && belongs && !fits && (
        <DeckFlyover>
          <Deck />
        </DeckFlyover>
      )}
    </div>
  );
}
