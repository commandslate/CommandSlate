import { ArrowDown, ArrowUp, Ellipsis, GitBranch, Lock, RefreshCw } from "lucide-react";

import type { Checkout } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import styles from "./BranchBar.module.scss";

/**
 * The checkout's branch, with pull, push and refresh beside it and the
 * rest (fetch, switch, a new branch, the worktrees) in the menu at the far right.
 */
export function BranchBar(props: {
  checkout: Checkout;
  busy: boolean;
  onPull: () => void;
  onPush: () => void;
  onFetch: () => void;
  onRefresh: () => void;
  onSwitch: () => void;
  onNewBranch: () => void;
  onWorktrees: () => void;
}) {
  const { checkout, busy } = props;
  const behind = checkout.behind ?? 0;
  const ahead = checkout.ahead ?? 0;
  return (
    <div className={styles.bar}>
      <span className={styles.branch} title={checkout.worktree ? l10n.scThreadBranch : undefined}>
        {checkout.worktree ? <Lock size={13} /> : <GitBranch size={13} />}
        <span className={styles.name}>{checkout.branch ?? l10n.detached}</span>
      </span>
      <IconButton title={behind ? l10n.scPullBehind(behind) : l10n.scPull} disabled={busy || !checkout.branch} data-action="pull" onClick={props.onPull}>
        <ArrowDown size={14} />
        {behind > 0 && <span className={styles.badge}>{behind}</span>}
      </IconButton>
      <IconButton title={ahead ? l10n.scPushAhead(ahead) : l10n.scPush} disabled={busy || !checkout.branch} data-action="push" onClick={props.onPush}>
        <ArrowUp size={14} />
        {ahead > 0 && <span className={styles.badge}>{ahead}</span>}
      </IconButton>
      <IconButton title={l10n.refresh} disabled={busy} data-action="refresh" onClick={props.onRefresh}>
        <RefreshCw size={14} className={busy ? styles.spin : undefined} />
      </IconButton>
      <Menu
        right
        trigger={(open, toggle) => (
          <IconButton title={l10n.scMore} aria-expanded={open} data-action="branch-menu" onClick={toggle}>
            <Ellipsis size={14} />
          </IconButton>
        )}
      >
        {(close) => {
          const pick = (act: () => void) => () => {
            close();
            act();
          };
          return (
            <>
              <MenuItem onClick={pick(props.onFetch)}>{l10n.scFetch}</MenuItem>
              <MenuSeparator />
              <MenuItem onClick={pick(props.onSwitch)}>{l10n.scSwitchBranch}</MenuItem>
              <MenuItem onClick={pick(props.onNewBranch)}>{l10n.scNewBranch}</MenuItem>
              <MenuSeparator />
              <MenuItem onClick={pick(props.onWorktrees)}>{l10n.scWorktrees}</MenuItem>
            </>
          );
        }}
      </Menu>
    </div>
  );
}
