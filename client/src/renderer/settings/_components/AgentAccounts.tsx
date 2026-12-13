// Settings > Connections > Agent accounts: a card per agent, its CLI's
// version and updater (cliup1) in the head, then its accounts from the account
// hub (hacct1). Each account shows who it is and whether it is signed in, the
// default carries a badge and the others a Make default button, a signed-out
// one a Sign in button. A click on any account's name renames it, the system
// one's too; the rest (sign in again, merge, remove) sits in its ⋯ menu,
// removal asking first. A harness the hub does not list (not
// installed, or an engine without the hub) shows the sign-in state its own
// status command reads (hauth1). Nothing here signs a system account out: that
// stays the operator's own act at a terminal.
import {
  Check,
  CircleAlert,
  ExternalLink,
  GitMerge,
  Info,
  Laptop,
  LoaderCircle,
  LogIn,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserCheck,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { canAddTo, detailOf, limitReachedOf, mismatchText, nameOf, noticeText, resolvedOf, useAccounts, type AccountProvider, type Accounts, type AccountSlot } from "../../accounts/accounts.ts";
import { AccountName } from "../../accounts/_components/AccountName.tsx";
import { AuthCodeField } from "../../accounts/_components/AuthCodeField.tsx";
import { l10n } from "../../l10n.ts";
import { recall, remember } from "../../lib/remembered.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { ask, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { cx } from "../../ui/cx.ts";
import { HoverCard } from "../../ui/HoverCard.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { when } from "../../usage/usage.ts";
import styles from "./AgentAccounts.module.scss";
import { useSearchMark } from "./SettingRow.tsx";

const t = l10n.integrations;
const l = l10n.accounts;

/** What every card answers to in a search, besides its agent's name. */
const WORDS = "login sign in sign-in signed out account accounts switch add remove rename default";

type HarnessRow = {
  providerId: string;
  displayName: string;
  binary: string;
  installed: boolean;
  state: "signedIn" | "notSignedIn" | "unknown";
  unknownReason?: "notInstalled" | "noProbe" | "probeInconclusive" | "nodeMissing";
  homeEnvVar?: string;
  homePath?: string;
  credentialFilePresent: boolean;
};

type CliFailure = { kind: string; exitCode?: number; detail?: string; command?: string };

type CliStatus = {
  providerId: string;
  phase: "idle" | "notInstalled" | "checking" | "waitingForIdle" | "updating" | "upToDate" | "updated" | "failed";
  version?: string;
  latest?: string;
  checkedAtMs?: number;
  failure?: CliFailure;
};

type CliUpdates = { waitsForClosedSessions: boolean; statuses: CliStatus[] };

const busy = (s: CliStatus) => s.phase === "checking" || s.phase === "updating";

const Spinner = (props: { size?: number }) => <LoaderCircle size={props.size ?? 13} className={styles.spin} data-part="accounts-spinner" />;

/**
 * Every agent: its accounts where the hub has them, else its read sign-in
 * state, with its CLI's version and updater, and Re-check, which reads both
 * again. The hub's view is kept fresh while the page is open.
 */
export function AgentAccounts(props: { /** A paired computer whose agents these are; this one's when absent (env1). */ environmentId?: string }) {
  const auth = useHarnessAuth(props.environmentId);
  const accounts = useAccounts(true, undefined, props.environmentId);
  const updates = useCliUpdates(props.environmentId);
  const recheck = () => {
    auth.refresh();
    void accounts.refresh();
  };
  return (
    <AgentAccountsView
      rows={auth.rows}
      accounts={accounts}
      updates={updates.value}
      loading={auth.loading}
      failed={auth.failed ?? updates.failed}
      onRecheck={recheck}
      onUpdateNow={updates.updateNow}
    />
  );
}

// What the page read last is kept while the app runs: opened again, it shows
// at once and is checked over the top, so nothing moves unless something changed.
const KEPT_ROWS = "agentAccounts.harnessAuth";
const KEPT_UPDATES = "agentAccounts.cliUpdates";

/** Each harness's sign-in as its own status command reads it, read again on Re-check. */
function useHarnessAuth(environmentId?: string) {
  // Each computer's own: what this one read is never shown as another's.
  const kept = keptFor(KEPT_ROWS, environmentId);
  const [rows, setRows] = useState<HarnessRow[] | null>(() => recall<HarnessRow[]>(kept) ?? null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const refresh = useCallback(() => {
    setLoading(true);
    ask({ type: "harnessAuth" }, "harnessAuth", environmentId)
      .then((reply) => {
        setRows(remember(kept, reply.harnesses as unknown as HarnessRow[]));
        setFailed(null);
      })
      .catch((e: Error) => setFailed(e.message))
      .finally(() => setLoading(false));
  }, [environmentId, kept]);
  useEffect(refresh, [refresh]);
  return { rows, loading, failed, refresh };
}

/** Where a read is kept: under its own name for this computer, and under the paired computer's beside it. */
const keptFor = (key: string, environmentId?: string) => (environmentId && environmentId !== "local" ? `${key}@${environmentId}` : key);

/** The updater's statuses, read again while one is at work and on every focus. */
function useCliUpdates(environmentId?: string) {
  const kept = keptFor(KEPT_UPDATES, environmentId);
  const [value, setValue] = useState<CliUpdates | null>(() => recall<CliUpdates>(kept) ?? null);
  const [failed, setFailed] = useState<string | null>(null);
  const take = (reply: { waitsForClosedSessions: boolean; statuses: unknown[] }) => {
    setValue(remember<CliUpdates>(kept, { waitsForClosedSessions: reply.waitsForClosedSessions, statuses: reply.statuses as CliStatus[] }));
    setFailed(null);
  };
  const working = value?.statuses.some((s) => busy(s) || s.phase === "waitingForIdle") ?? false;
  useEffect(() => {
    let current = true;
    const read = () =>
      ask({ type: "cliUpdates" }, "cliUpdates", environmentId).then(
        (reply) => current && take(reply),
        (e: Error) => current && setFailed(e.message),
      );
    void read();
    // Quick while something moves; otherwise a slow look, so a check the clock started shows.
    const timer = window.setInterval(read, working ? 1500 : 15000);
    window.addEventListener("focus", read);
    return () => {
      current = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [working, environmentId]);
  const updateNow = (providerId: string) => {
    ask({ type: "updateCli", providerId }, "cliUpdates", environmentId).then(take, (e: Error) => setFailed(e.message));
  };
  return { value, failed, updateNow };
}

/** The harnesses to draw: those the status read found, in its order, then any only the hub knows. */
function harnessesOf(rows: HarnessRow[], providers: AccountProvider[]): { id: string; row?: HarnessRow; provider?: AccountProvider }[] {
  const listed = rows.map((row) => ({ id: row.providerId, row, provider: providers.find((p) => p.id === row.providerId) }));
  const more = providers.filter((p) => !rows.some((row) => row.providerId === p.id)).map((provider) => ({ id: provider.id, provider }));
  return [...listed, ...more];
}

/** Which account's removal question is open: one at a time across every card. */
type Ui = {
  removing: { provider: AccountProvider; slot: AccountSlot } | null;
  setRemoving: (target: { provider: AccountProvider; slot: AccountSlot } | null) => void;
};

/** What the group draws from, apart from where it is read; the storybook gives its own. */
function AgentAccountsView(props: {
  rows: HarnessRow[] | null;
  accounts: Accounts;
  updates: CliUpdates | null;
  loading: boolean;
  failed: string | null;
  onRecheck: () => void;
  onUpdateNow: (providerId: string) => void;
}) {
  const { accounts } = props;
  const [removing, setRemoving] = useState<Ui["removing"]>(null);
  const ui: Ui = { removing, setRemoving };
  // The first read of all: held until the hub's accounts are in too, so the cards do not change shape as they land.
  const hubPending = accounts.available && accounts.reading && accounts.view.providers.length === 0;
  const reading = (props.rows === null && props.loading) || (props.rows !== null && hubPending);
  const harnesses = reading ? [] : harnessesOf(props.rows ?? [], accounts.view.providers);
  const introMark = useSearchMark([l10n.prefs.harnessSignIn, WORDS]);
  return (
    <section className={styles.group} data-part="agent-accounts">
      <div className={styles.heading}>
        <h3 className={styles.title}>{l10n.prefs.harnessSignIn}</h3>
        <Button variant="quiet" data-action="harness-recheck" disabled={props.loading} onClick={props.onRecheck}>
          <RefreshCw size={13} className={props.loading && !reading ? styles.spin : undefined} />
          {t.recheck}
        </Button>
      </div>
      <p className={styles.intro} data-search={introMark}>
        {accounts.available ? t.intro : t.introReadOnly}{" "}
        <HowItWorks />
      </p>
      <div className={styles.cards} aria-busy={reading || undefined}>
        {reading && <ReadingCards />}
        {harnesses.map(({ id, row, provider }) => (
          <AgentCard
            key={id}
            id={id}
            row={row}
            provider={provider}
            accounts={accounts}
            ui={ui}
            status={props.updates?.statuses.find((s) => s.providerId === id)}
            waitsForClosedSessions={props.updates?.waitsForClosedSessions ?? false}
            onUpdateNow={() => props.onUpdateNow(id)}
          />
        ))}
      </div>
      {props.failed && <Refusal>{props.failed}</Refusal>}
      {removing && (
        <Confirm
          title={t.removeTitle(nameOf(removing.provider, removing.slot))}
          body={t.removeBody}
          action={l.remove}
          cancel={l.keepIt}
          danger
          onConfirm={() => accounts.act("remove", removing.provider.id, removing.slot.id)}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  );
}

/**
 * The first read, before anything is known: a card per agent the app knows of,
 * its logo and name already in place and one quiet account line pulsing, the
 * shape the cards then fill.
 */
function ReadingCards() {
  const providers = useStore((s) => s.providers);
  const known = providers.length > 0 ? providers.map((p) => ({ id: p.id, name: p.name })) : [{ id: "" }, { id: "" }, { id: "" }];
  return (
    <>
      {known.map((p, i) => (
        <section key={p.id || i} className={styles.card} data-part="accounts-reading" title={t.checking}>
          <header className={styles.cardHead}>
            <span className={styles.logo}>{p.id ? <ProviderLogo id={p.id} size={18} /> : <span className={styles.bone} />}</span>
            <div className={styles.titles}>
              {"name" in p ? <h4 className={styles.agentName}>{p.name}</h4> : <span className={cx(styles.bone, styles.boneName)} />}
              <span className={cx(styles.bone, styles.boneLine)} />
            </div>
          </header>
          <ul className={styles.accounts}>
            <li className={styles.account}>
              <div className={styles.accountLine}>
                <span className={cx(styles.avatar, styles.bone)} aria-hidden />
                <div className={styles.who}>
                  <span className={cx(styles.bone, styles.boneName)} />
                  <span className={cx(styles.bone, styles.boneLine)} />
                </div>
              </div>
            </li>
          </ul>
        </section>
      ))}
    </>
  );
}

/** The standing notes on how accounts work, behind a quiet link. */
function HowItWorks() {
  return (
    <HoverCard
      card={() => (
        <ul className={styles.reference}>
          {[t.note1, t.note2, t.note3].map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    >
      <span className={styles.howLink} tabIndex={0} data-part="accounts-how-it-works">
        <Info size={12} />
        {t.howItWorks}
      </span>
    </HoverCard>
  );
}

/** One agent: its head (logo, name, version, update), then its accounts or its read state. */
function AgentCard(props: {
  id: string;
  row?: HarnessRow;
  provider?: AccountProvider;
  accounts: Accounts;
  ui: Ui;
  status?: CliStatus;
  waitsForClosedSessions: boolean;
  onUpdateNow: () => void;
}) {
  const { id, row, provider: p, accounts, ui, status } = props;
  const name = p?.displayName ?? row?.displayName ?? id;
  const mark = useSearchMark([l10n.prefs.harnessSignIn, name, WORDS]);
  const notInstalled = row?.installed === false;
  const failure = status?.phase === "failed" ? status.failure : undefined;
  return (
    <section className={cx(styles.card, notInstalled && styles.cardMuted)} data-harness={id} data-provider={p?.id} data-search={mark}>
      <header className={styles.cardHead}>
        <span className={styles.logo}>
          <ProviderLogo id={id} size={18} />
        </span>
        <div className={styles.titles}>
          <h4 className={styles.agentName}>{name}</h4>
          {notInstalled ? (
            <span className={styles.subline}>{t.notInstalledShort}</span>
          ) : (
            status && <CliFacts status={status} name={name} waitsForClosedSessions={props.waitsForClosedSessions} />
          )}
        </div>
        <div className={styles.headEnd}>
          {p?.probing && <Spinner />}
          {row && <AboutHarness row={row} />}
          {status && !notInstalled && status.phase !== "notInstalled" && <UpdateButton status={status} onUpdateNow={props.onUpdateNow} />}
        </div>
      </header>
      {failure && <CliFailureNote failure={failure} name={name} />}
      {row && <HarnessNote row={row} />}
      {p && !notInstalled ? <AccountList accounts={accounts} provider={p} ui={ui} /> : row && !notInstalled && <ReadState row={row} />}
    </section>
  );
}

/** The CLI's version and what its updater is doing, as one quiet line under the agent's name. */
function CliFacts(props: { status: CliStatus; name: string; waitsForClosedSessions: boolean }) {
  const { status, name } = props;
  if (status.phase === "notInstalled") return null;
  const [state, tone] = stateText(status, name, props.waitsForClosedSessions);
  const checked = status.checkedAtMs ? t.cliCheckedAt(when(status.checkedAtMs)) : undefined;
  return (
    <span className={styles.subline} data-cli-update={status.providerId} title={checked}>
      {busy(status) && <Spinner size={11} />}
      {status.version && <span>{t.cliVersion(status.version)}</span>}
      {status.version && state && <span className={styles.sep}>·</span>}
      {state && <span className={tone}>{state}</span>}
    </span>
  );
}

function stateText(status: CliStatus, name: string, waitsForClosedSessions: boolean): [string | null, string | undefined] {
  switch (status.phase) {
    case "checking":
      return [t.cliChecking, undefined];
    case "waitingForIdle":
      return [waitsForClosedSessions ? t.cliWaitingWindows(name) : status.latest ? t.cliWaitingFor(status.latest, name) : t.cliWaiting(name), styles.warning];
    case "updating":
      return [status.latest ? t.cliUpdatingTo(status.latest) : t.cliUpdating, undefined];
    case "upToDate":
      return [t.cliUpToDate, styles.success];
    case "updated":
      return [t.cliUpdatedTo(status.version ?? ""), styles.success];
    default:
      return [null, undefined];
  }
}

/** Update now, as a quiet icon; spinning while the updater works. */
function UpdateButton(props: { status: CliStatus; onUpdateNow: () => void }) {
  const { status } = props;
  const working = busy(status) || status.phase === "waitingForIdle";
  return (
    <IconButton
      className={styles.headButton}
      title={t.cliUpdateNow}
      aria-label={t.cliUpdateNow}
      data-action={`cli-update-now-${status.providerId}`}
      disabled={working}
      onClick={props.onUpdateNow}
    >
      <RefreshCw size={14} className={busy(status) ? styles.spin : undefined} />
    </IconButton>
  );
}

/** The failure in plain words; the CLI's own last lines stay on hover. */
function CliFailureNote(props: { failure: CliFailure; name: string }) {
  const { failure: f, name } = props;
  const message: Record<string, string> = {
    startFailed: t.cliFailedStart(f.detail ?? ""),
    timedOut: t.cliFailedTimeout,
    permission: t.cliFailedPermission(name),
    network: t.cliFailedNetwork,
    filesInUse: t.cliFailedInUse(name),
    nodeMissing: t.needsNode(name),
    exitCode: t.cliFailedExit(f.exitCode ?? -1),
    versionUnchanged: t.cliFailedUnchanged(name, f.detail ?? ""),
    versionUnreadable: t.cliFailedUnreadable(name),
  };
  const hover = f.detail && f.kind !== "versionUnchanged" ? f.detail : undefined;
  return (
    <div className={cx(styles.banner, styles.bannerWarning)} data-cli-failure={f.kind}>
      <CircleAlert size={14} className={styles.bannerIcon} />
      <div className={styles.bannerBody}>
        <span title={hover}>{message[f.kind] ?? t.cliFailedExit(f.exitCode ?? -1)}</span>
        {f.kind === "permission" && f.command && (
          <div className={styles.command}>
            <code>{f.command}</code>
            <CopyButton text={f.command} />
          </div>
        )}
      </div>
    </div>
  );
}

/** How the harness's sign-in was read and where it keeps it, on hover; nothing to say shows no mark. */
function AboutHarness(props: { row: HarnessRow }) {
  const { row } = props;
  // A harness with no config-home setting signs in for the whole machine.
  const shared = !row.homeEnvVar && row.providerId !== "claude";
  const notes = [
    shared ? t.sharedWithMachine(row.binary) : row.homeEnvVar && row.homePath ? t.workspaceManaged(row.homeEnvVar, row.homePath) : null,
    row.credentialFilePresent && row.state === "unknown" && row.installed ? t.credentialFile : null,
  ].filter((n): n is string => n !== null);
  if (notes.length === 0 || !row.installed) return null;
  return (
    <HoverCard
      card={() => (
        <ul className={styles.reference}>
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    >
      <span className={styles.headButton} aria-label={t.howRead} title={t.howRead} tabIndex={0}>
        <Info size={14} />
      </span>
    </HoverCard>
  );
}

/** Why a harness's sign-in could not be read, when it could not. */
function HarnessNote(props: { row: HarnessRow }) {
  const { row } = props;
  if (row.state !== "unknown") return null;
  const note =
    row.unknownReason === "notInstalled"
      ? t.notInstalled(row.binary)
      : row.unknownReason === "noProbe"
        ? t.noProbe(row.displayName)
        : row.unknownReason === "probeInconclusive"
          ? t.inconclusive
          : row.unknownReason === "nodeMissing"
            ? t.needsNode(row.displayName)
            : null;
  return note && <p className={styles.cardNote}>{note}</p>;
}

/** The read sign-in state, for a harness the hub does not list. */
function ReadState(props: { row: HarnessRow }) {
  const { row } = props;
  const [tone, label] = row.state === "signedIn" ? [styles.success, t.signedIn] : row.state === "notSignedIn" ? [styles.warning, t.notSignedIn] : [styles.tertiary, t.statusUnknown];
  return (
    <div className={styles.readState} data-state={row.state}>
      <span className={cx(styles.statusDot, tone)} />
      <span className={tone}>{label}</span>
    </div>
  );
}

/** A harness's accounts, then the chats still on another account, its notice, and Add account. */
function AccountList(props: { accounts: Accounts; provider: AccountProvider; ui: Ui }) {
  const { accounts, provider: p, ui } = props;
  const resolved = resolvedOf(p);
  const busyHere = accounts.view.signingIn !== null;
  return (
    <>
      <ul className={styles.accounts}>
        {p.slots.map((slot) => (
          <AccountRow key={slot.id} accounts={accounts} provider={p} slot={slot} isDefault={slot.id === resolved?.id} ui={ui} />
        ))}
      </ul>
      {resolved && <Stale accounts={accounts} provider={p} resolved={resolved} />}
      {p.notice && (
        <div className={cx(styles.banner, p.notice.error ? styles.bannerDanger : styles.bannerInfo)} data-part="accounts-notice">
          {p.notice.error ? <CircleAlert size={14} className={styles.bannerIcon} /> : <Info size={14} className={styles.bannerIcon} />}
          <p className={cx(styles.bannerBody, styles.selectable)}>{noticeText(p, p.notice)}</p>
        </div>
      )}
      {canAddTo(p) && (
        <div className={styles.cardFoot}>
          <Button variant="quiet" disabled={busyHere} data-action="accounts-add" title={l.addAccount(p.displayName)} onClick={() => void accounts.act("add", p.id)}>
            <Plus size={14} />
            {t.addAccount}
          </Button>
        </div>
      )}
    </>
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
    <div className={cx(styles.banner, styles.bannerInfo)} data-part="accounts-stale">
      <RotateCcw size={14} className={styles.bannerIcon} />
      <div className={styles.bannerBody}>
        <p>{l.stalePanes(names.length, shown)}</p>
        <span title={signedOut ? l.accountInUseSignedOut : l.eachPaneRestarts}>
          <Button variant="subtle" disabled={disabled} data-action="accounts-restart" onClick={() => void accounts.act("restartStale", p.id)}>
            {p.restarting ? l.restarting : l.restartOnThisAccount}
          </Button>
        </span>
      </div>
    </div>
  );
}

/** One account: who it is and whether it is signed in, its main action, and the rest in its menu. */
function AccountRow(props: { accounts: Accounts; provider: AccountProvider; slot: AccountSlot; isDefault: boolean; ui: Ui }) {
  const { accounts, provider: p, slot, isDefault, ui } = props;
  const { signingIn, loginStatus } = accounts.view;
  const workspace = useStore((s) => s.workspaceDir);
  const signingInHere = signingIn?.providerId === p.id && signingIn.slotId === slot.id;
  const otherBusy = signingIn !== null && !signingInHere;
  const [renaming, setRenaming] = useState(false);
  const state = slot.probed ? slot.state : null;
  const duplicate = slot.duplicateOf ? p.slots.find((s) => s.id === slot.duplicateOf) : undefined;
  const mismatch = !slot.isAmbient && slot.probed && p.hasProbeableIdentity && slot.mismatched;
  const name = nameOf(p, slot);
  const detail = detailOf(slot);
  const out = limitReachedOf(slot.limit) ? (slot.limit?.resetLabel ? l.outUntil(slot.limit.resetLabel) : l.out) : undefined;

  const [statusLabel, statusTone] = signingInHere
    ? [l.signingIn, styles.busy]
    : state === "signedIn"
      ? [t.signedIn, styles.success]
      : state === "notSignedIn"
        ? [l.signedOut, styles.warning]
        : state === "unknown"
          ? [l.unknown, styles.tertiary]
          : [l.checking, styles.tertiary];

  const main = signingInHere ? null : state === "notSignedIn" ? (
    <Button variant="primary" disabled={otherBusy} data-action="accounts-row-sign-in" onClick={() => void accounts.act("signIn", p.id, slot.id)}>
      <LogIn size={13} />
      {l.signIn}
    </Button>
  ) : isDefault ? (
    <span className={styles.defaultBadge} title={p.pinnedHere ? t.pinnedTooltip : t.defaultTooltip} data-part="accounts-default">
      {p.pinnedHere ? <Pin size={12} /> : <Check size={12} strokeWidth={2.5} />}
      {p.pinnedHere ? l.pinnedHere : t.defaultBadge}
    </span>
  ) : (
    <Button variant="subtle" disabled={otherBusy} title={t.makeDefaultTooltip} data-action="accounts-make-default" onClick={() => void accounts.act("switch", p.id, slot.id)}>
      {t.makeDefault}
    </Button>
  );

  return (
    <li className={styles.account} data-slot={slot.id}>
      <div className={styles.accountLine}>
        <span className={cx(styles.avatar, isDefault && styles.avatarDefault)} aria-hidden>
          {slot.isAmbient ? <Laptop size={15} /> : initialOf(name)}
          <span className={cx(styles.avatarDot, statusTone)} />
        </span>
        <div className={styles.who}>
          <AccountName accounts={accounts} provider={p} slot={slot} renaming={renaming} onRenamed={() => setRenaming(false)} className={styles.accountName} />
          <span className={styles.detail}>
            <span className={statusTone} data-part="accounts-state" data-state={signingInHere ? "signingIn" : (state ?? "checking")}>
              {statusLabel}
            </span>
            {detail && (
              <>
                <span className={styles.sep}>·</span>
                <span className={styles.detailText}>{detail}</span>
              </>
            )}
          </span>
        </div>
        {duplicate && (
          <span className={styles.chip} title={l.signedInAsTheSame(nameOf(p, duplicate))} data-part="accounts-duplicate">
            {slot.mergePostponed ? l.duplicateMergesLater : l.duplicate}
          </span>
        )}
        {out && (
          <span className={cx(styles.chip, styles.chipWarning)} data-part="accounts-out">
            {out}
          </span>
        )}
        {main}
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
              <MoreHorizontal size={16} />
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
                <MenuItem icon={<Pencil size={14} />} data-action="accounts-rename" onClick={then(() => setRenaming(true))}>
                  {l.rename}
                </MenuItem>
                {mismatch && (
                  <MenuItem icon={<UserCheck size={14} />} disabled={otherBusy} data-action="accounts-affirm" onClick={then(() => void accounts.act("affirm", p.id, slot.id))}>
                    {l.thisIsRight}
                  </MenuItem>
                )}
                <MenuItem
                  icon={<LogIn size={14} />}
                  disabled={otherBusy || signingInHere}
                  hint={slot.isAmbient ? t.systemAccountHint(p.configDirName) : undefined}
                  data-action="accounts-sign-in"
                  onClick={then(() => void accounts.act("signIn", p.id, slot.id))}
                >
                  {state === "signedIn" ? l.signInAgain : l.signIn}
                </MenuItem>
                {workspace && (
                  <MenuItem icon={<Pin size={14} />} disabled={otherBusy} data-action="accounts-use-only-here" onClick={then(() => void accounts.act("useOnlyHere", p.id, slot.id))}>
                    {l.useOnlyHere}
                  </MenuItem>
                )}
                {!slot.isAmbient && duplicate && (
                  <MenuItem icon={<GitMerge size={14} />} disabled={otherBusy} data-action="accounts-merge" onClick={then(() => void accounts.act("merge", p.id))}>
                    {l.mergeInto(nameOf(p, duplicate))}
                  </MenuItem>
                )}
                {!slot.isAmbient && !duplicate && (
                  <>
                    <MenuSeparator />
                    <MenuItem icon={<Trash2 size={14} />} danger data-action="accounts-remove" onClick={then(() => ui.setRemoving({ provider: p, slot }))}>
                      {l.remove}…
                    </MenuItem>
                  </>
                )}
              </>
            );
          }}
        </Menu>
      </div>
      {mismatch && (
        <p className={styles.rowWarning} data-part="accounts-mismatch">
          {mismatchText(p, slot)}
        </p>
      )}
      {signingInHere && <SignIn accounts={accounts} status={loginStatus} />}
    </li>
  );
}

/** The first letter of an account's name, for its avatar. */
const initialOf = (name: string) => (name.trim()[0] ?? "?").toUpperCase();

/** A sign-in on its way: the CLI's device code or the browser hint, its page, Cancel, and the code field. */
function SignIn(props: { accounts: Accounts; status: Accounts["view"]["loginStatus"] }) {
  const { accounts, status } = props;
  const url = status?.url;
  const deviceCode = status?.phase === "deviceCode" ? status.text : undefined;
  const starting = !status || status.phase === "waiting";
  return (
    <div className={styles.signIn} data-part="accounts-sign-in">
      <div className={styles.signInHead}>
        <Spinner />
        <p className={styles.signInText}>{starting && !url ? l.threadSignInStarting : (deviceCode ?? l.finishInBrowser)}</p>
      </div>
      {url && <p className={styles.url}>{url}</p>}
      <div className={styles.signInActions}>
        {url && (
          <Button variant="primary" data-action="accounts-open-sign-in" onClick={() => window.open(url)}>
            <ExternalLink size={13} />
            {l.openSignInPage}
          </Button>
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
