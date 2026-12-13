import { PanelRight } from "lucide-react";

import { l10n } from "../l10n.ts";
import { deckShown, deckUnseenCount, showDeck, useStore } from "../store.ts";
import { IconButton } from "../ui/IconButton.tsx";
import styles from "./DeckShowButton.module.scss";

/**
 * A title bar's one deck control: it opens the shut deck with the tabs it
 * had. Nothing while the deck is open, whose strip carries the hide where
 * this stands. A badge counts what an agent opened there while it was shut.
 */
export function DeckShowButton() {
  const open = useStore(deckShown);
  const unseen = useStore(deckUnseenCount);
  if (open) return null;
  return (
    <IconButton className={styles.show} title={unseen > 0 ? l10n.deckShowNews(unseen) : l10n.deckShow} data-action="deck-show" onClick={showDeck}>
      <PanelRight size={16} />
      {unseen > 0 && (
        <span className={styles.badge} data-part="deck-unseen">
          {unseen > 9 ? "9+" : unseen}
        </span>
      )}
    </IconButton>
  );
}
