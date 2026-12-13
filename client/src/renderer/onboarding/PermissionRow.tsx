import { Bell, CircleCheck, CircleMinus, FolderOpen, KeyRound, Wifi } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../l10n.ts";
import { tildePath, type PermissionOutcome, type PermissionStep } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { cx } from "../ui/cx.ts";
import styles from "./PermissionRow.module.scss";

const ROWS: Record<PermissionStep, { icon: ReactNode; name: string; why: string }> = {
  notifications: { icon: <Bell size={20} />, name: l10n.permissionsNotificationsName, why: l10n.permissionsNotificationsWhy },
  localNetwork: { icon: <Wifi size={20} />, name: l10n.permissionsLocalNetworkName, why: l10n.permissionsLocalNetworkWhy },
  reposFolder: { icon: <FolderOpen size={20} />, name: l10n.permissionsReposName, why: l10n.permissionsReposWhy },
  keychain: { icon: <KeyRound size={20} />, name: l10n.permissionsKeychainName, why: l10n.permissionsKeychainWhy },
};

/** Where the repos folder step stands: the folder the engine suggests, and the one chosen. */
type ReposFolder = { recommended: string; recommendedExists: boolean; chosen?: string };

/**
 * One thing the first run asks about. The buttons, or how it was settled,
 * sit on the name's line, so every row's text wraps at the same width
 * however many buttons it carries. A declined one offers Try again, since
 * System Settings can still turn it on.
 */
export function PermissionRow(props: {
  step: PermissionStep;
  outcome?: PermissionOutcome;
  /** Set on the repos folder step only. */
  repos?: ReposFolder;
  busy: boolean;
  onSetUp: () => void;
  onUseRecommended: () => void;
  onSkip: () => void;
}) {
  const { step, outcome, repos } = props;
  const row = ROWS[step];
  const recommend = repos && repos.recommended && !repos.chosen && outcome !== "allowed" ? repos.recommended : "";
  return (
    <div className={styles.row} data-step={step}>
      <div className={styles.head}>
        <span className={styles.glyph}>{row.icon}</span>
        <span className={styles.name}>{row.name}</span>
        <div className={styles.answer}>{answer(props, Boolean(recommend))}</div>
      </div>
      <div className={styles.words}>
        <div>{row.why}</div>
        {recommend && (
          <div className={styles.recommended}>
            {repos?.recommendedExists ? l10n.permissionsReposRecommended(tildePath(recommend)) : l10n.permissionsReposRecommendedNew(tildePath(recommend))}
          </div>
        )}
        {repos?.chosen && <div className={styles.chosen}>{tildePath(repos.chosen)}</div>}
        {outcome === "declined" && <div className={styles.chosen}>{l10n.permissionsDeclinedHint}</div>}
      </div>
    </div>
  );
}

function answer(props: Parameters<typeof PermissionRow>[0], recommend: boolean): ReactNode {
  const { outcome, busy } = props;
  if (outcome === "allowed" || outcome === "notNeeded") {
    return <Status className={styles.allowed} icon={<CircleCheck size={14} />} label={l10n.permissionsAllowed} />;
  }
  if (outcome === "declined") {
    return (
      <Button variant="primary" data-action="set-up" disabled={busy} onClick={props.onSetUp}>
        {l10n.permissionsTryAgain}
      </Button>
    );
  }
  if (outcome === "skipped") {
    return (
      <>
        <Status icon={<CircleMinus size={14} />} label={l10n.permissionsSkipped} />
        <Button variant="quiet" data-action="set-up" disabled={busy} onClick={props.onSetUp}>
          {l10n.permissionsSetUp}
        </Button>
      </>
    );
  }
  const notNow = (
    <Button variant="quiet" data-action="not-now" disabled={busy} onClick={props.onSkip}>
      {l10n.permissionsNotNow}
    </Button>
  );
  if (props.repos) {
    return (
      <>
        {notNow}
        <Button variant="subtle" data-action="set-up" disabled={busy} onClick={props.onSetUp}>
          {l10n.permissionsChooseFolder}
        </Button>
        {recommend && (
          <Button variant="primary" data-action="use-recommended" disabled={busy} onClick={props.onUseRecommended}>
            {l10n.permissionsUseRecommended}
          </Button>
        )}
      </>
    );
  }
  return (
    <>
      {notNow}
      <Button variant="primary" data-action="set-up" disabled={busy} onClick={props.onSetUp}>
        {l10n.permissionsSetUp}
      </Button>
    </>
  );
}

function Status(props: { icon: ReactNode; label: string; className?: string }) {
  return (
    <span className={cx(styles.status, props.className)}>
      {props.icon}
      {props.label}
    </span>
  );
}
