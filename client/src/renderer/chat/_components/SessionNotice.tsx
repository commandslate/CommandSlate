// A session notice in the chat: CommandSlateMCP's
// tools missing and what to do, or the MCP servers
// the chat loaded that need signing in, a row each with its own Sign in.
// The engine classifies the roster and runs the
// sign-in; a row shows where it has got to. Once every row is connected the
// card shrinks to one quiet line.
import { CircleCheck, KeyRound, LoaderCircle, MoveRight, Unplug } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import type { ChatNotice as Notice, ChatNoticeServer as NoticeServer } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { useChatExtras } from "../_lib/chatExtras.ts";
import { busy, connectedOf, mcpHeadline, signInMcpServer, statusLine, toolsActions } from "../_lib/usageNotices.ts";
import styles from "./SessionNotice.module.scss";

const words = l10n.chatNotices;

export function SessionNotice(props: { notice: Notice }) {
  const { notice } = props;
  if (notice.kind === "workspaceTools") return <WorkspaceTools notice={notice} />;
  if (notice.kind === "mcpSignIn") return <McpSignIn notice={notice} />;
  return null;
}

function WorkspaceTools(props: { notice: Notice }) {
  return (
    <Frame kind="workspaceTools" header={<Header icon={<Unplug size={13} />} text={words.toolsHeadline} />}>
      <div className={cx(styles.block, styles.selectable)}>{words.toolsBody}</div>
      {toolsActions(props.notice).map((line) => (
        <Fragment key={line}>
          <Rule />
          <div className={styles.action}>
            <MoveRight size={13} className={styles.actionIcon} />
            <span className={styles.selectable}>{line}</span>
          </div>
        </Fragment>
      ))}
    </Frame>
  );
}

function McpSignIn(props: { notice: Notice }) {
  const { threadId } = useChatExtras();
  const servers = props.notice.servers ?? [];
  if (servers.length === 0) return null;
  // All connected: one quiet line.
  if (servers.every(connectedOf)) {
    const summary = servers.map((s) => `${s.label}: ${connectedOf(s) ? words.mcpConnectedLower : statusLine(s).toLowerCase()}`).join(" · ");
    return (
      <div className={styles.line} data-notice="mcpSignIn" data-settled>
        <CircleCheck size={13} className={styles.lineDone} />
        <span className={styles.lineText}>{summary}</span>
      </div>
    );
  }
  const failed = servers.some((s) => !s.needsAuth);
  return (
    <Frame kind="mcpSignIn" header={servers.length > 1 ? <Header icon={<KeyRound size={13} />} text={mcpHeadline(servers)} /> : undefined}>
      {servers.map((s, i) => (
        <Fragment key={s.name}>
          {i > 0 && <Rule />}
          <ServerRow server={s} onSignIn={threadId ? () => void signInMcpServer(threadId, s.name) : undefined} />
        </Fragment>
      ))}
      {failed && (
        <>
          <Rule />
          <div className={cx(styles.block, styles.note, styles.selectable)}>{words.mcpFailedNote}</div>
        </>
      )}
    </Frame>
  );
}

/** Its name, its sign-in state, and the action; the button comes back after a failure. */
function ServerRow(props: { server: NoticeServer; onSignIn?: () => void }) {
  const { server: s } = props;
  const state = s.signIn;
  const phase = state?.phase;
  const connected = phase === "connected";
  const failed = phase === "failed";
  const unavailable = phase === "unavailable";
  const running = busy(state);
  const status =
    phase === "connected"
      ? words.connected
      : phase === "asking"
        ? words.starting
        : phase === "opening"
          ? words.opening
          : phase === "waiting"
            ? (state?.message ?? words.waitingForBrowser)
            : phase === "failed"
              ? (state?.message ?? words.didNotWork)
              : phase === "unavailable"
                ? (state?.message ?? words.cannotSignIn)
                : statusLine(s);
  const tone = connected ? "success" : failed || unavailable ? "warning" : "quiet";
  const note = phase === undefined && !s.managed ? words.mcpSetUpElsewhere : undefined;
  let action: ReactNode = null;
  if (props.onSignIn && unavailable && state?.alternative) {
    action = (
      <Button variant="subtle" data-action="mcp-use-alternative" onClick={props.onSignIn}>
        {words.useFigmaDesktop}
      </Button>
    );
  } else if (props.onSignIn && !connected && !unavailable && s.canSignIn) {
    action = (
      <Button variant={running ? "quiet" : "subtle"} data-action="mcp-sign-in" onClick={props.onSignIn}>
        {running ? words.startOver : failed ? words.tryAgain : words.signIn}
      </Button>
    );
  }
  return (
    <div className={styles.row} data-server={s.name} data-phase={phase}>
      <span className={styles.lead}>
        {running ? <LoaderCircle size={11} className={styles.spinner} /> : <i className={cx(styles.dot, connected && styles.dotDone)} />}
      </span>
      <div className={styles.rowText}>
        <div className={styles.selectable}>
          <span className={styles.name}>{s.label}</span>
          <span className={cx(styles.status, styles[tone])}>{status}</span>
        </div>
        {note && <div className={cx(styles.note, styles.selectable)}>{note}</div>}
      </div>
      {action}
    </div>
  );
}

/** The frame every session notice shares: the raised surface and hairline of the composer. */
function Frame(props: { kind: string; header?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.frame} data-notice={props.kind}>
      {props.header && (
        <>
          {props.header}
          <Rule />
        </>
      )}
      {props.children}
    </div>
  );
}

function Header(props: { icon: ReactNode; text: string }) {
  return (
    <div className={styles.header}>
      <span className={styles.headerIcon}>{props.icon}</span>
      <span className={styles.headerText}>{props.text}</span>
    </div>
  );
}

const Rule = () => <div className={styles.rule} />;
