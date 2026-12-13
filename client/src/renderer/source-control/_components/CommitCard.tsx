// The card a graph row opens on hover: what the row has no room for. The
// whole subject and body, the full hash (merge or root), the author, the
// date and how long ago, and every branch and tag on the commit.
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { commitDate, type GraphCommit } from "../gitGraph.ts";
import styles from "./CommitCard.module.scss";

/** Bodies longer than this are cut, with an ellipsis line. */
const BODY_LINES = 8;

function Fact(props: { name: string; children: ReactNode }) {
  return (
    <div className={styles.fact}>
      <div className={styles.label}>{props.name}</div>
      <div className={styles.value}>{props.children}</div>
    </div>
  );
}

export function CommitCard(props: { commit: GraphCommit; color: number; opens: boolean }) {
  const { commit } = props;
  const lines = commit.body ? commit.body.split("\n") : [];
  const body = lines.length > BODY_LINES ? [...lines.slice(0, BODY_LINES), "…"].join("\n") : commit.body;
  const when = [commitDate(commit.date), commit.when].filter(Boolean).join("  ·  ");
  const shape = commit.parents.length > 1 ? l10n.scCardMergeOf(commit.parents.length) : commit.parents.length === 0 ? l10n.scCardRoot : null;
  return (
    <div data-commit-card={commit.short}>
      <div className={styles.head}>
        <span className={styles.dot} data-color={props.color} />
        <div className={styles.subject}>{commit.subject}</div>
      </div>
      {body && <div className={styles.body}>{body}</div>}
      <div className={styles.facts}>
        <Fact name={l10n.scCardCommit}>
          <span className={styles.hash}>{commit.hash}</span>
          {shape && <span className={styles.shape}>{shape}</span>}
        </Fact>
        {commit.author && <Fact name={l10n.scCardAuthor}>{commit.author}</Fact>}
        {when && <Fact name={l10n.scCardWhen}>{when}</Fact>}
        {commit.refs.length > 0 && (
          <Fact name={l10n.scCardRefs(commit.refs.length)}>
            <div className={styles.refs}>
              {commit.refs.map((ref) => (
                <span key={ref.kind + ref.name} className={styles.ref} data-kind={ref.kind}>
                  {ref.name}
                </span>
              ))}
            </div>
          </Fact>
        )}
      </div>
      {props.opens && <div className={styles.hint}>{l10n.scCardOpenHint}</div>}
    </div>
  );
}
