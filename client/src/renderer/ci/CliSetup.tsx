// What to do when a repo's host CLI (gh or glab) is missing or signed out:
// says which CLI, how to fix it, and offers Check again and its install page.
// Shared by the Checks and Pull requests panels.
import { ExternalLink, KeyRound, RotateCw, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../l10n.ts";
import { useStore } from "../store.ts";
import { openPage } from "./ci.ts";
import styles from "./CliSetup.module.scss";

type Host = "github" | "gitlab";

/** The CLI each host is read with, how to sign in, and where to get it. */
const CLIS = {
  github: { cli: "gh", login: "gh auth login", install: "https://cli.github.com" },
  gitlab: { cli: "glab", login: "glab auth login", install: "https://gitlab.com/gitlab-org/cli#installation" },
} as const;

/** What to say when the host's CLI is missing or signed out; nothing otherwise, or when the host is unknown. */
export function cliSetup(host: Host | undefined, note: string, on?: string): { title: string; hint: ReactNode; cli: string; install?: string } | undefined {
  if (!host || (note !== "noCli" && note !== "signedOut")) return undefined;
  const at = CLIS[host];
  // The CLI is the one on the computer the thread runs on (env1): said, so nobody signs in on the wrong one.
  const signedOut = on ? l10n.ciCliSignedOutHintOn(on) : l10n.ciCliSignedOutHint;
  return note === "noCli"
    ? {
        title: on ? l10n.ciCliMissingOn(l10n.ciCliHost[host], at.cli, on) : l10n.ciCliMissing(l10n.ciCliHost[host], at.cli),
        hint: on ? l10n.ciCliMissingHintOn(on) : l10n.ciCliMissingHint,
        cli: at.cli,
        install: at.install,
      }
    : {
        title: on ? l10n.ciCliSignedOutOn(at.cli, on) : l10n.ciCliSignedOut(at.cli),
        hint: (
          <>
            {signedOut.before} <code className={styles.command}>{at.login}</code> {signedOut.after}
          </>
        ),
        cli: at.cli,
      };
}

export function CliSetup(props: { host: Host | undefined; note: string; busy?: boolean; onRecheck?: () => void; className?: string }) {
  const on = useStore((s) => (s.view === "thread" && s.threadId ? s.remoteThreadHosts[s.threadId]?.hostName : undefined));
  const setup = cliSetup(props.host, props.note, on);
  if (!setup) return null;
  return (
    <div className={`${styles.setup} ${props.className ?? ""}`} data-cli-setup={props.note} data-cli-on={on}>
      <span className={styles.mark} aria-hidden>
        {props.note === "noCli" ? <SquareTerminal size={14} /> : <KeyRound size={14} />}
      </span>
      <div className={styles.text}>
        <span className={styles.title}>{setup.title}</span>
        <span className={styles.hint}>{setup.hint}</span>
      </div>
      <div className={styles.actions}>
        {props.onRecheck && (
          <button type="button" className={styles.button} disabled={props.busy} data-action="ci-recheck" onClick={props.onRecheck}>
            <RotateCw size={12} className={props.busy ? styles.spin : undefined} />
            {l10n.ciRecheck}
          </button>
        )}
        {setup.install && (
          <button type="button" className={styles.button} data-action="ci-install-cli" onClick={() => openPage(setup.install)}>
            {l10n.ciCliInstall(setup.cli)}
            <ExternalLink size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
