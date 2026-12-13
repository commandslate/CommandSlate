// The action over a selection: Cite puts the selected passage of a reply, a
// diff or a file into the chat's composer as a quote. It shows wherever the
// window marks text as citable (chat/_lib/citeSelection.ts), the deck's
// panels beside the chat included, and only while this chat's composer is
// there to take the quote. The Cite shortcut does the same from the keyboard.
import { Quote as QuoteIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { l10n } from "../../l10n.ts";
import { chordLabel, triggered, useBindings } from "../../lib/keybindings.ts";
import { getState, toggleDeckMax, useStore } from "../../store.ts";
import { clearCitation, readCitation, type Citation } from "../_lib/citeSelection.ts";
import { addQuote, quotesFor, useQuotes } from "../_lib/drafts.ts";
import { MAX_QUOTES } from "../_lib/quotes.ts";
import styles from "./CiteToolbar.module.scss";

/** How near a window edge the action may come, and its gap from the selection. */
const EDGE = 8;
const GAP = 6;

/** Watches the window's selection for [chatKey]'s composer and offers to cite it. */
export function CiteToolbar(props: { chatKey: string }) {
  const { chatKey } = props;
  const [found, setFound] = useState<Citation | null>(null);

  useEffect(() => {
    let frame = 0;
    let dragging = false;
    const read = () => {
      cancelAnimationFrame(frame);
      // After the browser has settled the selection a click or a key made.
      frame = requestAnimationFrame(() => setFound(dragging ? null : readCitation()));
    };
    // While a selection is dragged out the action stays away; it comes when the button is let go.
    const down = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-cite-toolbar]")) return;
      dragging = true;
      read();
    };
    const up = () => {
      dragging = false;
      read();
    };
    const key = (event: KeyboardEvent) => {
      if (!triggered("citeSelection", event)) return;
      const cited = readCitation();
      if (!cited) return;
      event.preventDefault();
      take(chatKey, cited);
      setFound(null);
    };
    document.addEventListener("selectionchange", read);
    window.addEventListener("mousedown", down, true);
    window.addEventListener("mouseup", up, true);
    // The selection moves with what scrolls under it.
    window.addEventListener("scroll", read, true);
    window.addEventListener("resize", read);
    window.addEventListener("keydown", key, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", read);
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("mouseup", up, true);
      window.removeEventListener("scroll", read, true);
      window.removeEventListener("resize", read);
      window.removeEventListener("keydown", key, true);
    };
  }, [chatKey]);

  if (!found) return null;
  return (
    <CiteAction
      chatKey={chatKey}
      box={found.box}
      onCite={() => {
        take(chatKey, found);
        setFound(null);
      }}
    />
  );
}

/** The quote goes into the composer, which takes the focus as it lands, and the selection is let go. */
function take(chatKey: string, cited: Citation): void {
  // A maximized deck hides the chat: it is restored first, so the composer is there to take the focus.
  if (getState().deckMax && quotesFor(chatKey).length < MAX_QUOTES) toggleDeckMax();
  if (addQuote(chatKey, cited.quote)) clearCitation();
}

/** The Cite button, drawn on the window over the selection's [box]: above it, or under it where there is no room. */
export function CiteAction(props: { chatKey: string; box: Citation["box"]; onCite: () => void }) {
  const { box } = props;
  const full = useQuotes(props.chatKey).length >= MAX_QUOTES;
  const chord = useBindings().chords.citeSelection;
  const platform = useStore((s) => s.machine?.platform);
  const bar = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });

  useLayoutEffect(() => {
    const size = bar.current?.getBoundingClientRect();
    if (!size) return;
    const above = box.top - GAP - size.height;
    const top = above >= EDGE ? above : box.bottom + GAP;
    const left = (box.left + box.right) / 2 - size.width / 2;
    setPlace({
      top: Math.max(EDGE, Math.min(top, window.innerHeight - EDGE - size.height)),
      left: Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - size.width)),
    });
  }, [box.top, box.bottom, box.left, box.right]);

  return createPortal(
    // A press on it must not take the selection it is about to cite.
    <div className={styles.bar} style={place} role="toolbar" aria-label={l10n.cite.toolbar} data-cite-toolbar ref={bar} onMouseDown={(event) => event.preventDefault()}>
      <button className={styles.cite} title={full ? l10n.cite.full(MAX_QUOTES) : l10n.cite.hint(chordLabel(chord, platform))} disabled={full} data-action="cite" onClick={props.onCite}>
        <QuoteIcon size={13} />
        <span>{l10n.cite.action}</span>
      </button>
    </div>,
    document.body,
  );
}
