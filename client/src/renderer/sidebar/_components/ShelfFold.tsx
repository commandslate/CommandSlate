// Snoozed, or Tidied away: a bar at the thread list's foot over the Archive's,
// drawn only while something is on that shelf. It counts the threads and opens
// them in a scroll of their own, the list's own rows, each saying when it
// comes back or why it was moved. A thread dragged into the list comes back.
import { AlarmClock, BrushCleaning, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { toggleShelf, useStore } from "../../store.ts";
import { Count } from "../../ui/Count.tsx";
import { Spacer } from "../../ui/Text.tsx";
import type { Shelf } from "../shelves.ts";
import styles from "./ShelfFold.module.scss";

export function ShelfFold(props: {
  shelf: Shelf;
  /** Its top-level threads. */
  count: number;
  /** While folded, what to know without opening it: when the next one comes back. */
  note?: string;
  /** Its rows. */
  children: ReactNode;
}) {
  const { shelf } = props;
  const open = useStore((s) => s.openShelf === shelf);
  if (props.count === 0) return null;
  const Icon = shelf === "snoozed" ? AlarmClock : BrushCleaning;
  return (
    <section className={styles.shelf} data-shelf={shelf} data-open={open || undefined}>
      <button className={styles.bar} aria-expanded={open} data-action={`shelf-${shelf}`} onClick={() => toggleShelf(shelf)}>
        <Icon size={14} />
        <span className={styles.name}>{l10n.shelf[shelf]}</span>
        <Count value={props.count} />
        <Spacer />
        {!open && props.note && <span className={styles.note}>{props.note}</span>}
        <ChevronDown className={styles.chevron} size={14} />
      </button>
      {open && (
        <div className={styles.list} data-list={shelf}>
          {props.children}
        </div>
      )}
    </section>
  );
}
