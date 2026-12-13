// The first run's permissions screen, asked once. The engine keeps the
// record (permissions.json), so a step settled here, or in the app, never
// comes back in either.
import { useState } from "react";

import { l10n } from "../l10n.ts";
import {
  askPermission,
  openPermissionSettings,
  pickFolders,
  settlePermissions,
  useStore,
  type PermissionOutcome,
  type PermissionStep,
} from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Refusal } from "../ui/Text.tsx";
import { PermissionRow } from "./PermissionRow.tsx";
import styles from "./PermissionsScreen.module.scss";
import { Stage, StageFoot } from "./Stage.tsx";

export function PermissionsScreen(props: { steps: PermissionStep[] }) {
  const record = useStore((s) => s.permissions);
  // What this screen has settled so far; written to the record on Continue.
  const [outcomes, setOutcomes] = useState<Partial<Record<PermissionStep, PermissionOutcome>>>({ keychain: "notNeeded" });
  const [reposFolder, setReposFolder] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<PermissionStep | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  // Nothing is saved here yet, so the keychain has nothing to ask for.
  const shown = props.steps.filter((step) => step !== "keychain");
  const settle = (step: PermissionStep, outcome: PermissionOutcome) => setOutcomes((o) => ({ ...o, [step]: outcome }));
  const recommended = record?.recommendedReposFolder ?? "";
  const useRecommended = () => (setReposFolder(recommended), settle("reposFolder", "allowed"));

  const setUp = async (step: PermissionStep) => {
    setBusy(step);
    try {
      if (step === "notifications" || step === "localNetwork") {
        if (outcomes[step] === "declined") await openPermissionSettings(step);
        settle(step, await askPermission(step));
      } else if (step === "reposFolder") {
        const [picked] = await pickFolders({ message: l10n.permissionsPickFolderMessage, prompt: l10n.pickFoldersPrompt, startIn: recommended || undefined });
        if (picked) (setReposFolder(picked), settle(step, "allowed"));
      }
    } finally {
      setBusy(null);
    }
  };
  const setUpAll = async () => {
    for (const step of shown) {
      if (outcomes[step]) continue;
      if (step === "reposFolder" && recommended) useRecommended();
      else await setUp(step);
    }
  };
  const done = shown.filter((step) => outcomes[step]).length;
  const finish = () => {
    const all = { ...outcomes };
    for (const step of props.steps) all[step] ??= "skipped";
    settlePermissions(all, reposFolder).catch((e: Error) => setRefused(e.message));
  };

  const foot = (
    <StageFoot note={l10n.permissionsDoneCount(done, shown.length)}>
      {done < shown.length && (
        <Button size="large" variant="subtle" disabled={busy !== null} onClick={() => void setUpAll()}>
          {l10n.permissionsSetUpAll}
        </Button>
      )}
      <Button size="large" variant="primary" data-action="continue" disabled={busy !== null} onClick={finish}>
        {l10n.permissionsContinue}
      </Button>
    </StageFoot>
  );

  return (
    <Stage eyebrow={l10n.permissionsEyebrow} title={l10n.permissionsTitle} subtitle={l10n.permissionsSubtitle} foot={foot} note={l10n.permissionsLaterNote}>
      <div className={styles.rows}>
        {shown.map((step) => (
          <PermissionRow
            key={step}
            step={step}
            outcome={outcomes[step]}
            repos={step === "reposFolder" ? { recommended, recommendedExists: record?.recommendedExists ?? false, chosen: reposFolder } : undefined}
            busy={busy !== null}
            onSetUp={() => void setUp(step)}
            onUseRecommended={useRecommended}
            onSkip={() => settle(step, "skipped")}
          />
        ))}
      </div>
      {refused && (
        <div className={styles.refused}>
          <Refusal>{refused}</Refusal>
        </div>
      )}
    </Stage>
  );
}
