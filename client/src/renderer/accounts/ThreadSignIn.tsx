// The card over a thread's composer when the account the thread runs on is
// signed out: Sign in runs the CLI's own
// sign-in on that account through the hub, its browser page, device code and
// pasted code shown here; or the operator runs the login line in a terminal
// of their own and checks again. The hub's probe decides signed out; a chat
// that failed on a sign-in error has the probe run again, and stands for one
// on its own while the probe still reads signed in (an expired token).
import { CircleCheck, ExternalLink, KeyRound, LoaderCircle, LogIn, RotateCw, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ChatMessage } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { Button } from "../ui/Button.tsx";
import { CopyButton } from "../ui/CopyButton.tsx";
import { cx } from "../ui/cx.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { nameOf, nicknameOf, noticeText, threadSlotOf, useAccounts, type Accounts, type AccountProvider, type AccountSlot } from "./accounts.ts";
import styles from "./ThreadSignIn.module.scss";
import { AuthCodeField } from "./_components/AuthCodeField.tsx";

const l = l10n.accounts;

/** Harnesses read once a window for the threads on them; the bar's own read covers Claude at start. */
const probedFor = new Set<string>();

/** How long a finished sign-in's outcome is waited on: a probe takes twenty seconds at most. */
const AWAIT_OUTCOME_MS = 30_000;

/** The chat's last message, when it is an error that ended the turn other than a stop or a usage limit. */
function failureOf(messages: readonly ChatMessage[]): ChatMessage | undefined {
  const last = messages.at(-1);
  return last?.kind === "error" && last.fatal && !last.cancelled && !last.limit ? last : undefined;
}

export function ThreadSignIn(props: { threadId: string; provider: string; messages: readonly ChatMessage[] }) {
  const { threadId, provider } = props;
  /** A sign-in from here has ended and its outcome is not read yet: read again, and often. */
  const [awaiting, setAwaiting] = useState(false);
  const accounts = useAccounts(awaiting, { id: threadId, provider });
  const failure = failureOf(props.messages);
  const failureId = failure?.id;
  const { available, refresh } = accounts;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const p = accounts.view.providers.find((x) => x.id === provider);
  const slot = p ? threadSlotOf(p) : undefined;
  const signingInHere = accounts.view.signingIn?.providerId === provider && accounts.view.signingIn.slotId === slot?.id;
  /** The auth failure a sign-in or a check has since answered. */
  const [settled, setSettled] = useState<string | null>(null);
  /** Signed in from this card, until the next message or a close. */
  const [done, setDone] = useState<string | null>(null);
  const [terminal, setTerminal] = useState(false);

  // A thread on a harness not read yet reads it, so a signed-out one shows before the first send.
  useEffect(() => {
    if (!available || !p || slot?.probed || probedFor.has(provider)) return;
    probedFor.add(provider);
    void refreshRef.current(provider);
  }, [available, provider, p === undefined, slot?.probed]);

  // A turn that failed may have failed on a sign-in: read the account again.
  useEffect(() => {
    if (available && failureId !== undefined) void refreshRef.current(provider);
  }, [available, provider, failureId]);

  // A sign-in from here that ended: settled once the account reads signed in,
  // given up on a notice. The hub ends the session before it reads again.
  const wasSigningIn = useRef(false);
  const signedIn = slot?.probed === true && slot.state === "signedIn";
  const failedNotice = p?.notice?.error === true;
  useEffect(() => {
    if (signingInHere) {
      wasSigningIn.current = true;
      setAwaiting(false);
    } else if (wasSigningIn.current && !p?.probing && (signedIn || failedNotice)) {
      wasSigningIn.current = false;
      setAwaiting(false);
      if (signedIn && slot) {
        setSettled(failureId ?? null);
        setDone(slot.id);
      }
    } else if (wasSigningIn.current) {
      setAwaiting(true);
    }
  }, [signingInHere, signedIn, failedNotice, p?.probing, failureId, slot?.id]);

  // Waiting on the outcome is bounded: a probe that never answers leaves the card as it reads.
  useEffect(() => {
    if (!awaiting) return;
    const timer = window.setTimeout(() => ((wasSigningIn.current = false), setAwaiting(false)), AWAIT_OUTCOME_MS);
    return () => window.clearTimeout(timer);
  }, [awaiting]);

  // The next message clears the signed-in line.
  const count = props.messages.length;
  const seenAt = useRef(count);
  useEffect(() => {
    if (count !== seenAt.current) setDone(null);
    seenAt.current = count;
  }, [count]);

  if (!available || !p || !slot) return null;
  const signedOut = slot.probed && slot.state === "notSignedIn";
  const authFailed = failure?.auth === true && settled !== failure.id;
  if (!signedOut && !authFailed && !signingInHere) {
    if (done !== slot.id) return null;
    return (
      <div className={styles.band}>
        <section className={cx(styles.card, styles.doneCard)} data-part="thread-signed-in" aria-label={l.threadSignedInTitle(p.displayName)}>
          <header className={styles.head}>
            <CircleCheck size={15} className={styles.okIcon} />
            <span className={styles.title}>{failure ? l.threadSignedInResend(nameOf(p, slot)) : l.threadSignedIn(nameOf(p, slot))}</span>
            <IconButton title={l10n.close} aria-label={l10n.close} data-action="thread-signed-in-close" onClick={() => setDone(null)}>
              <X size={14} />
            </IconButton>
          </header>
        </section>
      </div>
    );
  }
  const checkAgain = async () => {
    await accounts.refresh(provider);
    // An auth failure the probe now reads past is the operator's to retry.
    if (failure) setSettled(failure.id);
  };
  return (
    <div className={styles.band}>
      <section className={styles.card} data-part="thread-sign-in" data-provider={provider} data-slot={slot.id} aria-label={l.threadSignInTitle(p.displayName)} role="region">
        <header className={styles.head}>
          <KeyRound size={15} className={styles.icon} />
          <span className={styles.title}>{l.threadSignInTitle(p.displayName)}</span>
          {p.probing && <LoaderCircle size={13} className={styles.spin} data-part="thread-sign-in-probing" />}
        </header>
        <p className={styles.words}>
          {signedOut ? l.threadSignedOutOf(p.displayName, accountName(p, slot)) : l.threadSignInExpired(p.displayName, accountName(p, slot))}
        </p>
        {signingInHere ? (
          <Progress accounts={accounts} onCancel={() => (wasSigningIn.current = false)} />
        ) : (
          <Choices accounts={accounts} provider={p} slot={slot} terminal={terminal} onTerminal={() => setTerminal((t) => !t)} onCheckAgain={checkAgain} />
        )}
        {p.notice?.error && !signingInHere && (
          <p className={styles.error} role="alert" data-part="thread-sign-in-notice">
            {noticeText(p, p.notice)}
          </p>
        )}
      </section>
    </div>
  );
}

/** The account in the card's words: none for the only one, its name where there are more. */
const accountName = (p: AccountProvider, slot: AccountSlot): string | null => (p.slots.length > 1 || nicknameOf(slot) ? nameOf(p, slot) : null);

function Choices(props: { accounts: Accounts; provider: AccountProvider; slot: AccountSlot; terminal: boolean; onTerminal: () => void; onCheckAgain: () => Promise<void> }) {
  const { accounts, provider: p, slot } = props;
  const elsewhere = accounts.view.signingIn !== null;
  const command = slot.loginCommand ?? p.binary;
  return (
    <>
      <div className={styles.actions}>
        <span title={elsewhere ? l.threadSignInElsewhere : undefined}>
          <Button variant="primary" disabled={elsewhere} data-action="thread-sign-in" onClick={() => void accounts.act("signIn", p.id, slot.id)}>
            <LogIn size={13} />
            {l.signIn}
          </Button>
        </span>
        <Button variant="quiet" aria-expanded={props.terminal} data-action="thread-sign-in-terminal" onClick={props.onTerminal}>
          <SquareTerminal size={13} />
          {l.threadSignInTerminal}
        </Button>
        <Button variant="quiet" disabled={p.probing} data-action="thread-sign-in-check" onClick={() => void props.onCheckAgain()}>
          <RotateCw size={13} />
          {l.threadSignInCheck}
        </Button>
      </div>
      {elsewhere && (
        <p className={styles.note} data-part="thread-sign-in-elsewhere">
          {l.threadSignInElsewhere}
        </p>
      )}
      {props.terminal && (
        <div className={styles.terminal} data-part="thread-sign-in-command">
          <p className={styles.note}>{l.threadSignInTerminalHow}</p>
          <div className={styles.command}>
            <code className={styles.commandText}>{command}</code>
            <CopyButton text={command} label={l.threadSignInCopy} />
          </div>
        </div>
      )}
    </>
  );
}

/** A sign-in on its way: the device code or the browser hint, its page, the pasted code, Cancel. */
function Progress(props: { accounts: Accounts; onCancel: () => void }) {
  const { accounts } = props;
  const status = accounts.view.loginStatus;
  const url = status?.url;
  const deviceCode = status?.phase === "deviceCode" ? status.text : undefined;
  const starting = !status || status.phase === "waiting";
  return (
    <div className={styles.progress} data-part="thread-sign-in-progress">
      <p className={styles.note}>
        <LoaderCircle size={13} className={styles.spin} />
        {starting ? l.threadSignInStarting : (deviceCode ?? l.finishInBrowser)}
      </p>
      {url && <p className={styles.url}>{url}</p>}
      <div className={styles.actions}>
        {url && (
          <a className={styles.link} href={url} target="_blank" rel="noreferrer" data-action="thread-sign-in-open">
            <ExternalLink size={13} />
            {l.openSignInPage}
          </a>
        )}
        <Button variant="quiet" data-action="thread-sign-in-cancel" onClick={() => (props.onCancel(), void accounts.act("cancelSignIn", ""))}>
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
