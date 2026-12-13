import { ChevronDown } from "lucide-react";
import { Fragment } from "react";

import type { ShipItem } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import type { ShipPlan } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { shipLabel, shipReason } from "../shipText.ts";
import styles from "./ShipButton.module.scss";

/**
 * The next step for the branch as one button, with every other way to ship
 * in the menu beside it. A step that cannot run says why.
 */
export function ShipButton(props: { plan: ShipPlan; busy: boolean; onAct: (item: ShipItem) => void }) {
  const { plan, busy } = props;
  const primary = plan.primary;
  return (
    <div className={styles.ship}>
      <Button
        variant="primary"
        className={styles.primary}
        disabled={busy || !primary.enabled}
        title={shipReason(primary, plan)}
        data-ship={primary.kind}
        onClick={() => props.onAct(primary)}
      >
        {shipLabel(primary, plan)}
      </Button>
      <Menu
        right
        trigger={(open, toggle) => (
          <Button variant="primary" className={styles.more} title={l10n.scShipMore} aria-expanded={open} data-action="ship-menu" onClick={toggle}>
            <ChevronDown size={14} />
          </Button>
        )}
      >
        {(close) =>
          plan.menu.map((item) => (
            <Fragment key={item.kind}>
              {item.kind === "checkAgain" && <MenuSeparator />}
              <MenuItem
                disabled={busy || !item.enabled}
                hint={shipReason(item, plan)}
                onClick={() => {
                  close();
                  props.onAct(item);
                }}
              >
                <span data-ship-item={item.kind}>{shipLabel(item, plan)}</span>
              </MenuItem>
            </Fragment>
          ))
        }
      </Menu>
    </div>
  );
}
