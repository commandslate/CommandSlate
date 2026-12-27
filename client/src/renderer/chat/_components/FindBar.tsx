import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import type { FindAt } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";
import { clearMatches, countOf, findInMessages, findRanges, hitOf, sameHits, showMatches, type FindHit } from "../_lib/find.ts";
import styles from "./FindBar.module.scss";

/** The row a message is drawn in, once the timeline has brought it into view, and every message that row draws. */
export type Revealed = { el: HTMLElement; ids: string[] };

/**
 * Find in this chat. Enter goes to the next match, Shift+Enter to the one
 * before, Escape closes. The whole chat is searched where the engine can
 * ([search]), else the messages loaded; the one the search is on is brought
 * into view, an older page loaded first when it is in one.
 */
export function FindBar(props: {
  within: RefObject<HTMLElement | null>;
  messages: ChatMessage[];
  /** What it opens on: the words, and the message to go to first. */
  at?: FindAt;
  search?: (query: string) => Promise<FindHit[] | null>;
  reveal: (id: string) => Promise<Revealed | null>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(props.at?.query ?? "");
  const [hits, setHits] = useState<FindHit[]>([]);
  const [current, setCurrent] = useState(0);
  const count = countOf(hits);
  // The match painted as the one the search is on, kept while the rows around it are drawn again,
  // and where it is: its row and which of the row's matches, to find it again when its text is redrawn.
  const shown = useRef<Range | null>(null);
  const shownAt = useRef<{ row: HTMLElement; nth: number } | null>(null);
  const { search, messages, reveal, within } = props;
  // The message to go to once the first hits are in.
  const landing = useRef(props.at?.messageId);

  // Searched again as the chat grows, as there may be more by now.
  const searched = search ? undefined : messages;
  // The messages now, for a search the engine could not answer.
  const held = useRef(messages);
  held.current = messages;
  useEffect(() => {
    if (!query) return setHits([]);
    let live = true;
    const timer = setTimeout(async () => {
      const found = (search ? await search(query).catch(() => null) : null) ?? findInMessages(held.current, query);
      // The same hits keep their array: a reread as the chat grows must not bring the view back to the match.
      if (!live) return;
      const land = landing.current === undefined ? -1 : found.findIndex((h) => h.id === landing.current);
      landing.current = undefined;
      if (land > 0) setCurrent(countOf(found.slice(0, land)));
      setHits((was) => (sameHits(was, found) ? was : found));
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // [searched] stands for [messages] where they are what is searched.
  }, [query, search, searched]);

  // The one the search is on: into view, then every match drawn painted. Only
  // a move to another match scrolls: hits that grow as the agent writes leave
  // the operator where they are.
  const at = hitOf(hits, Math.min(current, count - 1));
  const target = at ? `${at.hit.id}\n${at.nth}` : "";
  const hitsNow = useRef(hits);
  hitsNow.current = hits;
  useEffect(() => {
    const all = hitsNow.current;
    const at = hitOf(all, Math.min(current, countOf(all) - 1));
    if (!at) {
      shown.current = null;
      shownAt.current = null;
      return clearMatches();
    }
    let live = true;
    // After the effect, not in it: the timeline draws an unloaded row in step (flushSync), which React refuses inside one.
    void Promise.resolve()
      .then(() => (live ? reveal(at.hit.id) : null))
      .then((row) => {
        if (!live) return;
        const root = within.current;
        const ranges = root ? findRanges(root, query) : [];
        shownAt.current = null;
        if (!row) return showMatches(ranges, null);
        // A row with several messages: the matches of those before this one come first.
        const before = all.slice(0, all.indexOf(at.hit)).filter((h) => row.ids.includes(h.id));
        const inRow = findRanges(row.el, query);
        const nth = Math.min(countOf(before) + at.nth, inRow.length - 1);
        const range = inRow[nth] ?? null;
        shown.current = range;
        if (range) shownAt.current = { row: row.el, nth };
        showMatches(ranges, range);
        if (!range) row.el.scrollIntoView({ block: "center" });
      });
    return () => {
      live = false;
    };
    // [target] stands for [hits] and [current]: the match the search is on.
  }, [target, query, reveal, within]);

  // Rows drawn as the chat scrolls, and text the chat gains or redraws, are painted too. At most
  // every 100 ms: a reply streaming in faster than that is still painted as it goes.
  useEffect(() => {
    const root = within.current;
    if (!root || !query) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const repaint = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        const ranges = findRanges(root, query);
        clearMatches();
        if (ranges.length) CSS.highlights.set("chat-find", new Highlight(...ranges));
        // A match whose text was drawn again is found again in its row.
        const at = shownAt.current;
        if (shown.current && !root.contains(shown.current.startContainer) && at?.row.isConnected) shown.current = findRanges(at.row, query)[at.nth] ?? null;
        if (shown.current && root.contains(shown.current.startContainer)) CSS.highlights.set("chat-find-current", new Highlight(shown.current));
      }, 100);
    };
    root.addEventListener("scroll", repaint, true);
    const changes = new MutationObserver(repaint);
    changes.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      clearTimeout(timer);
      changes.disconnect();
      root.removeEventListener("scroll", repaint, true);
    };
  }, [query, within]);
  useEffect(() => clearMatches, []);

  const step = (by: number) => {
    if (count > 0) setCurrent((current + by + count) % count);
  };

  return (
    <div className={styles.bar} role="search">
      <input
        className={styles.input}
        autoFocus
        placeholder={l10n.findInChat}
        value={query}
        data-action="find"
        onChange={(e) => {
          setQuery(e.target.value);
          setCurrent(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
          if (e.key === "Escape") props.onClose();
        }}
      />
      <span className={styles.count}>{query ? l10n.findCount(count === 0 ? 0 : current + 1, count) : ""}</span>
      <button className={styles.button} title={l10n.findPrevious} disabled={count === 0} onClick={() => step(-1)}>
        <ChevronUp size={15} />
      </button>
      <button className={styles.button} title={l10n.findNext} disabled={count === 0} onClick={() => step(1)}>
        <ChevronDown size={15} />
      </button>
      <button className={styles.button} title={l10n.close} onClick={props.onClose}>
        <X size={15} />
      </button>
    </div>
  );
}
