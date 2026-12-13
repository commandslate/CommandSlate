// A build's live card on its step: its name, elapsed
// time, current step, output as it arrives, and its verdict. The engine
// judges the run and reads a backgrounded one's output file (`chat_work.rs`);
// this draws what it sent. A run an agent started with slatectl (runcard1)
// gets one too, with a way to its terminal and to stop it.
import { ChevronDown, Eye, FlaskConical, Hammer, LoaderCircle, ShieldCheck, Square, SquareTerminal } from "lucide-react";
import { useState } from "react";

import type { ChatBuild, ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { showRun, stopRun, stopThread, useStore } from "../../store.ts";
import { useChatExtras } from "../_lib/chatExtras.ts";
import { buildVerb, elapsedOf, formatElapsed, glanceLines, looksLikeError } from "../_lib/liveWork.ts";
import styles from "./BuildCard.module.scss";

const ICONS = { build: Hammer, test: FlaskConical, check: ShieldCheck, command: SquareTerminal, monitor: Eye };

/** Whether the turn [threadId]'s chat is on can still be stopped from here. */
function useTurnLive(threadId: string | undefined): boolean {
  return useStore((s) => s.chat?.working === true && threadId !== undefined && s.threadId === threadId);
}

export function BuildCard(props: { step: ChatMessage; build: ChatBuild }) {
  const { build } = props;
  const { threadId } = useChatExtras();
  const [open, setOpen] = useState(false);
  const running = build.outcome === "running";
  const failed = build.outcome === "failed";
  const now = useNow(running);
  const turnLive = useTurnLive(threadId);
  const Icon = ICONS[build.kind];
  const lines = build.lines ?? [];
  const glance = glanceLines(build);
  const what = build.kind === "build" ? l10n.chatWork.theBuildOutput : l10n.chatWork.theOutput;
  // A slatectl run (runcard1) says what it runs, not the call that started it, and outlives the turn.
  const run = build.runSession;
  const command = run ? (build.command ?? build.label) : (props.step.detail ?? build.label);
  const stop = run ? () => void stopRun(run) : turnLive ? () => void stopThread() : undefined;
  const stopLabel = run ? l10n.chatWork.stopRun : l10n.chatWork.stopTurn;
  return (
    <div className={styles.card} data-item="build" data-outcome={build.outcome}>
      <div className={styles.head}>
        <Icon size={15} className={styles.icon} />
        <span className={styles.verb}>{buildVerb(build)}</span>
        {/* While it runs, the head says how far it is, in place, rather than a line under it that goes when it ends. */}
        <span className={styles.command} title={command}>
          {running && build.phase ? build.phase : command}
        </span>
        {/* The spinner sits left of the time, so the time stays put when it goes. */}
        <span className={styles.elapsed}>
          {running && <LoaderCircle size={12} className={styles.spin} />}
          {formatElapsed(elapsedOf(build, now))}
        </span>
        {/* Both buttons keep their slot when absent, so the time does not move as the build starts, prints or ends. */}
        {run && (
          <button className={styles.action} title={l10n.chatWork.showRun} aria-label={l10n.chatWork.showRun} onClick={() => void showRun(run)}>
            <SquareTerminal size={13} />
          </button>
        )}
        {running && stop ? (
          <button className={styles.action} title={stopLabel} aria-label={stopLabel} onClick={stop}>
            <Square size={12} />
          </button>
        ) : (
          <span className={styles.action} aria-hidden />
        )}
        {lines.length > 0 ? (
          <button
            className={styles.action}
            aria-expanded={open}
            aria-label={open ? l10n.chatWork.collapse(what) : l10n.chatWork.expand(what)}
            onClick={() => setOpen(!open)}
          >
            <ChevronDown size={14} className={styles.chevron} />
          </button>
        ) : (
          <span className={styles.action} aria-hidden />
        )}
      </div>
      {/* Its output stays behind the chevron while it runs; a failure shows its last lines, as it ends. */}
      {open ? (
        <Log lines={lines} />
      ) : (
        failed && (
          <>
            {glance.length > 0 && <Log lines={glance} />}
            {build.exitCode !== undefined && <div className={styles.exit}>{l10n.chatWork.exitCode(build.exitCode)}</div>}
          </>
        )
      )}
    </div>
  );
}

/** Output lines in a box of their own, the breaking ones set apart. */
function Log(props: { lines: string[] }) {
  return (
    <div className={styles.log}>
      {props.lines.map((line, k) => (
        <div key={k} className={styles.line} data-error={looksLikeError(line) || undefined}>
          {line || " "}
        </div>
      ))}
    </div>
  );
}
