// Insights, a dialog over the window: what the workspace's agents used, a
// thread to a task. Opening a task from it closes it.
// Numbers first: a grid of the range's figures, spend or tokens per day, the
// tokens each provider's turns used by kind, the models, what a turn costs
// by how deep in its thread it came, then every task, sortable. Read by the engine off this machine's transcripts
// into the workspace's own store (ins1); nothing is sent anywhere.
import { ArrowDown, ArrowUp, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { l10n } from "../l10n.ts";
import { since } from "../lib/time.ts";
import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { accountNames } from "../accounts/accounts.ts";
import { selectThread, useStore } from "../store.ts";
import { cx } from "../ui/cx.ts";
import { Dialog } from "../ui/Dialog.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Eyebrow } from "../ui/Eyebrow.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Select } from "../ui/Select.tsx";
import { DailyChart } from "./_components/DailyChart.tsx";
import { DepthBars } from "./_components/DepthBars.tsx";
import { ProviderTokens } from "./_components/ProviderTokens.tsx";
import { money, share, tokens, whole } from "./_lib/format.ts";
import { accountOf, ALL_SPACES, cacheShare, grouped, monthPace, onAccount, RANGES, summarise, useInsights, type GroupShare, type Range, type Summary, type Task } from "./_lib/insights.ts";
import styles from "./Insights.module.scss";

const t = l10n.insights;
const RANGE_LABEL: Record<Range, string> = { "7": t.range7, "30": t.range30, "90": t.range90, all: t.rangeAll };
const RANGE_KEY = "cs.insightsRange";
const SPACE_KEY = "cs.insightsSpace";
/** Every account at once, where a slot's id would stand. */
const ALL_ACCOUNTS = "*";

export function Insights(props: { onClose: () => void }) {
  const [range, setRange] = useState<Range>(() => (RANGES.find((r) => r === localStorage.getItem(RANGE_KEY)) ?? "30") as Range);
  const workspaces = useStore((s) => s.workspaces);
  const [picked, setPicked] = useState(() => localStorage.getItem(SPACE_KEY) ?? ALL_SPACES);
  // A project that has gone since it was picked reads as all of them.
  const scope = picked === ALL_SPACES || workspaces.some((w) => w.workspaceDir === picked) ? picked : ALL_SPACES;
  const { threads: read, error, supported, loading, refresh } = useInsights(scope);
  // Every account, or one slot's turns alone; "" is the turns no account was noted for.
  const [account, setAccount] = useState(ALL_ACCOUNTS);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let live = true;
    void accountNames().then((found) => live && setNames(found));
    return () => {
      live = false;
    };
  }, []);
  const nameOf = (slot: string) => (slot === "" ? t.accountUnknown : (names.get(slot) ?? t.accountGone));
  const slots = useMemo(() => [...new Set((read ?? []).flatMap((x) => x.days.map(accountOf)))].sort(), [read]);
  const onOne = account !== ALL_ACCOUNTS && slots.includes(account) ? account : ALL_ACCOUNTS;
  const threads = useMemo(() => (read && onOne !== ALL_ACCOUNTS ? onAccount(read, onOne) : read), [read, onOne]);
  const byAccount = useMemo(() => (read && slots.some((s) => s !== "") ? grouped(read, range, (_, row) => accountOf(row)) : null), [read, range, slots]);
  const bySpace = useMemo(() => (threads && scope === ALL_SPACES && workspaces.length > 1 ? grouped(threads, range, (thread) => thread.space ?? "") : null), [threads, range, scope, workspaces.length]);
  const pickSpace = (dir: string) => {
    localStorage.setItem(SPACE_KEY, dir);
    setPicked(dir);
  };
  const summary = useMemo(() => (threads ? summarise(threads, range) : null), [threads, range]);
  const pace = useMemo(() => (threads ? monthPace(threads) : null), [threads]);
  const pick = (r: Range) => {
    localStorage.setItem(RANGE_KEY, r);
    setRange(r);
  };
  const actions = supported && (
    <div className={styles.actions}>
      {workspaces.length > 1 && <Select label={t.spaceLabel} value={scope} options={[{ value: ALL_SPACES, label: t.allSpaces }, ...workspaces.map((w) => ({ value: w.workspaceDir, label: w.label }))]} onChange={pickSpace} />}
      {slots.some((s) => s !== "") && <Select label={t.accountLabel} value={onOne} options={[{ value: ALL_ACCOUNTS, label: t.allAccounts }, ...slots.map((s) => ({ value: s, label: nameOf(s) }))]} onChange={setAccount} />}
      <Segmented label={t.rangeLabel} value={range} options={RANGES.map((r) => ({ value: r, label: RANGE_LABEL[r] }))} onChange={pick} />
      <IconButton title={t.refresh} data-action="insights-refresh" onClick={refresh}>
        <RefreshCw size={15} className={cx(loading && styles.spinning)} />
      </IconButton>
      <IconButton title={l10n.close} data-action="insights-close" onClick={props.onClose}>
        <X size={15} />
      </IconButton>
    </div>
  );
  const open = (threadId: string) => (selectThread(threadId), props.onClose());
  return (
    <Dialog wide title={t.title} onClose={props.onClose} actions={actions}>
      <div className={styles.scroll} data-panel="insights">
        <div className={styles.page}>
          {!supported ? (
            <EmptyState headline={t.title}>{t.unsupported}</EmptyState>
          ) : error && !threads ? (
            <EmptyState headline={t.title}>{t.failed(error)}</EmptyState>
          ) : !summary ? (
            <Skeleton />
          ) : threads!.length === 0 ? (
            <EmptyState headline={t.emptyTitle}>{t.emptyBody}</EmptyState>
          ) : (
            <Body summary={summary} range={range} pace={pace} onOpen={open} groups={[...(bySpace ? [{ title: t.bySpace, head: t.spaceLabel, rows: bySpace, name: (key: string) => key || t.untitled }] : []), ...(byAccount && onOne === ALL_ACCOUNTS ? [{ title: t.byAccount, head: t.accountLabel, rows: byAccount, name: nameOf }] : [])]} />
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** A split of the range's use: by project, or by account. */
type Group = { title: string; head: string; rows: GroupShare[]; name: (key: string) => string };

function Body({ summary, range, pace, onOpen, groups }: { summary: Summary; range: Range; pace: ReturnType<typeof monthPace> | null; onOpen: (threadId: string) => void; groups: Group[] }) {
  const n = summary.tasks.length;
  const hasCost = summary.costedTasks > 0;
  const [measure, setMeasure] = useState<"cost" | "tokens">(hasCost ? "cost" : "tokens");
  const shown = hasCost ? measure : "tokens";
  if (n === 0) return <EmptyState>{t.emptyRange}</EmptyState>;
  const amount = hasCost ? money : tokens;
  const total = hasCost ? summary.cost : summary.tokens;
  // Against the days before, once those days used something to stand against.
  const before = summary.previous && (hasCost ? summary.previous.cost : summary.previous.tokens);
  const change = before ? (total - before) / before : null;
  const moved = change !== null && Math.abs(change) >= 0.01 ? share(Math.abs(change), 1) : null;
  const { merged, dropped } = summary.outcomes;
  const cached = cacheShare(summary);
  const costedTurns = summary.models.reduce((a, m) => a + m.costedTurns, 0);
  const perTurn = hasCost ? (costedTurns > 0 ? summary.cost / costedTurns : null) : summary.tokens / summary.turns;
  const month = pace && (hasCost ? pace.cost : pace.tokens);
  return (
    <>
      <section className={styles.stats} data-panel="insights-stats">
        <Stat
          label={hasCost ? t.spend : t.statTokens}
          value={amount(total)}
          foot={moved === null ? undefined : (change! > 0 ? t.up : t.down)(moved)}
          title={moved === null ? undefined : (change! > 0 ? t.upOn : t.downOn)(moved, Number(range))}
        />
        {hasCost ? <Stat label={t.statTokens} value={tokens(summary.tokens)} foot={t.outputShort(tokens(summary.output))} /> : <Stat label={t.colOutput} value={tokens(summary.output)} foot={share(summary.output, summary.tokens)} />}
        <Stat label={t.statTasks} value={whole(n)} foot={t.endedShort(merged.tasks, dropped.tasks)} />
        <Stat label={t.statTurns} value={whole(summary.turns)} foot={t.perTaskShort((summary.turns / n).toFixed(1))} />
        <Stat label={t.statCached} value={cached === null ? t.noCostShort : share(cached, 1)} foot={t.ofShort(tokens(summary.cacheRead), tokens(summary.input + summary.cacheRead + summary.cacheWrite))} />
        <Stat label={t.statPerTask} value={amount(total / (hasCost ? summary.costedTasks : n))} />
        <Stat label={t.statPerMerged} value={(hasCost ? merged.costed : merged.tasks) > 0 ? amount(hasCost ? merged.cost / merged.costed : merged.tokens / merged.tasks) : t.noCostShort} />
        <Stat label={t.statPerTurn} value={perTurn === null ? t.noCostShort : amount(perTurn)} />
        <Stat label={t.statMonth} value={month ? amount(month) : t.noCostShort} foot={pace ? t.dayOf(pace.day, pace.length) : undefined} />
        {/* The month so far at the same daily rate. */}
        <Stat label={t.statPace} value={month && pace ? amount(month * pace.scale) : t.noCostShort} />
      </section>

      <section className={styles.card}>
        <header className={styles.cardHead}>
          <Eyebrow>{shown === "cost" ? t.daily : t.dailyTokens}</Eyebrow>
          {hasCost && (
            <Segmented
              small
              label={t.measureLabel}
              value={measure}
              options={[
                { value: "cost", label: t.spend },
                { value: "tokens", label: t.tokensUsed },
              ]}
              onChange={setMeasure}
            />
          )}
        </header>
        <DailyChart days={summary.days} measure={shown} />
      </section>

      {groups.map((group) => (
        <section key={group.title} className={styles.card}>
          <header className={styles.cardHead}>
            <Eyebrow>{group.title}</Eyebrow>
          </header>
          <Shares group={group} summary={summary} byCost={hasCost} />
        </section>
      ))}

      <section className={styles.card} data-panel="insights-providers">
        <header className={styles.cardHead}>
          <Eyebrow>{t.byProvider}</Eyebrow>
        </header>
        <ProviderTokens providers={summary.providers} />
      </section>

      <section className={styles.card}>
        <header className={styles.cardHead}>
          <Eyebrow>{t.byModel}</Eyebrow>
        </header>
        <Models summary={summary} byCost={hasCost} />
      </section>

      <section className={styles.card}>
        <header className={styles.cardHead}>
          <Eyebrow>{hasCost ? t.depth : t.depthTokens}</Eyebrow>
        </header>
        {summary.bands ? <DepthBars bands={summary.bands} byCost={hasCost} /> : <p className={styles.cardNote}>{t.depthOlderEngine}</p>}
      </section>

      <section className={styles.card}>
        <header className={styles.cardHead}>
          <Eyebrow>{t.taskList}</Eyebrow>
          <span className={styles.cardNote}>{whole(n)}</span>
        </header>
        <Tasks tasks={summary.tasks} onOpen={onOpen} />
      </section>
    </>
  );
}

/** One figure: its label, the number, and a smaller number under it. */
function Stat(props: { label: string; value: string; foot?: string; title?: string }) {
  return (
    <div className={styles.stat} title={props.title}>
      <div className={styles.statLabel}>{props.label}</div>
      <div className={styles.statValue}>{props.value}</div>
      <div className={styles.statFoot}>{props.foot}</div>
    </div>
  );
}

/** Each model's turns, tokens, cost, share of the total and cost a turn. */
function Models({ summary, byCost }: { summary: Summary; byCost: boolean }) {
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>{t.colModel}</th>
          <th className={styles.num}>{t.colTurns}</th>
          <th className={styles.num}>{t.colTokens}</th>
          <th className={styles.num}>{t.colCost}</th>
          <th className={styles.num}>{t.colShare}</th>
          <th className={styles.num}>{t.colPerTurn}</th>
        </tr>
      </thead>
      <tbody>
        {summary.models.map((m) => (
          <tr key={m.model}>
            <td className={styles.modelName}>{m.model}</td>
            <td className={styles.num}>{whole(m.turns)}</td>
            <td className={styles.num}>{tokens(m.tokens)}</td>
            <td className={cx(styles.num, styles.strong)}>{m.costed ? money(m.cost) : t.noCostShort}</td>
            <td className={styles.num}>{byCost ? (m.costed ? share(m.cost, summary.cost) : t.noCostShort) : share(m.tokens, summary.tokens)}</td>
            <td className={styles.num}>{byCost ? (m.costedTurns > 0 ? money(m.cost / m.costedTurns) : t.noCostShort) : tokens(m.tokens / m.turns)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Each project's or account's turns, tokens, cost and share of the total. */
function Shares({ group, summary, byCost }: { group: Group; summary: Summary; byCost: boolean }) {
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>{group.head}</th>
          <th className={styles.num}>{t.colTurns}</th>
          <th className={styles.num}>{t.colTokens}</th>
          <th className={styles.num}>{t.colCost}</th>
          <th className={styles.num}>{t.colShare}</th>
        </tr>
      </thead>
      <tbody>
        {group.rows.map((g) => (
          <tr key={g.key}>
            <td className={styles.modelName}>{group.name(g.key)}</td>
            <td className={styles.num}>{whole(g.turns)}</td>
            <td className={styles.num}>{tokens(g.tokens)}</td>
            <td className={cx(styles.num, styles.strong)}>{g.costed ? money(g.cost) : t.noCostShort}</td>
            <td className={styles.num}>{byCost ? (g.costed ? share(g.cost, summary.cost) : t.noCostShort) : share(g.tokens, summary.tokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type SortKey = "when" | "turns" | "tokens" | "cost";

function Tasks({ tasks, onOpen }: { tasks: Task[]; onOpen: (threadId: string) => void }) {
  const providers = useStore((s) => s.providers);
  const open = useStore((s) => s.threads);
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: "when", down: true });
  const rows = useMemo(() => {
    const of = (x: Task): number => (sort.key === "when" ? (x.lastAt ?? 0) : sort.key === "cost" ? (x.cost ?? -1) : x[sort.key]);
    // Across projects two tasks can share an id (a thread that moved keeps its turns in both), so each row's key
    // counts the ones before it in the tasks' own order: a key that repeats leaves stale rows behind on a re-sort.
    const seen = new Map<string, number>();
    const keyed = tasks.map((task) => {
      const base = `${task.space ?? ""}/${task.id}`;
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return { task, key: `${base}#${n}` };
    });
    return keyed.sort((a, b) => (sort.down ? of(b.task) - of(a.task) : of(a.task) - of(b.task)));
  }, [tasks, sort]);
  const top = Math.max(...tasks.map((x) => x.cost ?? 0), 0);
  // Named by project only when the tasks come from more than one.
  const several = new Set(tasks.map((x) => x.space)).size > 1;
  const head = (key: SortKey, label: string, className?: string) => (
    <th className={className} aria-sort={sort.key === key ? (sort.down ? "descending" : "ascending") : undefined}>
      <button className={styles.sort} title={t.sortBy(label)} onClick={() => setSort((s) => ({ key, down: s.key === key ? !s.down : true }))}>
        {label}
        {sort.key === key && (sort.down ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
      </button>
    </th>
  );
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th className={styles.colTask}>{t.colTask}</th>
          {head("turns", t.colTurns, styles.num)}
          {head("tokens", t.colTokens, styles.num)}
          {head("cost", t.colCost, styles.num)}
          {head("when", t.colWhen, styles.num)}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ task: x, key }) => {
          const live = open.some((o) => o.id === x.id);
          const name = providers.find((p) => p.id === x.provider)?.name ?? x.provider;
          const ago = x.lastAt === undefined ? null : since(x.lastAt);
          return (
            <tr key={key} className={cx(live && styles.openable)} onClick={live ? () => onOpen(x.id) : undefined}>
              <td className={styles.colTask}>
                <span className={styles.task}>
                  <span title={name}>
                    <ProviderLogo id={x.provider} size={14} />
                  </span>
                  <span className={styles.taskTitle}>{x.title || t.untitled}</span>
                  {several && x.space && <span className={styles.taskSpace}>{x.space}</span>}
                  {x.outcome === "merged" ? <Badge>{t.merged}</Badge> : x.closed && <Badge>{t.closed}</Badge>}
                </span>
              </td>
              <td className={styles.num}>{whole(x.turns)}</td>
              <td className={styles.num} title={t.tokenBreakdown(whole(x.input), whole(x.output), whole(x.cacheRead), whole(x.cacheWrite))}>
                {tokens(x.tokens)}
              </td>
              <td className={styles.num}>
                <span className={styles.costCell}>
                  {x.cost !== undefined && top > 0 && <span className={styles.mini} style={{ width: `${Math.max(2, (x.cost / top) * 48)}px` }} />}
                  {x.cost === undefined ? t.noCostShort : money(x.cost)}
                </span>
              </td>
              <td className={cx(styles.num, styles.when)}>{ago ? l10n.ago(ago.unit, ago.count) : t.noCostShort}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Badge(props: { children: ReactNode }) {
  return <span className={styles.badge}>{props.children}</span>;
}

function Segmented<T extends string>(props: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; small?: boolean }) {
  return (
    <div className={cx(styles.segmented, props.small && styles.segSmall)} role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} role="radio" aria-checked={props.value === o.value} className={cx(styles.segment, props.value === o.value && styles.segOn)} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Skeleton() {
  return (
    <section className={styles.stats} aria-busy>
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className={cx(styles.stat, styles.ghost)} />
      ))}
    </section>
  );
}
