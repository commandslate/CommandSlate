// A task's Overview (try1), the first tab of its thread: what the operator
// asked, then the attempts at it side by side, for the one decision it
// exists for, which to keep. Each column says the few things
// that decide it (where the attempt stands, how big its change is, its
// checks, what it cost, what its agent said) and marks only what sets it
// apart. Its files are listed with the ones no other attempt touched
// called out, so the columns show where the agents went different ways.
// Open goes to the attempt's thread (its chat, its diff, its review); Keep
// this one keeps it and sends the others to the Archive, branches kept.
import { ArrowUpRight, Check, CircleDot } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { InsightsThread } from "../../engine/wire.ts";
import { UserMessage } from "../chat/_components/UserMessage.tsx";
import { l10n } from "../l10n.ts";
import { useRead } from "../lib/useRead.ts";
import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { modelName, providerName } from "../providers/providers.ts";
import { readSummary, type FileChange } from "../source-control/diffSummary.ts";
import { ask, keepAttempt, providerById, selectThread, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { ChangeCount } from "../ui/ChangeCount.tsx";
import { Confirm } from "../ui/Confirm.tsx";
import { cx } from "../ui/cx.ts";
import { Refusal } from "../ui/Text.tsx";
import { attemptsOf, factsOf, fileReach, marksOf, type AttemptFacts } from "./_lib/attempts.ts";
import styles from "./CompareAttempts.module.scss";

const t = l10n.attempts;
/** The files a column lists before it says how many more. */
const FILES_SHOWN = 8;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** The most turns one read takes; a longer chat's first message is not in it, so none is shown. */
const BRIEF_TURNS = 200;

/** What the operator asked: the first message of [threadId]'s chat, which every attempt was given. Reread as a turn starts or ends ([working]), until then it may not be recorded. */
function useBrief(workspaceDir: string | null, threadId: string | undefined, working: boolean) {
  return useRead(
    `${workspaceDir} ${threadId} ${working}`,
    async () => {
      if (!workspaceDir || !threadId) return null;
      const chat = await ask({ type: "readThreadChat", workspaceDir, threadId, turns: BRIEF_TURNS }, "threadChat");
      return chat.more ? null : (chat.messages.find((m) => m.kind === "user") ?? null);
    },
    { keep: true },
  );
}

/**
 * Every file each attempt touched, committed or not, against the base its
 * worktree was cut from, by thread id. Read when the view opens and again
 * as an attempt's commits or uncommitted count move; absent until read.
 */
function useAttemptFiles(workspaceDir: string | null, ids: string[], moved: string): Record<string, FileChange[]> {
  const [files, setFiles] = useState<Record<string, FileChange[]>>({});
  const served = useStore((s) => s.status?.capabilities?.includes("wset1") ?? false);
  const key = ids.join(" ");
  useEffect(() => {
    if (!workspaceDir) return;
    let live = true;
    const local = served
      ? ask({ type: "workspaceSettings", workspaceDir }, "workspaceSettings").then((r) => r.values.diff_base === "local", () => false)
      : Promise.resolve(false);
    void local.then((local) =>
      Promise.all(
        ids.map(async (threadId) => {
          const read = await ask({ type: "threadGit", workspaceDir, threadId }, "threadGit").catch(() => null);
          const own = (read?.checkouts ?? []).filter((c) => c.worktree && !c.error);
          const each = await Promise.all(own.map((c) => readSummary(c.path, c.base ?? "HEAD", "all", local).then((s) => s.files, () => [])));
          // Several repos: each file under its repo's name, so the same path in two repos is two files.
          const named = own.length > 1 ? each.flatMap((files, i) => files.map((f) => ({ ...f, path: `${own[i]!.name ?? own[i]!.folder}/${f.path}` }))) : (each[0] ?? []);
          if (live) setFiles((was) => ({ ...was, [threadId]: named }));
        }),
      ),
    );
    return () => {
      live = false;
    };
  }, [workspaceDir, key, moved, served]);
  return files;
}

/** What each attempt cost, from Insights; read once as the view opens, since it reads transcripts. */
function useUsage(workspaceDir: string | null): Record<string, InsightsThread> {
  const [usage, setUsage] = useState<Record<string, InsightsThread>>({});
  useEffect(() => {
    if (!workspaceDir) return;
    let live = true;
    ask({ type: "insights", workspaceDir }, "insights").then(
      ({ threads }) => live && setUsage(Object.fromEntries(threads.map((u) => [u.id, u]))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [workspaceDir]);
  return usage;
}

export function CompareAttempts(props: { group: string }) {
  const workspaceDir = useStore((s) => s.workspaceDir);
  const threads = useStore((s) => s.threads);
  const rows = useStore((s) => s.threadRows);
  const providers = useStore((s) => s.providers);
  const attempts = useMemo(() => attemptsOf(threads, props.group), [threads, props.group]);
  const ids = attempts.map((a) => a.id);
  // A commit or an edit in any attempt rereads the files.
  const moved = ids.map((id) => `${rows[id]?.git?.ahead ?? 0}:${rows[id]?.git?.changed ?? 0}:${rows[id]?.working ?? false}`).join(" ");
  const files = useAttemptFiles(workspaceDir, ids, moved);
  const usage = useUsage(workspaceDir);
  const brief = useBrief(workspaceDir, ids[0], rows[ids[0] ?? ""]?.working ?? false);
  const facts = attempts.map((a) => factsOf(a, rows[a.id], usage[a.id], files[a.id]));
  const marks = marksOf(facts);
  const reach = fileReach(facts);
  const nameOf = (f: AttemptFacts) => modelName(providerById(providers, f.provider), f.model) || providerName(providers, f.provider);
  const [keeping, setKeeping] = useState<AttemptFacts | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const keep = async (f: AttemptFacts) => {
    setBusy(true);
    setRefused(null);
    try {
      await keepAttempt(f.thread.id, nameOf(f));
    } catch (e) {
      setRefused(`${t.keepFailed}: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  // Keeping one while another still works stops that work, so it is asked first; otherwise the button is the decision.
  const askToKeep = (f: AttemptFacts) => (facts.some((o) => o !== f && o.standing === "working") ? setKeeping(f) : void keep(f));
  const stillWorking = keeping ? facts.filter((o) => o !== keeping && o.standing === "working").map(nameOf) : [];

  return (
    <>
      <div className={styles.page} data-compare-task={props.group}>
        {brief && <UserMessage message={brief} />}
        <p className={styles.lead}>{t.lead(attempts.length)}</p>
        {refused && <Refusal>{refused}</Refusal>}
        <div className={styles.columns}>
          {facts.map((f) => (
            <Column
              key={f.thread.id}
              facts={f}
              name={nameOf(f)}
              marks={marks.get(f.thread.id) ?? []}
              reach={reach}
              others={facts.length - 1}
              busy={busy}
              onOpen={() => selectThread(f.thread.id)}
              onKeep={() => askToKeep(f)}
            />
          ))}
        </div>
      </div>
      {keeping && (
        <Confirm
          title={t.stillWorkingTitle}
          body={t.stillWorking(stillWorking)}
          action={t.keepAnyway}
          onConfirm={() => keepAttempt(keeping.thread.id, nameOf(keeping))}
          onClose={() => setKeeping(null)}
        />
      )}
    </>
  );
}

function Column(props: {
  facts: AttemptFacts;
  name: string;
  marks: string[];
  reach: Map<string, number>;
  others: number;
  busy: boolean;
  onOpen: () => void;
  onKeep: () => void;
}) {
  const { facts: f } = props;
  const changed = f.added + f.deleted > 0;
  const files = f.files ?? [];
  // The files only this attempt touched first, then the shared ones, each by size as they were read.
  const ordered = [...files].sort((a, b) => Number((props.reach.get(a.path) ?? 0) > 1) - Number((props.reach.get(b.path) ?? 0) > 1));
  const cost = f.costUsd !== undefined ? `$${f.costUsd.toFixed(2)}` : f.tokens ? t.tokens(compact.format(f.tokens)) : t.costUnknown;
  return (
    <section className={styles.column} data-attempt={f.thread.id} data-standing={f.standing}>
      <header className={styles.head}>
        <ProviderLogo id={f.provider} size={16} />
        <span className={styles.model}>{props.name}</span>
        <span className={styles.standing} data-standing={f.standing}>
          {f.standing === "working" ? <CircleDot size={11} /> : f.standing === "finished" ? <Check size={11} /> : null}
          {t.standing[f.standing]}
        </span>
      </header>
      <div className={styles.marks}>
        {props.marks.map((m) => (
          <span key={m} className={styles.mark} data-mark={m}>
            {t.marks[m as keyof typeof t.marks]}
          </span>
        ))}
      </div>
      <dl className={styles.figures}>
        <dt>{t.changes}</dt>
        <dd>
          {changed && <ChangeCount added={f.added} removed={f.deleted} />}
          {!changed && f.uncommitted === 0 && <span className={styles.quiet}>{t.noFiles}</span>}
          {(f.ahead > 0 || f.uncommitted > 0) && (
            <span className={styles.quiet}>{[f.ahead > 0 && t.commits(f.ahead), f.uncommitted > 0 && t.uncommitted(f.uncommitted)].filter(Boolean).join(" · ")}</span>
          )}
        </dd>
        <dt>{t.checks}</dt>
        <dd data-ci={f.ci ?? "none"}>{f.ci ? t.ciState[f.ci] : <span className={styles.quiet}>{t.noChecks}</span>}</dd>
        <dt>{t.cost}</dt>
        <dd className={cx(f.costUsd === undefined && styles.quiet)}>{cost}</dd>
      </dl>
      {f.note && (
        <blockquote className={styles.note} title={f.note}>
          <span className={styles.noteBy}>{t.note}</span>
          {f.note}
        </blockquote>
      )}
      <ul className={styles.files} aria-label={f.files ? t.files(files.length) : t.filesReading}>
        {f.files === undefined && <li className={styles.quiet}>{t.filesReading}</li>}
        {f.files !== undefined && files.length > 0 && <li className={styles.filesHead}>{t.files(files.length)}</li>}
        {ordered.slice(0, FILES_SHOWN).map((file) => {
          const only = props.others > 0 && (props.reach.get(file.path) ?? 0) === 1;
          const slash = file.path.lastIndexOf("/");
          return (
            <li key={file.path} className={cx(styles.file, only && styles.only)} title={only ? `${file.path}\n${t.onlyThisOne}` : file.path} data-only={only || undefined}>
              <span className={styles.dot} aria-label={only ? t.onlyThisOne : undefined} />
              <span className={styles.path}>
                {slash >= 0 && <span className={styles.dir}>{file.path.slice(0, slash + 1)}</span>}
                {file.path.slice(slash + 1)}
              </span>
              <ChangeCount added={file.added} removed={file.removed} />
            </li>
          );
        })}
        {ordered.length > FILES_SHOWN && <li className={styles.quiet}>{t.filesMore(ordered.length - FILES_SHOWN)}</li>}
      </ul>
      <footer className={styles.foot}>
        <Button variant="quiet" title={t.openTitle} data-action="open-attempt" onClick={props.onOpen}>
          {t.open}
          <ArrowUpRight size={13} />
        </Button>
        <Button variant="primary" disabled={props.busy} data-action="keep-attempt" onClick={props.onKeep}>
          {t.keep}
        </Button>
      </footer>
    </section>
  );
}
