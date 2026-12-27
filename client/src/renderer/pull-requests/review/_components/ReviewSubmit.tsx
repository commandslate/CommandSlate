import { LoaderCircle } from "lucide-react";
import { useState } from "react";

import type { PullRequestVerdict } from "../../../../engine/wire.ts";
import { l10n } from "../../../l10n.ts";
import { Button } from "../../../ui/Button.tsx";
import { Eyebrow } from "../../../ui/Eyebrow.tsx";
import { TextArea } from "../../../ui/TextArea.tsx";
import styles from "./ReviewSubmit.module.scss";

type Verdict = PullRequestVerdict["verdict"];

/** The end of a review: its summary, its verdict, and the one button that posts it. */
export function ReviewSubmit(props: {
  host: "github" | "gitlab";
  viewer: string;
  verdicts: PullRequestVerdict[];
  summary: string;
  /** Line comments that fit the changes, and so go with it. */
  comments: number;
  onSummary: (text: string) => void;
  onSubmit: (verdict: Verdict) => void;
  submitting: boolean;
  /** Why nothing can be submitted right now, in words; null when it can. */
  held: string | null;
}) {
  const t = l10n.pullRequests.reviewing;
  const [wanted, setPicked] = useState<Verdict>("comment");
  const blockedOf = (verdict: Verdict) => props.verdicts.find((v) => v.verdict === verdict)?.blocked;
  // A verdict the host stopped taking falls back to a comment, never to another verdict.
  const picked = blockedOf(wanted) ? "comment" : wanted;
  const blocked = blockedOf(picked);
  // An approval may say nothing; asking for changes needs words of its own.
  const wordless = !props.summary.trim() && picked !== "approve" && (picked === "requestChanges" || props.comments === 0);
  const why = props.held ?? (blocked ? t.blocked[blocked] : wordless ? t.writeFirst[picked] : null);
  return (
    <div className={styles.submit} data-review-submit>
      <Eyebrow>{t.submitHead}</Eyebrow>
      <TextArea
        className={styles.summary}
        value={props.summary}
        disabled={props.submitting}
        placeholder={t.summaryPlaceholder}
        aria-label={t.summaryPlaceholder}
        data-field="review-summary"
        onChange={(e) => props.onSummary(e.target.value)}
      />
      <div className={styles.verdicts} role="radiogroup" aria-label={t.submitHead}>
        {props.verdicts.map((v) => (
          <button
            key={v.verdict}
            className={styles.verdict}
            role="radio"
            aria-checked={picked === v.verdict}
            disabled={v.blocked !== undefined || props.submitting}
            data-verdict={v.verdict}
            onClick={() => setPicked(v.verdict)}
          >
            <span className={styles.dot} />
            <span className={styles.words}>
              <span>{t.verdict[v.verdict]}</span>
              <span className={styles.hint}>{v.blocked ? t.blocked[v.blocked] : t.verdictHint[v.verdict]}</span>
            </span>
          </button>
        ))}
      </div>
      <div className={styles.foot} data-held={why !== null || undefined}>
        {why ?? `${t.willSend(props.comments)} ${t.submitAs(props.viewer, t.host[props.host])}`}
      </div>
      <Button variant="primary" className={styles.go} disabled={why !== null || props.submitting} data-action="submit-review" onClick={() => props.onSubmit(picked)}>
        {props.submitting && <LoaderCircle size={14} className={styles.spin} />}
        {props.submitting ? t.submitting : t.submit}
      </Button>
    </div>
  );
}
