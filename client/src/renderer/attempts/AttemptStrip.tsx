// A task's tabs (try1) over its thread: the thread it was asked for in, when
// a chat asked, then Overview, which is the task itself, then one per model
// with where it stands and its change. A model's right click is its thread's
// menu. Several tasks asked for in one thread each have their Overview; only
// the one on screen lists its models.
import { Check, CircleAlert, Columns3, Loader2, MessageSquare } from "lucide-react";
import { Fragment, useMemo, useState } from "react";

import type { ThreadRecord } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { modelName, providerName } from "../providers/providers.ts";
import { CloseThreadDialog } from "../sidebar/_components/CloseThreadDialog.tsx";
import { MergeBranchDialog } from "../sidebar/_components/MergeBranchDialog.tsx";
import { ThreadMenu } from "../sidebar/_components/ThreadMenu.tsx";
import { openCompare, POPPED_THREAD, providerById, selectThread, useStore } from "../store.ts";
import { ChangeCount } from "../ui/ChangeCount.tsx";
import { standingOf, tasksOf, type AttemptStanding } from "./_lib/attempts.ts";
import styles from "./AttemptStrip.module.scss";

const t = l10n.attempts;

/** The strip for [thread]'s task, or nothing when it is no task's or the only attempt left. A popped window holds one thread, so it has none. */
export function AttemptStrip(props: { thread: ThreadRecord }) {
  const { thread } = props;
  const threads = useStore((s) => s.threads);
  const { root, tasks } = useMemo(() => tasksOf(threads, thread), [threads, thread]);
  const comparing = useStore((s) => s.comparing);
  if (POPPED_THREAD || tasks.length === 0) return null;
  return (
    <nav className={styles.strip} aria-label={t.stripLabel} data-attempt-strip>
      {root && (
        <button className={styles.tab} aria-current={root.id === thread.id} title={t.askedHere} data-action="attempts-root" onClick={() => selectThread(root.id)}>
          <MessageSquare size={13} />
          <span className={styles.name}>{root.title || l10n.untitled}</span>
        </button>
      )}
      {tasks.map((attempts) => {
        const group = attempts[0]!.attemptGroup!;
        const title = attempts[0]!.title || l10n.untitled;
        const overview = comparing === group;
        return (
          <Fragment key={group}>
            <button className={styles.tab} aria-current={overview} title={title} data-action="attempts-overview" onClick={() => openCompare(group)}>
              <Columns3 size={13} />
              <span className={styles.name}>{tasks.length > 1 ? title : t.overview}</span>
            </button>
            {(tasks.length === 1 || group === thread.attemptGroup) && attempts.map((a) => <Tab key={a.id} thread={a} current={!overview && a.id === thread.id} />)}
          </Fragment>
        );
      })}
    </nav>
  );
}

function Tab(props: { thread: ThreadRecord; current: boolean }) {
  const { thread } = props;
  const row = useStore((s) => s.threadRows[thread.id]);
  const providers = useStore((s) => s.providers);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [closing, setClosing] = useState(false);
  const [merging, setMerging] = useState(false);
  const provider = row?.model?.provider ?? thread.provider ?? "";
  const name = modelName(providerById(providers, provider), row?.model?.model) || providerName(providers, provider);
  return (
    <>
      <button
        className={styles.tab}
        aria-current={props.current}
        data-attempt-tab={thread.id}
        onClick={() => selectThread(thread.id)}
        onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
      >
        <ProviderLogo id={provider} size={13} />
        <span className={styles.name}>{name}</span>
        <Standing standing={standingOf(thread, row)} />
        <span className={styles.change}>
          <ChangeCount added={row?.git?.added ?? 0} removed={row?.git?.deleted ?? 0} />
        </span>
      </button>
      {menuAt && (
        <ThreadMenu
          thread={thread}
          live={row?.working ?? false}
          at={menuAt}
          onDelete={() => setClosing(true)}
          onMergeBranch={() => setMerging(true)}
          onClose={() => setMenuAt(null)}
        />
      )}
      {closing && <CloseThreadDialog thread={thread} onClose={() => setClosing(false)} />}
      {merging && <MergeBranchDialog thread={thread} onClose={() => setMerging(false)} />}
    </>
  );
}

const ICON = { working: Loader2, needsYou: CircleAlert, finished: Check, stopped: null };

/** Where an attempt stands, as an icon named in words; a stopped one has none. */
function Standing(props: { standing: AttemptStanding }) {
  const Icon = ICON[props.standing];
  if (!Icon) return null;
  const says = t.standing[props.standing];
  return (
    <span className={styles.standing} role="img" aria-label={says} title={says} data-standing={props.standing}>
      <Icon size={12} />
    </span>
  );
}
