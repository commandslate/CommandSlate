import type { ReactNode } from "react";

import { l10n } from "../l10n.ts";
import { closeFlyout, deckWidthOf, panelRoom, useStore } from "../store.ts";
import { Flyover } from "../ui/Flyover.tsx";
import { PanelJoin } from "../ui/Panel.tsx";
import { Splitter } from "../ui/Splitter.tsx";

/**
 * The deck over the chat, at the window's right edge, in a window with no
 * room to dock it. It keeps the width it docks at, short of the window, and
 * its seam resizes it as the docked one's does; folded there, it closes.
 */
export function DeckFlyover(props: { own?: { size: number; resize: (size: number | null) => void }; children: ReactNode }) {
  const width = useStore(deckWidthOf);
  const room = useStore((s) => panelRoom(s, "dock"));
  return (
    <Flyover side="right" width={Math.min(width, room)} label={l10n.deckFlyover} onClose={closeFlyout}>
      <Splitter seam panel="dock" axis="x" grows={-1} label={l10n.resizeDock} own={props.own} fold={closeFlyout} />
      {/* The flyover draws the chat's fill the docked deck shares. */}
      <PanelJoin.Provider value>{props.children}</PanelJoin.Provider>
    </Flyover>
  );
}
