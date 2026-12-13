// The account switcher's panel: a section per
// harness with its account slots, the one in use ticked. A click switches the
// workspace in front to a slot (with no workspace open, the default), or signs
// a signed-out one in; a row's more button opens its menu (Rename, Sign in,
// Merge, Remove), removal asking first. Below each harness: the running chats
// still on another account, its notice, and Add account. Settings >
// Connections has the roomier page for the same accounts
// (settings/_components/AgentAccounts.tsx).
import { ExternalLink, GitMerge, LoaderCircle, LogIn, MoreHorizontal, Pencil, Pin, RotateCcw, Settings, Trash2, UserCheck, UserPlus } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { canAddTo, detailOf, mismatchText, nameOf, noticeText, resolvedOf, slotKey, type AccountProvider, type Accounts, type AccountSlot } from "../accounts.ts";
import { AccountName } from "./AccountName.tsx";
import styles from "./AccountsPanel.module.scss";
import { AuthCodeField } from "./AuthCodeField.tsx";

const l = l10n.accounts;

const Spinner = () => <LoaderCircle size={12} className={styles.spin} data-part="accounts-spinner" />;

/**
 * [onManage], where given, opens the same accounts on the Settings page.
 * [roomy] lays it out across a dialog, as Settings lays out its accounts:
 * full width, each account a row between hairlines, the pinned one badged.
 */
export function AccountsPanel(props: { accounts: Accounts; onManage?: () => void; roomy?: boolean }) {
  const { accounts } = props;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const providers = accounts.view.providers;
  const workspace = useStore((s) => s.workspaceDir);
  const ui = { renaming, setRenaming, confirmRemove, setConfirmRemove, workspace: workspace !== null && workspace !== undefined, roomy: props.roomy ?? false };
  return (
    <div className={cx(styles.panel, props.roomy && styles.roomy)} data-part="accounts-panel">
      {providers.length === 0 && <div className={styles.empty}>{accounts.reading ? <Spinner /> : l.noHarnessFound}</div>}
      {providers.map((p, i) => (
        <div key={p.id} className={i > 0 ? styles.divided : undefined}>
          <Section accounts={accounts} provider={p} ui={ui} />
        </div>
      ))}
      <div className={cx(styles.divided, styles.footer)}>
        <p className={styles.footnote}>{ui.workspace ? l.switchAppliesHere : l.switchAppliesTo}</p>
        {props.onManage && (
          <div className={styles.manage}>
            <Button variant="quiet" data-action="accounts-manage-in-settings" onClick={props.onManage}>
              <Settings size={13} />
              {l.manageInSettings}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

type Ui = {
  /** The row whose name is a field, by [slotKey]. */
  renaming: string | null;
  setRenaming: (key: string | null) => void;
  confirmRemove: string | null;
  setConfirmRemove: (key: string | null) => void;
  /** Whether a workspace is open, so a switch is its own. */
  workspace: boolean;
  /** Laid out across a dialog: Pinned here is a badge on the account in use, not in the agent's header. */
  roomy: boolean;
};

function Section(props: { accounts: Accounts; provider: AccountProvider; ui: Ui }) {
  const { accounts, provider: p, ui } = props;
  const resolved = resolvedOf(p);
  const busy = accounts.view.signingIn !== null;
  return (
    <section className={styles.section} data-provider={p.id}>
      <header className={styles.header}>
        <ProviderLogo id={p.id} size={14} />
        <span className={styles.eyebrow}>{p.displayName}</span>
        {p.pinnedHere && !ui.roomy && (
          <span className={styles.pinned} title={l.workspacePinned} data-part="accounts-pinned">
            {l.pinnedHere}
          </span>
        )}
        {p.probing && <Spinner />}
      </header>
      {p.slots.map((slot) => (
        <Row key={slot.id} accounts={accounts} provider={p} slot={slot} inUse={slot.id === resolved?.id} ui={ui} />
      ))}
      {resolved && <Stale accounts={accounts} provider={p} resolved={resolved} />}
      {p.notice && (
        <p className={cx(styles.notice, p.notice.error && styles.noticeError)} data-part="accounts-notice">
          {noticeText(p, p.notice)}
        </p>
      )}
      {canAddTo(p) && (
        <div className={styles.add}>
          <Button variant="quiet" disabled={busy} data-action="accounts-add" onClick={() => void accounts.act("add", p.id)}>
            <UserPlus size={13} />
            {l.addAccount(p.displayName)}
          </Button>
        </div>
      )}
    </section>
  );
}

/** The running chats still on another account, and the restart that moves them. */
function Stale(props: { accounts: Accounts; provider: AccountProvider; resolved: AccountSlot }) {
  const { accounts, provider: p, resolved } = props;
  if (p.stale.length === 0) return null;
  const signedOut = resolved.probed && resolved.state === "notSignedIn";
  const names = p.stale;
  const shown = names.length <= 3 ? names.join(", ") : l.andMore(names.slice(0, 3).join(", "), names.length - 3);
  const disabled = p.restarting || signedOut || accounts.view.signingIn !== null;
  return (
    <div className={styles.stale} data-part="accounts-stale">
      <p>{l.stalePanes(names.length, shown)}</p>
      <span title={signedOut ? l.accountInUseSignedOut : l.eachPaneRestarts}>
        <Button variant="primary" disabled={disabled} data-action="accounts-restart" onClick={() => void accounts.act("restartStale", p.id)}>
          <RotateCcw size={13} />
          {p.restarting ? l.restarting : l.restartOnThisAccount}
        </Button>
      </span>
    </div>
  );
}

function Row(props: { accounts: Accounts; provider: AccountProvider; slot: AccountSlot; inUse: boolean; ui: Ui }) {
  const { accounts, provider: p, slot, inUse, ui } = props;
  const { signingIn, loginStatus } = accounts.view;
  const key = slotKey(p.id, slot.id);
  const signingInHere = signingIn?.providerId === p.id && signingIn.slotId === slot.id;
  const otherBusy = signingIn !== null && !signingInHere;
  const state = slot.probed ? slot.state : null;
  const duplicate = slot.duplicateOf ? p.slots.find((s) => s.id === slot.duplicateOf) : undefined;
  const mismatch = !slot.isAmbient && slot.probed && p.hasProbeableIdentity && slot.mismatched;
  const detail = detailOf(slot);
  const stateText = signingInHere ? l.signingIn : state === "notSignedIn" ? l.signedOut : state === "unknown" ? l.unknown : null;
  const stateLook = signingInHere ? styles.stateBusy : state === "notSignedIn" ? styles.stateOut : styles.stateUnknown;

  const renaming = ui.renaming === key;
  const onTap = () => {
    if (signingInHere || otherBusy || renaming) return;
    if (state === "notSignedIn") return void accounts.act("signIn", p.id, slot.id);
    // A switch is the open workspace's own; the default stays for the others.
    if (!inUse) void accounts.act(ui.workspace ? "useOnlyHere" : "switch", p.id, slot.id);
  };

  return (
    <div data-slot={slot.id}>
      <div className={styles.rowLine}>
        {/* A div, not a button: Rename turns the name into a field inside it. */}
        <div
          className={cx(styles.row, (signingInHere || otherBusy) && styles.rowIdle)}
          role="radio"
          aria-checked={inUse}
          tabIndex={0}
          data-action="accounts-slot"
          onClick={onTap}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              onTap();
            }
          }}
        >
          <span className={cx(styles.radio, inUse && styles.radioOn)}>{inUse && <span className={styles.radioDot} />}</span>
          <span className={styles.names}>
            <AccountName
              accounts={accounts}
              provider={p}
              slot={slot}
              renaming={renaming}
              onRenamed={() => ui.setRenaming(null)}
              className={cx(styles.name, inUse && styles.nameInUse)}
            />
            {detail && <span className={styles.detail}>{detail}</span>}
          </span>
          {duplicate && (
            <span className={styles.chip} title={l.signedInAsTheSame(nameOf(p, duplicate))} data-part="accounts-duplicate">
              {slot.mergePostponed ? l.duplicateMergesLater : l.duplicate}
            </span>
          )}
          {stateText && <span className={cx(styles.state, stateLook)}>{stateText}</span>}
          {ui.roomy && inUse && p.pinnedHere && (
            <span className={styles.pinnedBadge} title={l.workspacePinned} data-part="accounts-pinned">
              <Pin size={12} />
              {l.pinnedHere}
            </span>
          )}
        </div>
        <RowMenu accounts={accounts} provider={p} slot={slot} signedIn={state === "signedIn"} mismatch={mismatch} duplicateOf={duplicate} disabled={otherBusy} busyHere={signingInHere} ui={ui} />
      </div>
      {mismatch && (
        <p className={cx(styles.note, styles.noteWarning)} data-part="accounts-mismatch">
          {mismatchText(p, slot)}
        </p>
      )}
      {signingInHere && <SignIn accounts={accounts} status={loginStatus} />}
      {ui.confirmRemove === key && !signingInHere && <ConfirmRemove accounts={accounts} provider={p} slot={slot} ui={ui} />}
    </div>
  );
}

/** A sign-in on its way: the CLI's device code or the browser hint, its page, Cancel, and the code field. */
function SignIn(props: { accounts: Accounts; status: Accounts["view"]["loginStatus"] }) {
  const { accounts, status } = props;
  const url = status?.url;
  const deviceCode = status?.phase === "deviceCode" ? status.text : undefined;
  return (
    <div className={styles.indented} data-part="accounts-sign-in">
      <p className={styles.signInText}>{deviceCode ?? l.finishInBrowser}</p>
      {url && <p className={styles.url}>{url}</p>}
      <div className={styles.actions}>
        {url && (
          <a className={styles.link} href={url} target="_blank" rel="noreferrer" data-action="accounts-open-sign-in">
            <ExternalLink size={13} />
            {l.openSignInPage}
          </a>
        )}
        <Button variant="quiet" data-action="accounts-cancel-sign-in" onClick={() => void accounts.act("cancelSignIn", "")}>
          {l.cancel}
        </Button>
      </div>
      {status?.phase === "awaitingBrowser" && (
        <AuthCodeField
          dense
          status={status}
          onSubmit={async (code) => {
            const next = await accounts.act("submitCode", "", undefined, { code });
            return next?.loginStatus?.codeSubmitted === true && !next.loginStatus.codeError;
          }}
        />
      )}
    </div>
  );
}

/** A row's more button and its menu. */
function RowMenu(props: {
  accounts: Accounts;
  provider: AccountProvider;
  slot: AccountSlot;
  signedIn: boolean;
  mismatch: boolean;
  duplicateOf: AccountSlot | undefined;
  /** Another sign-in is running. */
  disabled: boolean;
  /** This account is signing in. */
  busyHere: boolean;
  ui: Ui;
}) {
  const { accounts, provider: p, slot, signedIn, mismatch, duplicateOf, disabled, busyHere, ui } = props;
  const key = slotKey(p.id, slot.id);
  return (
    <Menu
      right
      trigger={(open, toggle) => (
        <IconButton
          className={styles.more}
          title={l.moreForThisAccount}
          aria-label={l.moreForThisAccount}
          aria-expanded={open}
          aria-pressed={open}
          data-action="accounts-more"
          onClick={toggle}
        >
          <MoreHorizontal size={14} />
        </IconButton>
      )}
    >
      {(close) => {
        const then = (run: () => void) => () => {
          close();
          run();
        };
        return (
          <>
            <MenuItem icon={<Pencil size={14} />} data-action="accounts-rename" onClick={then(() => ui.setRenaming(key))}>
              {l.rename}
            </MenuItem>
            {mismatch && (
              <MenuItem icon={<UserCheck size={14} />} disabled={disabled} data-action="accounts-affirm" onClick={then(() => void accounts.act("affirm", p.id, slot.id))}>
                {l.thisIsRight}
              </MenuItem>
            )}
            <MenuItem
              icon={<LogIn size={14} />}
              disabled={disabled || busyHere}
              hint={slot.isAmbient ? l10n.integrations.systemAccountHint(p.configDirName) : undefined}
              data-action="accounts-sign-in"
              onClick={then(() => void accounts.act("signIn", p.id, slot.id))}
            >
              {signedIn ? l.signInAgain : l.signIn}
            </MenuItem>
            {!slot.isAmbient && duplicateOf && (
              <MenuItem icon={<GitMerge size={14} />} disabled={disabled} data-action="accounts-merge" onClick={then(() => void accounts.act("merge", p.id))}>
                {l.mergeInto(nameOf(p, duplicateOf))}
              </MenuItem>
            )}
            {!slot.isAmbient && !duplicateOf && (
              <>
                <MenuSeparator />
                <MenuItem icon={<Trash2 size={14} />} danger disabled={busyHere} data-action="accounts-remove" onClick={then(() => ui.setConfirmRemove(key))}>
                  {l.remove}…
                </MenuItem>
              </>
            )}
          </>
        );
      }}
    </Menu>
  );
}

/** Remove, asked first under its row: the panel is a menu itself, so a dialog over it would close it. */
function ConfirmRemove(props: { accounts: Accounts; provider: AccountProvider; slot: AccountSlot; ui: Ui }) {
  const { accounts, provider: p, slot, ui } = props;
  return (
    <div className={styles.indented} data-part="accounts-confirm-remove">
      <p className={styles.confirmText}>{l.removeConfirm}</p>
      <div className={styles.actions}>
        <Button
          variant="danger"
          data-action="accounts-remove-confirm"
          onClick={() => {
            ui.setConfirmRemove(null);
            void accounts.act("remove", p.id, slot.id);
          }}
        >
          {l.remove}
        </Button>
        <Button variant="quiet" data-action="accounts-remove-keep" onClick={() => ui.setConfirmRemove(null)}>
          {l.keepIt}
        </Button>
      </div>
    </div>
  );
}
