import type { CiCheck, CiState } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { checkDuration, opensInBrowser, openPage, sortChecks, stateLabel } from "./ci.ts";
import { CiDot } from "./CiDot.tsx";
import { CiGlyph } from "./CiGlyph.tsx";
import { stageOf } from "./CheckRow.tsx";
import styles from "./CheckList.module.scss";

/** How many checks a repo shows, so a PR with many cannot run off the card. */
const SHOWN = 10;

/**
 * One repo's checks, the failing first, each a tight line with its mark,
 * stage and name, and how long it took, opening its page on the host; ten
 * shown, then how many more.
 */
export function CheckList(props: { repo: string; branch: string; state?: CiState; checks: CiCheck[]; now: number }) {
  const checks = sortChecks(props.checks);
  const hidden = checks.length - SHOWN;
  return (
    <div className={styles.repo} data-ci-repo={props.repo}>
      <div className={styles.head}>
        {props.state && <CiDot state={props.state} small />}
        <span className={styles.name}>{props.repo}</span>
        <span className={styles.branch}>{props.branch}</span>
      </div>
      <div className={styles.checks}>
        {checks.slice(0, SHOWN).map((check, i) => {
          const opens = opensInBrowser(check.url);
          const { stage, job } = stageOf(check.name);
          const took = check.state === "skipped" || check.state === "pending" ? undefined : checkDuration(check, props.now);
          const allowed = check.state === "failed" && check.allowedToFail;
          return (
            <button
              type="button"
              key={`${check.name}-${i}`}
              className={styles.check}
              disabled={!opens}
              title={opens ? l10n.ciOpenJobHint(check.url!) : undefined}
              data-ci-check={check.name}
              data-ci-state={check.state}
              data-allowed={allowed || undefined}
              onClick={() => openPage(check.url)}
            >
              <CiGlyph state={check.state} size={12} />
              <span className={styles.checkName}>
                {stage && <span className={styles.stage}>{stage} / </span>}
                {job}
              </span>
              {allowed && <span className={styles.allowed}>{l10n.ciAllowedToFail}</span>}
              <span className={styles.detail}>{took ?? stateLabel(check)}</span>
            </button>
          );
        })}
      </div>
      {hidden > 0 && <div className={styles.more}>{l10n.ciChecksMore(hidden)}</div>}
    </div>
  );
}
