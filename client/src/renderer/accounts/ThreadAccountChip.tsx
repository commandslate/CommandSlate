// The account a thread runs on, and the menu that moves it to another, on
// the thread bar's caption line (`ThreadAccountChip`). A move pins the
// thread to that account and relaunches its idle chat there, the thread bar
// saying so while it does; a chat mid-turn is left alone, moves on its next
// start, and is told so in its chat. Manage Accounts opens the bottom bar's
// switcher, or a dialog where there is no bottom bar (a popped-out thread).
// The usage-limit card's Choose account opens the same menu
// ([ThreadAccountMenu]); a move while the chat holds the card carries the
// turn the limit stopped on, on the new account.
import { Check, ChevronDown, ChevronUp, UserCog, UserPlus, UserRound } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import type { UsageLimit } from "../../engine/wire.ts";
import { carriesOn, resumeAtReset, settled } from "../chat/_lib/usageNotices.ts";
import { l10n } from "../l10n.ts";
import { chatMoved, openAccountSwitcher, POPPED_WINDOW, setThreadBootStatus } from "../store.ts";
import { cx } from "../ui/cx.ts";
import { Dialog } from "../ui/Dialog.tsx";
import { Eyebrow } from "../ui/Eyebrow.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import {
  canAddTo,
  limitReachedOf,
  nameOf,
  shortNameOf,
  threadRowsOf,
  threadSlotOf,
  useAccounts,
  type Accounts,
  type AccountProvider,
  type AccountSlot,
} from "./accounts.ts";
import styles from "./ThreadAccountChip.module.scss";
import { AccountsPanel } from "./_components/AccountsPanel.tsx";

const l = l10n.accounts;

export function ThreadAccountChip(props: {
  threadId: string;
  provider: string;
  /** The reached limit the thread's chat still holds (`chat.limitReached`), as the engine read it. */
  chatLimit?: UsageLimit;
  /** The chat runs and is between turns, so a move relaunches it at once. */
  idle: boolean;
}) {
  return (
    <ThreadAccountMenu
      {...props}
      trigger={(isOpen, toggle, { label, current }) => {
        // The chat's own limit, unless its card has settled, or one any chat on this account reported.
        const limited = (!settled(props.chatLimit) && limitReachedOf(props.chatLimit)) || limitReachedOf(current?.limit);
        const signedOut = current?.probed === true && current.state === "notSignedIn";
        return (
          <button
            className={cx(styles.chip, (limited || signedOut) && styles.limited)}
            title={signedOut ? l.threadSignedOutTooltip : limited ? l.threadLimited : l.threadTooltip}
            aria-label={label === null ? l.threadSemantics : l.threadNamedSemantics(label)}
            aria-expanded={isOpen}
            data-action="thread-account"
            onClick={toggle}
          >
            {limited && <span className={styles.dot} data-part="thread-account-limited" />}
            {signedOut && !limited && <span className={styles.dot} data-part="thread-account-signed-out" />}
            <UserRound size={12} />
            {label !== null && <span className={styles.name}>{label}</span>}
            {isOpen ? <ChevronUp size={12} className={styles.chevron} /> : <ChevronDown size={12} className={styles.chevron} />}
          </button>
        );
      }}
    />
  );
}

/**
 * The name of the account thread [threadId] runs on,
 * or null when its harness has no accounts here.
 */
export function useThreadAccountName(threadId: string | undefined, provider: string | undefined): string | null {
  const accounts = useAccounts(false, threadId && provider ? { id: threadId, provider } : undefined);
  const p = accounts.view.providers.find((x) => x.id === provider);
  const current = p && threadSlotOf(p);
  return accounts.available && p && current ? nameOf(p, current) : null;
}

/** What a menu's trigger is drawn from: the thread's account, by its short name when the harness has more than one. */
type ThreadAccountTrigger = { label: string | null; name: string | null; current: AccountSlot | undefined };

/**
 * The thread's accounts as a menu under [trigger]: each login once, the
 * thread's own ticked, then Add account and Manage Accounts. Nothing when
 * the harness has no accounts here.
 */
export function ThreadAccountMenu(props: {
  threadId: string;
  provider: string;
  /** The chat's limit: a move while its card is open carries the stopped turn on. */
  chatLimit?: UsageLimit;
  idle: boolean;
  trigger: (open: boolean, toggle: () => void, account: ThreadAccountTrigger) => ReactNode;
  /** Opens above the trigger when there is room. */
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const accounts = useAccounts(open, { id: props.threadId, provider: props.provider });
  const [managing, setManaging] = useState(false);
  const p = accounts.view.providers.find((x) => x.id === props.provider);
  if (!accounts.available || !p) return null;
  const current = threadSlotOf(p);
  const rows = threadRowsOf(p, current?.id);
  const label = current && rows.length > 1 ? shortNameOf(p, current) : null;
  const name = current ? nameOf(p, current) : null;

  const move = async (slot: AccountSlot) => {
    const threadId = props.threadId;
    const name = nameOf(p, slot);
    // The turn a usage limit stopped goes again on the new account.
    const carry = carriesOn(props.chatLimit);
    if (props.idle) setThreadBootStatus(threadId, l.movingThreadTo(name));
    let moved = false;
    try {
      moved = (await accounts.act("moveThread", p.id, slot.id, { midTurnNote: l.threadWillUse(name) })) !== null;
    } finally {
      setThreadBootStatus(threadId, null);
    }
    if (moved && carry) await resumeAtReset(threadId, { now: true });
    // The cleared limit, or the note a chat mid-turn was given.
    chatMoved();
  };

  return (
    <>
      <Menu up={props.up} trigger={(isOpen, toggle) => props.trigger(isOpen, toggle, { label, name, current })}>
        {(close) => (
          <Shown onShown={setOpen}>
            <div className={styles.menu} data-part="thread-account-menu">
              <div className={styles.heading}>
                <Eyebrow>{l.threadSection}</Eyebrow>
              </div>
              {rows.map((slot) => (
                <Row key={slot.id} provider={p} slot={slot} ticked={slot.id === current?.id} onPick={() => (close(), void move(slot))} />
              ))}
              <MenuSeparator />
              {canAddTo(p) && (
                <MenuItem
                  icon={<UserPlus size={14} />}
                  data-action="thread-account-add"
                  onClick={() => {
                    close();
                    // `addAccount` does nothing while a sign-in is under way.
                    if (accounts.view.signingIn === null) void accounts.act("add", p.id);
                  }}
                >
                  {l.threadAddAccount(p.displayName)}
                </MenuItem>
              )}
              <MenuItem
                icon={<UserCog size={14} />}
                data-action="thread-account-manage"
                onClick={() => {
                  close();
                  // No bottom bar to open it from: show it as a dialog.
                  if (POPPED_WINDOW) setManaging(true);
                  else openAccountSwitcher();
                }}
              >
                {l.manageAccounts}
              </MenuItem>
            </div>
          </Shown>
        )}
      </Menu>
      {managing && <ManageDialog onClose={() => setManaging(false)} />}
    </>
  );
}

/** One login: the thread's own ticked and inert, one out of usage saying until when. */
function Row(props: { provider: AccountProvider; slot: AccountSlot; ticked: boolean; onPick: () => void }) {
  const { provider: p, slot, ticked } = props;
  const out = limitReachedOf(slot.limit) ? (slot.limit?.resetLabel ? l.outUntil(slot.limit.resetLabel) : l.out) : undefined;
  return (
    <div title={l.threadRowTooltip(nameOf(p, slot))} data-slot={slot.id}>
      <MenuItem
        icon={ticked ? <Check size={14} /> : <UserRound size={14} />}
        checked={ticked}
        disabled={ticked}
        hint={out}
        hintWarning
        data-action="thread-account-row"
        onClick={props.onPick}
      >
        {shortNameOf(p, slot)}
      </MenuItem>
    </div>
  );
}

/** The switcher's panel as a dialog, for a window with no bottom bar. */
function ManageDialog(props: { onClose: () => void }) {
  const accounts: Accounts = useAccounts(true);
  return (
    <Dialog title={l.accounts} onClose={props.onClose}>
      <AccountsPanel accounts={accounts} />
    </Dialog>
  );
}

/** Tells the chip while its menu is up, so the accounts are read again and kept fresh. */
function Shown(props: { onShown: (shown: boolean) => void; children: ReactNode }) {
  const { onShown } = props;
  useEffect(() => {
    onShown(true);
    return () => onShown(false);
  }, [onShown]);
  return props.children;
}
