// The bottom bar's Customise dialog: a row per segment, ticked to show it,
// dragged or stepped with its arrows to reorder it. Each change shows on the
// bar at once and is kept.
import { ArrowDown, ArrowUp, GripVertical, MoveHorizontal } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { setBottomBar, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { cx } from "../../ui/cx.ts";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { DEFAULT_BAR, moveTo, sameLayout, step, toggle, type BarItem } from "../_lib/bottomBar.ts";
import styles from "./BarCustomise.module.scss";

export function BarCustomise(props: { onClose: () => void }) {
  const layout = useStore((s) => s.bottomBar);
  const [dragging, setDragging] = useState<BarItem | null>(null);
  // The row the dragged one would land before; the list's length is after the last.
  const [over, setOver] = useState<number | null>(null);
  const { order, hidden } = layout;
  const t = l10n.bottomBar;

  const drop = () => {
    if (dragging !== null && over !== null) {
      const from = order.indexOf(dragging);
      setBottomBar(moveTo(layout, dragging, over > from ? over - 1 : over));
    }
    setDragging(null);
    setOver(null);
  };

  return (
    <Dialog title={t.title} onClose={props.onClose}>
      <DialogBody>{t.hint}</DialogBody>
      <ol className={styles.list} data-panel="bar-customise" onDragOver={(e) => dragging && e.preventDefault()} onDrop={drop}>
        {order.map((item, i) => {
          const name = t.items[item];
          const hint = t.itemHints[item];
          const gap = item === "gap";
          return (
            <li
              key={item}
              className={cx(styles.row, gap && styles.gap, dragging === item && styles.dragging, over === i && styles.dropBefore, over === order.length && i === order.length - 1 && styles.dropAfter)}
              data-bar-item={item}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", item);
                setDragging(item);
              }}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                const box = e.currentTarget.getBoundingClientRect();
                setOver(e.clientY < box.top + box.height / 2 ? i : i + 1);
              }}
              onDragEnd={() => (setDragging(null), setOver(null))}
            >
              <GripVertical size={14} className={styles.grip} />
              {gap ? (
                <span className={styles.gapLabel}>
                  <MoveHorizontal size={14} />
                  {name}
                </span>
              ) : (
                <Checkbox checked={!hidden.includes(item)} data-action="bar-item-shown" onChange={() => setBottomBar(toggle(layout, item))}>
                  {name}
                </Checkbox>
              )}
              {hint && <span className={styles.hint}>{hint}</span>}
              <span className={styles.arrows}>
                <IconButton title={t.moveUp(name)} data-action="bar-item-up" disabled={i === 0} onClick={() => setBottomBar(step(layout, item, -1))}>
                  <ArrowUp size={13} />
                </IconButton>
                <IconButton title={t.moveDown(name)} data-action="bar-item-down" disabled={i === order.length - 1} onClick={() => setBottomBar(step(layout, item, 1))}>
                  <ArrowDown size={13} />
                </IconButton>
              </span>
            </li>
          );
        })}
      </ol>
      <DialogActions>
        <Button variant="quiet" data-action="bar-reset" disabled={sameLayout(layout, DEFAULT_BAR)} onClick={() => setBottomBar(DEFAULT_BAR)}>
          {t.reset}
        </Button>
        <Button variant="primary" data-action="bar-done" onClick={props.onClose}>
          {t.done}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
