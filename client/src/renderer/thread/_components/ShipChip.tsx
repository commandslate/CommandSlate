// How a thread ships when the operator asks (ship1): a chip on its composer's
// foot, before the model chip. Push guard (the default) puts every push,
// request opening and merge behind its card; Auto-push pushes and opens with
// none, and merges too when its box is ticked. Agents only commit until asked either way.
// A sub-thread shows its coordinator's mode and cannot change it.
// On a narrow foot the chip folds into an overflow button that keeps its
// mark, and the add-repos button beside the repo strip goes in with it.
import { ArrowUpFromDot, Ellipsis, FolderPlus, LockKeyhole } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { capsOf, setThreadShip, shipOf, shipServed, threadById, useStore, type ShipMode } from "../../store.ts";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Menu, MenuItem, MenuSeparator, nativeMenus } from "../../ui/Menu.tsx";
import styles from "./ShipChip.module.scss";

const t = l10n.shipMode;

/** The chip's words for [ship]. */
export function shipLabel(ship: ShipMode): string {
  return ship.mode === "guard" ? t.guard : ship.merge ? t.autoMerge : t.auto;
}

/** The selected option's line: the chip's tooltip. */
export function shipAbout(ship: ShipMode): string {
  return ship.mode === "guard" ? t.guardAbout : ship.merge ? t.autoMergeAbout : t.autoAbout;
}

/** The mark of [ship]: a lock in the accent for the guard, a push arrow for Auto-push. */
export function ShipIcon(props: { ship: ShipMode; size?: number }) {
  const size = props.size ?? 13;
  return props.ship.mode === "guard" ? <LockKeyhole size={size} /> : <ArrowUpFromDot size={size} />;
}

/**
 * Whether [threadId] shows the chip: the engine it runs on can store the mode.
 * A remote thread's is its host's, which keeps the mode and ships by it; the
 * write goes there by the thread's id.
 */
export function useShipShown(threadId: string): boolean {
  const served = useStore((s) => s.workspaceDir !== null && shipServed(capsOf(s, threadId)));
  const known = useStore((s) => threadById(s.threads, threadId) !== undefined);
  return served && known;
}

/**
 * The chip for [threadId], and the overflow it folds into on a narrow foot;
 * nothing where [useShipShown] says no. [onEditRepos]: the overflow's
 * add-repos row, for the button the foot hides when it folds.
 */
export function ShipChip(props: { threadId: string; onEditRepos?: () => void }) {
  const shown = useShipShown(props.threadId);
  const thread = useStore((s) => threadById(s.threads, props.threadId));
  const threads = useStore((s) => s.threads);
  if (!shown || !thread) return null;
  const ship = shipOf(thread, threads);
  const follows = thread.parentId !== undefined && thread.parentId !== null;
  const onPick = (next: ShipMode) => setThreadShip(props.threadId, next);
  return (
    <>
      <ShipSwitch ship={ship} follows={follows} onPick={onPick} />
      <ShipOverflow ship={ship} follows={follows} onPick={onPick} onEditRepos={props.onEditRepos} />
    </>
  );
}

/** The chip's title: what the mode does, and on a sub-thread where it is changed. */
const shipTitle = (ship: ShipMode, follows?: boolean) => (follows ? `${shipAbout(ship)} ${t.followsCoordinator}` : shipAbout(ship));

/** The chip and its menu for any one shipping setting. [follows]: a sub-thread's, shown and not changed. */
export function ShipSwitch(props: { ship: ShipMode; follows?: boolean; onPick: (ship: ShipMode) => Promise<unknown> }) {
  const { ship, follows } = props;
  return (
    <Menu
      up
      right
      trigger={(open, toggle) => (
        <button
          className={styles.chip}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t.label}
          title={shipTitle(ship, follows)}
          data-action="ship-chip"
          data-ship={ship.mode}
          data-merge={ship.mode === "auto" && ship.merge ? "" : undefined}
          onClick={toggle}
        >
          <ShipIcon ship={ship} />
          <span>{shipLabel(ship)}</span>
        </button>
      )}
    >
      {(close) => shipMenu({ ship, follows, onPick: props.onPick, close })}
    </Menu>
  );
}

/**
 * What the chip becomes on a narrow foot: the mode's mark and an ellipsis,
 * opening the same choices with the add-repos row under them. Hidden by its
 * stylesheet until the foot is narrow, as the chip is from then.
 */
export function ShipOverflow(props: { ship: ShipMode; follows?: boolean; onPick: (ship: ShipMode) => Promise<unknown>; onEditRepos?: () => void }) {
  const { ship, follows, onEditRepos } = props;
  return (
    <Menu
      up
      right
      trigger={(open, toggle) => (
        <button
          className={styles.more}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t.more}
          title={`${shipLabel(ship)}. ${shipTitle(ship, follows)}`}
          data-action="foot-more"
          data-ship={ship.mode}
          onClick={toggle}
        >
          <ShipIcon ship={ship} />
          <Ellipsis size={14} />
        </button>
      )}
    >
      {(close) =>
        shipMenu({
          ship,
          follows,
          onPick: props.onPick,
          close,
          after: onEditRepos && (
            <MenuItem icon={<FolderPlus size={14} />} data-action="foot-edit-repos" onClick={() => (close(), onEditRepos())}>
              {l10n.repoStrip.editRepos}
            </MenuItem>
          ),
        })
      }
    </Menu>
  );
}

/**
 * The choices for [ship], native or drawn; [after]: a row under them, the
 * overflow's. Called, not rendered, so a native menu can read its rows.
 * Push card closes the menu; Auto-push and its merge box leave it open, so
 * the box shows under Auto-push to be ticked and the chip's words change
 * while the operator watches. A native menu shuts on any pick, the OS's way.
 */
function shipMenu(props: { ship: ShipMode; follows?: boolean; onPick: (ship: ShipMode) => Promise<unknown>; close: () => void; after?: ReactNode }) {
  const { ship, follows, close, after } = props;
  const auto = ship.mode === "auto";
  const pick = (next: ShipMode) => {
    if (follows || (next.mode === ship.mode && next.merge === ship.merge)) return;
    void props.onPick(next);
  };
  const rows = (
    <>
      <MenuItem checked={!auto} disabled={follows} icon={<LockKeyhole size={14} />} hint={t.guardAbout} data-action="ship-guard" onClick={() => (close(), pick({ mode: "guard", merge: false }))}>
        {t.guardTitle}
      </MenuItem>
      <MenuItem checked={auto} disabled={follows} icon={<ArrowUpFromDot size={14} />} hint={t.autoAbout} data-action="ship-auto" onClick={() => pick({ mode: "auto", merge: ship.merge })}>
        {t.autoTitle}
      </MenuItem>
    </>
  );
  // The box under Auto-push: a native menu has no checkbox, so there it is a ticked row.
  if (nativeMenus())
    return (
      <>
        {rows}
        {auto && (
          <MenuItem checked={ship.merge} disabled={follows} data-action="ship-merge" onClick={() => pick({ mode: "auto", merge: !ship.merge })}>
            {t.merge}
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem disabled onClick={() => {}}>
          {t.foot}
        </MenuItem>
        <MenuItem disabled onClick={() => {}}>
          {t.deploy}
        </MenuItem>
        {after && (
          <>
            <MenuSeparator />
            {after}
          </>
        )}
      </>
    );
  return (
    <div className={styles.panel} data-part="ship-menu">
      <div className={styles.head}>{t.head}</div>
      <p className={styles.intro}>{follows ? t.followsCoordinator : t.intro}</p>
      {rows}
      {auto && (
        <div className={styles.merge}>
          <Checkbox checked={ship.merge} disabled={follows} data-action="ship-merge" onChange={(merge) => pick({ mode: "auto", merge })}>
            {t.merge}
          </Checkbox>
        </div>
      )}
      <p className={styles.foot}>
        {t.foot}
        <br />
        {t.deploy}
      </p>
      {after && <div className={styles.after}>{after}</div>}
    </div>
  );
}
