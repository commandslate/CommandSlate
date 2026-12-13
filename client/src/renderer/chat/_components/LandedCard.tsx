// A thread's landing, in its chat where the work landed: each repo's merge
// commit with the tags holding it nested under it, and a tag's pipeline while
// it runs (a release going out). Open in Source Control opens the merge
// commit there; View pipeline opens the deck's Pipelines tab.
import { Archive, Check, GitMerge, Tag } from "lucide-react";

import type { TagPipeline, ThreadLanding } from "../../../engine/wire.ts";
import { CiDot } from "../../ci/CiDot.tsx";
import { l10n } from "../../l10n.ts";
import { since } from "../../lib/time.ts";
import { Button } from "../../ui/Button.tsx";
import styles from "./LandedCard.module.scss";

/** A pipeline still at work: the only ones the card shows. */
const running = (p: TagPipeline) => p.state === "running" || p.state === "pending";

export function LandedCard(props: {
  landings: ThreadLanding[];
  now: number;
  onOpenCommit?: (sha: string) => void;
  onOpenPipelines?: () => void;
  /** Archive the thread, its work done. */
  onArchive?: () => void;
}) {
  const m = l10n.landed;
  const { landings, now } = props;
  const into = landings.map((l) => l.in.replace(/^origin\//, ""));
  const place = into.every((p) => p === into[0]) ? into[0] : m.severalPlaces;
  const at = Math.max(0, ...landings.map((l) => l.at ?? 0));
  const first = landings.find((l) => l.sha);
  const ago = at ? (() => { const s = since(at, now); return l10n.ago(s.unit, s.count); })() : "";
  return (
    <div className={styles.settled} data-landed>
      <div className={styles.column}>
        <div className={styles.card}>
          <div className={styles.head}>
            <Check size={14} className={styles.tick} aria-hidden />
            <span className={styles.heading}>{m.heading(place)}</span>
            <span className={styles.meta}>
              {[landings.length > 1 ? m.repos(landings.length) : null, ago].filter(Boolean).join(" · ")}
            </span>
            {first?.sha && props.onOpenCommit && (
              <button type="button" className={styles.link} data-action="open-landing-commit" onClick={() => props.onOpenCommit!(first.sha!)}>
                {m.openInSourceControl}
              </button>
            )}
          </div>
          {landings.map((landing) => (
            <div key={`${landing.repo}:${landing.in}`} className={styles.repo} data-landing-repo={landing.repo}>
              <div className={styles.commit}>
                <GitMerge size={13} className={styles.quiet} aria-hidden />
                {landings.length > 1 && <span className={styles.repoName}>{landing.repo}</span>}
                {landing.commit ? (
                  <button
                    type="button"
                    className={styles.sha}
                    disabled={!props.onOpenCommit || !landing.sha}
                    title={landing.sha}
                    onClick={() => landing.sha && props.onOpenCommit?.(landing.sha)}
                  >
                    {landing.commit}
                  </button>
                ) : null}
                <span className={styles.subject}>{landing.subject ?? m.squashed(landing.in)}</span>
                <span className={styles.ref}>{landing.in}</span>
              </div>
              {(landing.tags ?? []).map((tag) => {
                const pipeline = landing.pipelines?.find((p) => p.tag === tag && running(p));
                return (
                  <div key={tag} className={styles.tag} data-landing-tag={tag}>
                    <span className={styles.elbow} aria-hidden>└</span>
                    <Tag size={12} className={styles.quiet} aria-hidden />
                    <span className={styles.tagName}>{tag}</span>
                    {pipeline && (
                      <>
                        <CiDot state={pipeline.state} small />
                        <span className={styles.pipeline}>{m.pipelineRunning(pipeline.done, pipeline.jobs)}</span>
                        {props.onOpenPipelines && (
                          <button type="button" className={styles.link} data-action="view-tag-pipeline" onClick={props.onOpenPipelines}>
                            {l10n.chatViewChecks}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          {props.onArchive && (
            <div className={styles.actions}>
              <Button data-action="archive-landed-thread" onClick={props.onArchive}>
                <Archive size={13} aria-hidden />
                {m.archive}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
