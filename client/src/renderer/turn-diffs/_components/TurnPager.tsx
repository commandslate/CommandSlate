import { ChevronDown, ChevronLeft, ChevronRight, Keyboard } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { oneLine, type Turn } from "../_lib/turns.ts";
import styles from "./TurnPager.module.scss";

/** A turn's name in the pager; the one still running says so. */
const label = (turn: Turn) => (turn.live ? l10n.turnRunning(turn.number) : l10n.turnNumber(turn.number));

/**
 * Which turn is shown: a step back, a pick from every turn with what was
 * asked in it, and a step on. The keys the panel takes are a hover away.
 */
export function TurnPager(props: {
  /** Oldest first. */
  turns: Turn[];
  turn: Turn;
  onPick: (id: string) => void;
}) {
  const { turns, turn } = props;
  const at = turns.findIndex((t) => t.id === turn.id);
  return (
    <div className={styles.pager}>
      {/* The leading group takes the slack, so the keys hint sits at the far right. */}
      <div className={styles.lead}>
        <IconButton title={l10n.previousTurn} disabled={at <= 0} data-action="previous-turn" onClick={() => props.onPick(turns[at - 1].id)}>
          <ChevronLeft size={15} />
        </IconButton>
        <Menu
          trigger={(open, toggle) => (
            <button className={styles.pick} aria-label={l10n.pickTurn} aria-haspopup="menu" aria-expanded={open} data-action="pick-turn" onClick={toggle}>
              <span className={styles.picked}>{label(turn)}</span>
              <ChevronDown size={14} />
            </button>
          )}
        >
          {(close) =>
            // Newest first, as the chat is read back.
            [...turns].reverse().map((t) => (
              <MenuItem
                key={t.id}
                checked={t.id === turn.id}
                hint={oneLine(t.prompt)}
                onClick={() => {
                  close();
                  props.onPick(t.id);
                }}
              >
                {label(t)}
              </MenuItem>
            ))
          }
        </Menu>
        <IconButton title={l10n.nextTurn} disabled={at < 0 || at >= turns.length - 1} data-action="next-turn" onClick={() => props.onPick(turns[at + 1].id)}>
          <ChevronRight size={15} />
        </IconButton>
      </div>
      <span className={styles.keys} title={l10n.turnKeys}>
        <Keyboard size={15} />
      </span>
    </div>
  );
}
