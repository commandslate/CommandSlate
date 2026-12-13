import { Split } from "lucide-react";
import { useContext, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { ForkContext } from "../_lib/fork.ts";
import styles from "./ForkAction.module.scss";

/**
 * Fork from here, beside the operator's own message: a new thread that
 * starts with the conversation up to the end of this message's turn. The
 * menu says what it does before it does it, and a turn still running says
 * why it cannot be forked yet.
 */
export function ForkAction(props: { turnId: string }) {
  const forking = useContext(ForkContext);
  const [busy, setBusy] = useState(false);
  if (!forking) return null;
  const running = forking.runningTurn === props.turnId;
  const fork = () => {
    setBusy(true);
    void forking.fork(props.turnId).finally(() => setBusy(false));
  };
  return (
    <Menu
      up
      right
      trigger={(open, toggle) => (
        <button className={styles.action} title={l10n.fork.tooltip} aria-label={l10n.fork.tooltip} data-action="fork" data-on={open || busy || undefined} disabled={busy} onClick={toggle}>
          <Split size={13} />
        </button>
      )}
    >
      {(close) => (
        <div className={styles.menu}>
          <p className={styles.note}>{running ? l10n.fork.turnRunning : l10n.fork.menuNote}</p>
          {!running && (
            <MenuItem icon={<Split size={14} />} data-action="fork-from-here" hint={l10n.fork.actionDetail} onClick={() => (close(), fork())}>
              {l10n.fork.action}
            </MenuItem>
          )}
        </div>
      )}
    </Menu>
  );
}
