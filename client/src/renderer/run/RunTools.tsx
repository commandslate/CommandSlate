// Run Tools in the bottom panel, beside the terminals: the dev servers list
// (every run on the workspace, grouped by thread) over what each checkout can
// run. The engine finds the targets and keeps the runs (runt1); a run's
// output is its terminal in this panel.
import { RefreshCw } from "lucide-react";

import { l10n } from "../l10n.ts";
import { Eyebrow } from "../ui/Eyebrow.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Spacer } from "../ui/Text.tsx";
import { DevServers } from "./_components/DevServers.tsx";
import { RunTargets } from "./_components/RunTargets.tsx";
import { loadRunTargets, loadRuns, useRunTools } from "./_lib/runTools.ts";
import styles from "./RunTools.module.scss";

export function RunTools() {
  const checkouts = useRunTools((s) => s.checkouts);
  const groups = useRunTools((s) => s.groups);
  const busy = useRunTools((s) => s.busy);
  const error = useRunTools((s) => s.error);
  return (
    <div className={styles.runTools} aria-label={l10n.runTools}>
      <section className={styles.section}>
        <div className={styles.head}>
          <Eyebrow>{l10n.runDevServers}</Eyebrow>
        </div>
        <DevServers groups={groups} busy={busy} />
      </section>
      <section className={styles.section}>
        <div className={styles.head}>
          <Eyebrow>{l10n.runTargets}</Eyebrow>
          <Spacer />
          <IconButton title={l10n.runToolsRefresh} data-action="refresh-run-targets" onClick={() => (void loadRunTargets(), void loadRuns())}>
            <RefreshCw size={12} />
          </IconButton>
        </div>
        <RunTargets checkouts={checkouts} groups={groups} busy={busy} error={error} />
      </section>
    </div>
  );
}
