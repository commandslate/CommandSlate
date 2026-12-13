// The Team page and the open teammate's deck in one panel, as a thread and
// its deck share one (`shell/ThreadPanel.tsx`). It is the thread's deck,
// kept per teammate: its Explorer on the teammate's scratch folder and
// repos, its own Browser, and its Workflows once its chat has a run
// (`TEAM_SURFACES`). It shows beside the teammate's chat only, never beside
// the form or the empty page. Each teammate's deck keeps its own width.
import { Deck } from "../deck/Deck.tsx";
import { l10n } from "../l10n.ts";
import { DeckFlyover } from "../shell/DeckFlyover.tsx";
import { Sized } from "../shell/Sized.tsx";
import { deckBelongs, deckDocks, deckShown, hideDeck, resizeTeammateDeck, teammateWidthOf, useStore } from "../store.ts";
import { cx } from "../ui/cx.ts";
import { PanelJoin } from "../ui/Panel.tsx";
import { Splitter } from "../ui/Splitter.tsx";
import { TeamView } from "./TeamView.tsx";
// The thread panel's own sheet, so a teammate's chat and deck join as a thread's do.
import styles from "../shell/ThreadPanel.module.scss";

export function TeamPanel() {
  const shown = useStore((s) => deckShown(s) && deckBelongs(s));
  // With no room beside the chat it opens over it instead (`deckDocks`).
  const fits = useStore(deckDocks);
  const docked = shown && fits;
  const width = useStore(teammateWidthOf);
  const max = useStore((s) => s.deckMax);
  const teammateId = useStore((s) => s.teammateId);
  const own = { size: width, resize: resizeTeammateDeck };
  return (
    <div className={cx(styles.joined, styles.page, docked && max && styles.deckMax, docked && !max && styles.docked)}>
      <PanelJoin.Provider value>
        <TeamView />
        {docked && !max && <Splitter seam grip panel="dock" axis="x" grows={-1} label={l10n.resizeDock} own={own} fold={hideDeck} />}
        {docked && (
          <Sized width={max ? undefined : width} fill={max}>
            {/* Remade for each teammate, so its Browser opens on that teammate's own page. */}
            <Deck key={teammateId} />
          </Sized>
        )}
      </PanelJoin.Provider>
      {shown && !fits && (
        <DeckFlyover own={own}>
          <Deck key={teammateId} />
        </DeckFlyover>
      )}
    </div>
  );
}
