// The deck catalog's Board: columns of cards from one bound list, each card
// naming its column. A card is dragged to another place, or carried from the
// keyboard (Space to pick it up, the arrows to carry it within and across
// columns, Space or Enter to drop, Escape to put it back); without a card
// carried the arrows move between cards and Enter presses the card. A move
// writes the cards back to the binding, then sends the move action with
// `card`, `from`, `to` and `index`.
import { createComponentImplementation } from "@a2ui/react";
import { useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { BoardApi, MAX_BOARD_COLUMNS } from "../_lib/dataViewApis.ts";
import { cellText, columnCards, moveCard, placeOf, rowKeyOf, stepPlace, type CardPlace, type Row } from "../_lib/dataViews.ts";
import { isHeldPress, useLatest } from "../_lib/latest.ts";
import { sendScoped } from "../_lib/scopedAction.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./DataViews.module.scss";

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));
/** A card carried from the keyboard: its index in the plugin's cards, and where it is now. */
type Carry = { index: number; place: CardPlace };
const ARROWS: Record<string, "up" | "down" | "left" | "right"> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** The board's columns, from a literal list or a bound one: those with an id, eight at most. */
function columnsOf(v: unknown): { id: string; title: string }[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((c): c is Row => c !== null && typeof c === "object" && (typeof (c as Row).id === "string" || typeof (c as Row).id === "number"))
    .slice(0, MAX_BOARD_COLUMNS)
    .map((c) => ({ id: String(c.id), title: cellText(c.title) || String(c.id) }));
}

export const PluginBoard = createComponentImplementation(BoardApi, ({ props, context, accessibilityRef }) => {
  const hintId = useId();
  const columns = useMemo(() => columnsOf(props.columns), [props.columns]);
  const ids = columns.map((c) => c.id);
  const cards = useMemo<Row[]>(() => (Array.isArray(props.cards) ? props.cards.map((c) => (c !== null && typeof c === "object" ? (c as Row) : {})) : []), [props.cards]);
  const columnKey = props.columnKey ?? "column";
  const titleKey = props.titleKey ?? "title";
  const captionKey = props.captionKey ?? "caption";
  const kickerKey = props.kickerKey ?? "kicker";
  const raw = context.componentModel.properties;

  // The card carried by the keyboard (by its index in [cards]) and where it is
  // now. Keys read the refs, which a key moves at once, so keys sent faster
  // than the board redraws carry and drop the right card to the right place.
  const [carry, setCarryState] = useState<Carry | null>(null);
  const carryNow = useLatest(carry);
  const setCarry = (next: Carry | null) => {
    carryNow.current = next;
    setCarryState(next);
  };
  const cardsNow = useLatest(cards);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<CardPlace | null>(null);
  const [said, setSaid] = useState("");
  const els = useRef(new Map<number, HTMLElement>());
  const focusAt = useRef<number | null>(null);

  // Focus follows the carried card before the next key is sent: a card carried
  // to another column is a new element there.
  useLayoutEffect(() => {
    if (focusAt.current === null) return;
    els.current.get(focusAt.current)?.focus();
    focusAt.current = null;
  });

  // While a card is carried the board is drawn with it at its new place.
  const preview = carry ? moveCard(cards, carry.index, carry.place, columnKey) : null;
  const shown = preview?.cards ?? cards;
  const carriedAt = carry ? (preview?.index ?? carry.index) : null;
  const titleOf = (card: Row | undefined) => cellText(card?.[titleKey]) || l10n.dataViews.untitled;
  const columnTitle = (id: string) => columns.find((c) => c.id === id)?.title ?? id;
  /** How many places a carried card has in [column]: the column's other cards, and its own place when it is there. */
  const placesIn = (list: Row[], column: string, held: Carry) =>
    columnCards(list, column, columnKey).filter((i) => i !== held.index).length + (column === held.place.column ? 1 : 0);

  const commit = (index: number, to: CardPlace) => {
    const cards = cardsNow.current;
    const moved = moveCard(cards, index, to, columnKey);
    if (!moved) return;
    props.setCards(moved.cards);
    cardsNow.current = moved.cards;
    focusAt.current = moved.index;
    const card = cards[index];
    setSaid(l10n.dataViews.cardMoved(titleOf(card), columnTitle(moved.to.column), moved.to.position + 1));
    void sendScoped(context, raw.moveAction, raw.cards, [moved.index], {
      card: rowKeyOf(card, index, "id"),
      from: moved.from.column,
      to: moved.to.column,
      index: moved.to.position,
    });
  };

  // One handler for the whole board: a carry is the board's, whichever card the
  // key reaches, and a key with none carried acts on the card it reaches.
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-card]");
    if (!target || !e.currentTarget.contains(target)) return;
    if (isHeldPress(e)) {
      e.preventDefault();
      return;
    }
    const cards = cardsNow.current;
    const carry = carryNow.current;
    if (carry) {
      const card = cards[carry.index];
      const dir = ARROWS[e.key];
      if (dir) {
        const next = stepPlace(carry.place, dir, ids, (c) => placesIn(cards, c, carry));
        if (next) {
          setCarry({ index: carry.index, place: next });
          focusAt.current = moveCard(cards, carry.index, next, columnKey)?.index ?? carry.index;
          setSaid(l10n.dataViews.cardCarried(titleOf(card), columnTitle(next.column), next.position + 1));
        }
      } else if (e.key === " " || e.key === "Enter") {
        setCarry(null);
        if (moveCard(cards, carry.index, carry.place, columnKey)) {
          commit(carry.index, carry.place);
        } else {
          focusAt.current = carry.index;
          setSaid(l10n.dataViews.cardDropped(titleOf(card), columnTitle(carry.place.column)));
        }
      } else if (e.key === "Escape") {
        setCarry(null);
        focusAt.current = carry.index;
        setSaid(l10n.dataViews.cardPutBack(titleOf(card)));
      } else {
        return;
      }
      e.preventDefault();
      return;
    }
    const index = Number(target.dataset.card);
    const card = cards[index];
    if (card === undefined) return;
    const dir = ARROWS[e.key];
    if (dir) {
      // Without a card carried, the arrows walk the cards.
      const place = placeOf(cards, index, columnKey);
      const next = stepPlace(place, dir, ids, (c) => columnCards(cards, c, columnKey).length);
      if (next) {
        const list = columnCards(cards, next.column, columnKey);
        const target = list[Math.min(next.position, list.length - 1)];
        if (target !== undefined) els.current.get(target)?.focus();
      }
    } else if (e.key === " ") {
      const place = placeOf(cards, index, columnKey);
      setCarry({ index, place });
      setSaid(l10n.dataViews.cardPickedUp(titleOf(card), columnTitle(place.column), place.position + 1));
    } else if (e.key === "Enter") {
      void sendScoped(context, raw.cardAction, raw.cards, [index], { card: rowKeyOf(card, index, "id"), column: String(card?.[columnKey] ?? "") });
    } else {
      return;
    }
    e.preventDefault();
  };

  /** Where a drag over [column]'s list would drop: before the first card whose middle is below the pointer. */
  const dropPlace = (e: DragEvent<HTMLElement>, column: string): CardPlace => {
    const list = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-card]")).filter((el) => Number(el.dataset.card) !== dragging);
    const position = list.findIndex((el) => {
      const box = el.getBoundingClientRect();
      return e.clientY < box.top + box.height / 2;
    });
    return { column, position: position === -1 ? list.length : position };
  };

  const label = text(props.label);
  return (
    <div
      ref={accessibilityRef}
      className={styles.board}
      role="group"
      aria-label={label || l10n.dataViews.board}
      style={weightStyle(props.weight)}
      onKeyDown={onKey}
      onBlur={(e) => {
        // Focus leaving the board mid-carry puts the card back, so nothing moves unseen;
        // a carried card redrawn in another column is not leaving.
        if (carryNow.current && focusAt.current === null && !e.currentTarget.contains(e.relatedTarget as Node | null)) setCarry(null);
      }}
    >
      <span id={hintId} className={styles.hidden}>
        {raw.cardAction ? l10n.dataViews.cardHintAction : l10n.dataViews.cardHint}
      </span>
      {columns.map((col) => {
        const list = columnCards(shown, col.id, columnKey);
        return (
          <section key={col.id} className={cx(styles.boardColumn, over?.column === col.id && styles.over)} aria-label={l10n.dataViews.column(col.title, list.length)}>
            <header className={styles.columnHead}>
              <span className={styles.nodeLabel}>{col.title}</span>
              <span className={styles.count}>{list.length}</span>
            </header>
            <ul
              className={styles.cardList}
              onDragOver={(e) => {
                if (dragging === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setOver(dropPlace(e, col.id));
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging !== null) commit(dragging, dropPlace(e, col.id));
                setDragging(null);
                setOver(null);
              }}
            >
              {list.map((i, position) => {
                const card = shown[i];
                const caption = cellText(card?.[captionKey]);
                const kicker = cellText(card?.[kickerKey]);
                // The card's own index in the plugin's list: a carried board is drawn from a preview.
                const own = carry && preview ? (i === carriedAt ? carry.index : cards.indexOf(card)) : i;
                return (
                  <li
                    key={rowKeyOf(card, own, "id") + ":" + own}
                    ref={(el) => {
                      if (el) els.current.set(i, el);
                      else els.current.delete(i);
                    }}
                    data-card={own}
                    tabIndex={0}
                    draggable={carry === null}
                    aria-roledescription={l10n.dataViews.card}
                    aria-describedby={hintId}
                    aria-label={l10n.dataViews.cardLabel(titleOf(card), col.title, position + 1, list.length)}
                    className={cx(styles.card, i === carriedAt && styles.carried, dragging === own && styles.dragging, over?.column === col.id && dragging !== null && dragging !== own && list.filter((j) => j !== dragging).indexOf(i) === over.position && styles.dropBefore)}
                    onClick={() => {
                      if (raw.cardAction) void sendScoped(context, raw.cardAction, raw.cards, [own], { card: rowKeyOf(cards[own], own, "id"), column: col.id });
                    }}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", titleOf(card));
                      setDragging(own);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  >
                    {kicker && <span className={styles.kicker}>{kicker}</span>}
                    <span className={styles.cardTitle}>{titleOf(card)}</span>
                    {caption && <span className={styles.caption}>{caption}</span>}
                  </li>
                );
              })}
              {list.length === 0 && <li className={styles.emptyColumn}>{l10n.dataViews.emptyColumn}</li>}
            </ul>
          </section>
        );
      })}
      <span className={styles.hidden} aria-live="assertive">
        {said}
      </span>
    </div>
  );
});
