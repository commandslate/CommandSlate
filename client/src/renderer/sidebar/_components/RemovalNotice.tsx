// What closing takes with it beyond the thread itself: its sub-threads, and
// which threads hold work not merged yet. Asks the engine when the dialog
// opens; the dialog's confirm never waits on it.
import { useEffect, useMemo, useState } from "react";

import type { ThreadRecord, UnmergedWork } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { previewThreadRemoval, useStore } from "../../store.ts";
import styles from "./CloseThreadDialog.module.scss";
import { mergeRemovals, NO_REMOVAL, previewFromRecords, type Preview, type Removal } from "./removalPreview.ts";

/**
 * The removal for [selected]: counted from the thread records at once, then
 * replaced by the engine's answer. A thread the engine refuses (or does not
 * know the request for) keeps the records' count. `loading` holds until every
 * answer or refusal is in.
 */
export function useRemoval(selected: ThreadRecord[], workspaceDir?: string): { removal: Removal; loading: boolean } {
  const records = useStore((s) => s.threads);
  const key = selected.map((t) => t.id).join("\n");
  const [answers, setAnswers] = useState<{ key: string; previews: Preview[] } | null>(null);
  useEffect(() => {
    let current = true;
    const ids = key.split("\n");
    void Promise.all(
      ids.map((id) =>
        previewThreadRemoval(id, workspaceDir).then(
          (r): Preview => r,
          (): Preview => previewFromRecords(records, id),
        ),
      ),
    ).then((previews) => current && setAnswers({ key, previews }));
    return () => {
      current = false;
    };
    // The records only back a refusal; a list that changes meanwhile does not ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, workspaceDir]);
  const asked = answers?.key === key ? answers.previews : null;
  const removal = useMemo(
    () => (selected.length === 0 ? NO_REMOVAL : mergeRemovals(selected, asked ?? selected.map((t) => previewFromRecords(records, t.id)).map((p) => ({ ...p, counted: false })))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, asked, records],
  );
  return { removal, loading: asked === null };
}

const work = (w: UnmergedWork) => `${w.repo} · ${w.branch}: ${[w.ahead > 0 ? l10n.closeUnmergedAhead(w.ahead) : "", w.dirty ? l10n.closeUnmergedDirty : ""].filter(Boolean).join(", ")}`;

/** The sub-threads that close too, and the threads holding unmerged work. */
export function RemovalNotice(props: { removal: Removal; loading: boolean; many?: boolean }) {
  const { removal, loading } = props;
  const subs = removal.subThreads.length;
  return (
    <div className={styles.removal} data-removal={loading ? "loading" : removal.counted ? "counted" : "ready"}>
      {subs > 0 && (
        <p data-risk="sub-threads">{props.many ? l10n.closeThreadsSubThreads(subs) : l10n.closeThreadSubThreads(subs)}</p>
      )}
      {loading && <p className={styles.quiet}>{l10n.closeThreadChecking}</p>}
      {!loading && removal.counted && <p className={styles.quiet}>{l10n.closeThreadUnmergedUnknown}</p>}
      {removal.holders.length > 0 && (
        <>
          <p data-risk="unmerged">{l10n.closeThreadUnmergedLead(removal.holders.length)}</p>
          <ul className={styles.unmerged}>
            {removal.holders.map((h) => (
              <li key={h.id}>
                <strong>{h.title || l10n.untitled}</strong>
                {h.unmerged.map((w) => (
                  <span key={`${w.repo}:${w.branch}`}>{work(w)}</span>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
