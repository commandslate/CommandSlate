// A task's attempts (try1) over the chat of the one on screen: a tab per
// model with where it stands and its change, so the task is read as one
// thread, and Compare at the end. A tab's right click is its thread's menu.
import { Check, CircleAlert, Columns3, Loader2 } from "lucide-react";
import { useMemo, useState } from "react";

import type { ThreadRecord } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { modelName, providerName } from "../providers/providers.ts";
import { CloseThreadDialog } from "../sidebar/_components/CloseThreadDialog.tsx";
import { MergeBranchDialog } from "../sidebar/_components/MergeBranchDialog.tsx";
import { ThreadMenu } from "../sidebar/_components/ThreadMenu.tsx";
import { openCompare, POPPED_THREAD, providerById, selectThread, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { ChangeCount } from "../ui/ChangeCount.tsx";
import { attemptsOf, standingOf, type AttemptStanding } from "./_lib/attempts.ts";
import styles from "./AttemptStrip.module.scss";

const t = l10n.attempts;

/** The strip for [thread]'s task, or nothing when it is no task's or the only attempt left. A popped window holds one thread, so it has none. */
export function AttemptStrip(props: { thread: ThreadRecord }) {
  const { thread } = props;
  const group = thread.attemptGroup;
  const threads = useStore((s) => s.threads);
  const attempts = useMemo(() => (group ? attemptsOf(threads, group) : []), [threads, group]);
  if (!group || POPPED_THREAD || attempts.length < 2) return null;
  return (
    <nav className={styles.strip} aria-label={t.stripLabel} data-attempt-strip={group}>
      <div className={styles.tabs}>
        {attempts.map((a) => (
          <Tab key={a.id} thread={a} current={a.id === thread.id} />
        ))}
      </div>
      <Button variant="subtle" title={t.dialogTitle} data-action="compare-attempts" onClick={() => openCompare(group)}>
        <Columns3 size={13} />
        {t.compare}
      </Button>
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
