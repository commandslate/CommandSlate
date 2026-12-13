import { CircleCheck, Download, Info, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import type { ChatMessage, ChatSetupCard } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { getState } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { useChatExtras } from "../_lib/chatExtras.ts";
import { installOf, installPackages, type InstallOutcome } from "../_lib/toolCards.ts";
import { StepRow } from "./StepRow.tsx";
import styles from "./ToolCard.module.scss";

const t = () => l10n.toolCards;

const isPackages = (setup: ChatSetupCard) => setup.failure === "dartPackages" || setup.failure === "nodeModules";

/** The one-line explanation of the failure. */
function failureSentence(setup: ChatSetupCard): string {
  switch (setup.failure) {
    case "dartPackages":
      return t().setupDartPackages;
    case "nodeModules":
      return t().setupNodeModules;
    case "pythonModule":
      return t().setupPythonModule(setup.subject ?? "?");
    case "toolMissing":
      return t().setupToolMissing(setup.subject ?? "?");
    default:
      return setup.subject ? t().setupPortInUse(setup.subject) : t().setupPortInUseUnnamed;
  }
}

/** The muted line a resolved setup step folds to. */
function resolvedSentence(setup: ChatSetupCard): string {
  const by = setup.fixedBy;
  if (isPackages(setup)) return by ? t().setupResolvedPackagesBy(by) : t().setupResolvedPackages;
  return by ? t().setupResolvedWorkedLater(by) : failureSentence(setup);
}

/**
 * A command that failed only because the checkout was not set up yet: the ordinary step row, told calmly (an info mark,
 * "Setup", what was missing) and not counted as a failure. Resolved, it is a
 * muted line saying what fixed it. A packages card the turn ended on offers
 * Install packages, and follows the install in place.
 */
export function SetupStep(props: { step: ChatMessage }) {
  const setup = props.step.card?.setup;
  const { threadId, working } = useChatExtras();
  if (!setup) return null;
  const resolved = setup.resolved === true;
  const dir = setup.directory;
  // An install outlives its turn, so a running one shows even once resolved.
  const action = threadId && dir && ((setup.canInstall && !working) || installOf(dir)) ? <InstallAction threadId={threadId} directory={dir} /> : undefined;
  return (
    <div data-step="setup" data-resolved={resolved || undefined}>
      <StepRow
        icon={resolved ? <CircleCheck size={15} className={styles.quiet} /> : <Info size={15} className={styles.quiet} />}
        verb={t().setupVerb}
        detail={resolved ? resolvedSentence(setup) : failureSentence(setup)}
        extras={action}
      >
        {props.step.result ? <pre className={styles.output}>{props.step.result}</pre> : undefined}
      </StepRow>
    </div>
  );
}

/** "Install packages", and once clicked, the install's progress in place. */
function InstallAction(props: { threadId: string; directory: string }) {
  const { threadId, directory } = props;
  const [run, setRun] = useState(() => installOf(directory));
  const [outcome, setOutcome] = useState<InstallOutcome | null>(null);
  useEffect(() => {
    if (!run) return;
    let live = true;
    void run.then((o) => live && setOutcome(o));
    return () => {
      live = false;
    };
  }, [run]);
  const start = () => {
    setOutcome(null);
    setRun(installPackages(getState().workspaceDir ?? "", threadId, directory));
  };
  const button = (
    <Button variant="subtle" data-action="setup-install" onClick={start}>
      <Download size={14} />
      {t().setupInstallPackages}
    </Button>
  );
  if (!run) return <div className={styles.install}>{button}</div>;
  if (!outcome)
    return (
      <div className={styles.install} data-state="installing">
        <LoaderCircle size={13} className={styles.spinner} />
        <span className={styles.meta}>{t().setupInstalling}</span>
      </div>
    );
  if (outcome.ok)
    return (
      <div className={styles.install} data-state="done">
        <span className={styles.meta}>{t().setupInstallDone}</span>
      </div>
    );
  return (
    <div className={`${styles.install} ${styles.installFailed}`} data-state="failed">
      <span className={styles.meta}>{t().setupInstallFailed(outcome.note)}</span>
      {button}
    </div>
  );
}
