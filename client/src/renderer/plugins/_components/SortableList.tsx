// The deck catalog's SortableList: a bound list the reader puts in order. An
// item is dragged by its handle, or picked up from the keyboard (Space or
// Enter on the handle, the arrows to carry it, Space or Enter to drop, Escape
// to put it back; Alt with an arrow moves it one place at once). Each move
// writes the reordered list back to the binding, then sends the action with
// `from` and `to`.
import { createComponentImplementation } from "@a2ui/react";
import { GripVertical } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { SortableListApi } from "../_lib/dataViewApis.ts";
import { cellText, dropCarry, moveItem, stepCarry, type Carry } from "../_lib/dataViews.ts";
import { isHeldPress, useLatest } from "../_lib/latest.ts";
import { sendScoped } from "../_lib/scopedAction.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./DataViews.module.scss";

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));

export const PluginSortableList = createComponentImplementation(SortableListApi, ({ props, context, accessibilityRef }) => {
  const hintId = useId();
  const items: unknown[] = Array.isArray(props.items) ? props.items : [];
  const labelKey = props.labelKey ?? "label";
  const labelOf = (item: unknown) => (typeof item === "string" || typeof item === "number" ? String(item) : cellText((item as Record<string, unknown> | null)?.[labelKey]));
  const captionOf = (item: unknown) => (props.captionKey && item !== null && typeof item === "object" ? cellText((item as Record<string, unknown>)[props.captionKey]) : "");

  // The item being carried by the keyboard: where it started and where it is
  // now. Keys read the refs, which a key moves at once, so keys pressed faster
  // than the list redraws still carry, drop and move from the right place.
  const [carry, setCarryState] = useState<Carry | null>(null);
  const carryNow = useLatest(carry);
  const setCarry = (next: Carry | null) => {
    carryNow.current = next;
    setCarryState(next);
  };
  const itemsNow = useLatest(items);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [said, setSaid] = useState("");
  const handles = useRef<(HTMLButtonElement | null)[]>([]);
  const focusAt = useRef<number | null>(null);

  // Focus follows the item before the next key is sent.
  useLayoutEffect(() => {
    if (focusAt.current === null) return;
    handles.current[focusAt.current]?.focus();
    focusAt.current = null;
  });

  // While carried, the list is drawn with the item at its new place.
  const shown = carry ? moveItem(items, carry.from, carry.at) : items;

  const commit = (from: number, to: number) => {
    const items = itemsNow.current;
    const n = items.length;
    if (from === to || from < 0 || to < 0 || from >= n || to >= n) return;
    const next = dropCarry(items, { from, at: to });
    props.setItems(next);
    itemsNow.current = next;
    focusAt.current = to;
    setSaid(l10n.dataViews.moved(labelOf(items[from]), to + 1, n));
    void sendScoped(context, context.componentModel.properties.action, null, null, { from, to });
  };

  const onKey = (e: KeyboardEvent, handle: number) => {
    const carry = carryNow.current;
    const items = itemsNow.current;
    const n = items.length;
    // Where the reader is: where focus is going, if a key has just moved it there.
    const index = focusAt.current ?? handle;
    // A held Space or Enter repeats; only its first press picks up or drops.
    if (isHeldPress(e)) {
      e.preventDefault();
      return;
    }
    if (carry) {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const next = stepCarry(carry, e.key === "ArrowUp" ? -1 : 1, n);
        setCarry(next);
        focusAt.current = next.at;
        setSaid(l10n.dataViews.carried(labelOf(items[carry.from]), next.at + 1, n));
      } else if (e.key === " " || e.key === "Enter") {
        setCarry(null);
        if (carry.at === carry.from) setSaid(l10n.dataViews.dropped(labelOf(items[carry.from]), carry.at + 1, n));
        else commit(carry.from, carry.at);
      } else if (e.key === "Escape") {
        setCarry(null);
        focusAt.current = carry.from;
        setSaid(l10n.dataViews.putBack(labelOf(items[carry.from]), carry.from + 1, n));
      } else if (e.key !== "Tab") {
        return;
      }
      if (e.key !== "Tab") e.preventDefault();
      return;
    }
    if (e.key === " " || e.key === "Enter") {
      setCarry({ from: index, at: index });
      setSaid(l10n.dataViews.pickedUp(labelOf(items[index]), index + 1, n));
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      commit(index, index + (e.key === "ArrowUp" ? -1 : 1));
    } else {
      return;
    }
    e.preventDefault();
  };

  const onDragOver = (e: DragEvent, index: number) => {
    if (dragging === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setOver(index);
  };

  const label = text(props.label);
  return (
    <div ref={accessibilityRef} className={styles.sortable} style={weightStyle(props.weight)}>
      <span id={hintId} className={styles.hidden}>
        {l10n.dataViews.reorderHint}
      </span>
      {items.length === 0 ? (
        <p className={styles.empty}>{l10n.dataViews.noItems}</p>
      ) : (
        <ul className={styles.sortList} aria-label={label || l10n.dataViews.list}>
          {shown.map((item, index) => {
            const caption = captionOf(item);
            const carried = carry !== null && index === carry.at;
            return (
              <li
                key={index}
                className={cx(styles.sortItem, carried && styles.carried, dragging === index && styles.dragging, over === index && dragging !== index && styles.over)}
                onDragOver={(e) => onDragOver(e, index)}
                onDragLeave={() => setOver((o) => (o === index ? null : o))}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragging !== null) commit(dragging, index);
                  setDragging(null);
                  setOver(null);
                }}
              >
                <button
                  type="button"
                  ref={(el) => {
                    handles.current[index] = el;
                  }}
                  className={styles.handle}
                  draggable={carry === null}
                  aria-label={l10n.dataViews.reorder(labelOf(item))}
                  aria-describedby={hintId}
                  aria-pressed={carried}
                  onKeyDown={(e) => onKey(e, index)}
                  onBlur={() => {
                    // Focus leaving mid-carry puts the item back, so nothing moves unseen.
                    if (carryNow.current && focusAt.current === null) setCarry(null);
                  }}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", labelOf(item));
                    setDragging(index);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                >
                  <GripVertical size={14} aria-hidden />
                </button>
                <span className={styles.itemText}>
                  <span className={styles.nodeLabel}>{labelOf(item)}</span>
                  {caption && <span className={styles.caption}>{caption}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <span className={styles.hidden} aria-live="assertive">
        {said}
      </span>
    </div>
  );
});
