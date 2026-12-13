// Settings > Connections > Git hosts: a card for git itself, then one per
// host CLI (gh, glab, gt), whether each is installed (and signed in, or
// named for git), and when it is not, the steps to get it there with a
// Check now. Nothing here installs or signs in: the operator runs each
// command in their own terminal.
import { Check, ExternalLink, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { GitCli, GitHostCli } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { gitHostClis, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { cx } from "../../ui/cx.ts";
import { Note, Refusal } from "../../ui/Text.tsx";
import styles from "./GitHostsSection.module.scss";
import { HostLogo } from "./HostLogo.tsx";
import { useSearchMark } from "./SettingRow.tsx";

type Platform = "darwin" | "win32" | "linux";
type HostId = GitHostCli["id"];

/** How a CLI is installed: a command for the platform, else its guide. */
type Install = { command?: Partial<Record<Platform, string>>; guide: string };

const GIT_INSTALL: Install = {
  command: { darwin: "xcode-select --install", win32: "winget install --id Git.Git -e", linux: "sudo apt install git" },
  guide: "https://git-scm.com/downloads",
};

const INSTALL: Record<HostId, Install> = {
  github: {
    command: { darwin: "brew install gh", win32: "winget install --id GitHub.cli" },
    guide: "https://github.com/cli/cli#installation",
  },
  gitlab: {
    command: { darwin: "brew install glab", win32: "winget install --id GLab.GLab" },
    guide: "https://gitlab.com/gitlab-org/cli#installation",
  },
  gitea: {
    command: { darwin: "brew install gitea-cli", linux: "brew install gitea-cli" },
    guide: "https://gitea.com/gitea/cli#installation",
  },
};

const SIGN_IN: Record<HostId, string> = {
  github: "gh auth login",
  gitlab: "glab auth login",
  gitea: "gt auth login",
};

/** Shown before the first answer, so the page has its shape at once. */
const ORDER: HostId[] = ["github", "gitlab", "gitea"];

type Answer = Awaited<ReturnType<typeof gitHostClis>>;

/** Git and the host CLIs, read once on open and again on Check now. */
function useClis(environmentId?: string) {
  const remote = environmentId !== undefined && environmentId !== "local";
  const served = useStore((s) =>
    remote ? s.environments.some((e) => e.id === environmentId && e.state === "ready" && e.capabilities?.includes("gtw1") === true) : (s.status?.capabilities?.includes("gtw1") ?? false),
  );
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const check = useCallback(() => {
    if (!served) return;
    setChecking(true);
    setFailed(null);
    gitHostClis(environmentId)
      .then(setAnswer, (e: Error) => setFailed(e.message))
      .finally(() => setChecking(false));
  }, [served, environmentId]);
  useEffect(check, [check]);
  return { remote, served, answer, checking, failed, check };
}

/** Git and its hosts' CLIs on this computer, or with [environmentId] on a paired one (env1). */
export function GitHostsSection(props: { environmentId?: string }) {
  const { remote, served, answer, checking, failed, check } = useClis(props.environmentId);
  const here = (useStore((s) => s.machine?.platform) as Platform | undefined) ?? "darwin";
  // A paired computer does not say what it runs, so it gets each install's guide and no command of this one's.
  const platform: Platform | null = remote ? null : here;
  const mark = useSearchMark([l10n.settingsParts.gitHosts, "git hosts github gitlab gitea git gh glab gt cli sign in install name email"]);
  const known = answer !== null;
  const git: GitCli = answer?.git ?? { state: "missing" };
  const hosts: GitHostCli[] = answer?.hosts ?? ORDER.map((id) => ({ id, cli: SIGN_IN[id].split(" ")[0]!, state: "missing" }));
  const shared = { known, checking, onCheck: check };
  return (
    <section className={styles.group} data-search={mark}>
      <div className={styles.heading}>
        <p className={styles.intro}>{l10n.gitHosts.intro}</p>
        <Button variant="subtle" className={styles.checkAll} data-action="check-git-hosts" disabled={!served || checking} onClick={check}>
          <RefreshCw size={13} className={cx(checking && styles.spin)} />
          {checking ? l10n.gitHosts.checking : l10n.gitHosts.checkNow}
        </Button>
      </div>
      {!served && <Note>{l10n.gitHosts.notServed}</Note>}
      {failed && <Refusal>{l10n.gitHosts.failed(failed)}</Refusal>}
      <div className={styles.cards}>
        <Card {...shared} {...gitCard(git, platform)} own />
        {hosts.map((host) => (
          <Card key={host.id} {...shared} {...hostCard(host, platform)} />
        ))}
      </div>
    </section>
  );
}

type Step = { title: string; about?: string; commands: string[]; guide?: string };

/** What a card shows, whichever CLI it is for. */
type Shown = { id: string; name: string; cli: string; state: string; stateLabel: string; ready: boolean; subline: string; version?: string | null; steps: Step[] };

function gitCard(git: GitCli, platform: Platform | null): Shown {
  const text = l10n.gitHosts.git;
  const steps: Step[] = [];
  if (git.state === "missing") {
    const command = platform ? GIT_INSTALL.command?.[platform] : undefined;
    steps.push({
      title: l10n.gitHosts.installStep,
      about: platform === "darwin" ? text.installMac : undefined,
      commands: command ? [command] : [],
      guide: GIT_INSTALL.guide,
    });
  }
  if (git.state !== "ready") {
    const commands = [
      !git.name && `git config --global user.name "${text.namePlaceholder}"`,
      !git.email && `git config --global user.email "${text.emailPlaceholder}"`,
    ].filter((c): c is string => !!c);
    steps.push({ title: text.identityStep, about: text.identityAbout, commands });
  }
  const who = git.name && git.email ? `${git.name} <${git.email}>` : null;
  return {
    id: "git",
    name: text.name,
    cli: "git",
    state: git.state,
    stateLabel: text.state[git.state],
    ready: git.state === "ready",
    subline: git.state === "ready" && who ? text.commitsAs(who) : text.uses,
    version: git.version,
    steps,
  };
}

function hostCard(host: GitHostCli, platform: Platform | null): Shown {
  const text = l10n.gitHosts;
  const install = INSTALL[host.id];
  const installCommand = platform ? install.command?.[platform] : undefined;
  const ready = host.state === "ready";
  // Each step the host still needs, in order; a done one stays out.
  const steps: Step[] = [];
  if (host.state === "missing") steps.push({ title: text.installStep, commands: installCommand ? [installCommand] : [], guide: install.guide });
  if (!ready) steps.push({ title: text.signInStep, about: text.signInAbout, commands: [SIGN_IN[host.id]] });
  return {
    id: host.id,
    name: text.names[host.id] ?? host.id,
    cli: host.cli,
    state: host.state,
    stateLabel: text.state[host.state],
    ready,
    subline: ready && host.account ? text.signedInAs(host.account) : (text.uses[host.id] ?? ""),
    version: host.version,
    steps,
  };
}

function Card(props: Shown & { known: boolean; checking: boolean; onCheck: () => void; own?: boolean }) {
  const { known, ready } = props;
  const text = l10n.gitHosts;
  const state = known ? props.state : "unknown";
  return (
    <article className={cx(styles.card, props.own && styles.own, known && ready && styles.ready)} data-host={props.id} data-state={state}>
      <header className={styles.head}>
        <span className={styles.logo}>
          <HostLogo id={props.id} size={20} />
        </span>
        <div className={styles.titles}>
          <div className={styles.nameLine}>
            <h4 className={styles.name}>{props.name}</h4>
            <code className={styles.cli}>{props.cli}</code>
          </div>
          <div className={styles.subline}>{props.subline}</div>
        </div>
        <span className={styles.pill} data-pill={state}>
          {known && ready ? <Check size={12} strokeWidth={2.5} /> : <span className={styles.dot} />}
          {known ? props.stateLabel : text.checkedNever}
        </span>
      </header>
      {known && ready && props.version && <div className={styles.version}>{props.version}</div>}
      {known && !ready && (
        <div className={styles.setup}>
          <ol className={styles.steps}>
            {props.steps.map((step, index) => (
              <li key={step.title} className={styles.step}>
                <span className={styles.stepNumber}>{index + 1}</span>
                <div className={styles.stepBody}>
                  <div className={styles.stepTitle}>
                    {step.title}
                    {step.guide && (
                      <a className={styles.guide} href={step.guide} target="_blank" rel="noreferrer" data-action="install-guide">
                        {text.installGuide}
                        <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                  {step.about && <div className={styles.stepAbout}>{step.about}</div>}
                  {step.commands.map((command) => (
                    <div key={command} className={styles.command}>
                      <code className={styles.commandText}>{command}</code>
                      <CopyButton text={command} />
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ol>
          <div className={styles.setupFoot}>
            <span>{text.thenCheck}</span>
            <Button variant="primary" data-action="check-now" disabled={props.checking} onClick={props.onCheck}>
              <RefreshCw size={13} className={cx(props.checking && styles.spin)} />
              {props.checking ? text.checking : text.checkNow}
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}
