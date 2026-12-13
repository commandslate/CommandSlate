// Turn diffs, a surface of the deck: what one completed turn changed in
// each repo, between its start and end checkpoints. It answers "what did
// that last message actually do?" without reading the whole diff since the
// thread began. A turn is stepped to or picked; its files fold, are ticked
// as viewed, filtered, asked about and put back.
import { Folder } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";

import { useRead } from "../lib/useRead.ts";
import { l10n } from "../l10n.ts";
import { finishedTurns, NO_TURN_PANEL, pickTurn, rereadTurns, revertTurnFile, setViewed, useStore, viewedKey } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Confirm } from "../ui/Confirm.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Field } from "../ui/Field.tsx";
import { Note } from "../ui/Text.tsx";
import { FileCard } from "./_components/FileCard.tsx";
import { FileList } from "./_components/FileList.tsx";
import { TurnPager } from "./_components/TurnPager.tsx";
import { TurnTools } from "./_components/TurnTools.tsx";
import { entryKey, FOLD_OVER, lastTurns, LIVE_EVERY_MS, listTurns, loadTurn, patchOf, turnSign, type Entry, type Turn } from "./_lib/turns.ts";
import styles from "./TurnDiffs.module.scss";

/** What the operator did to one turn's files; a new turn starts clean. */
type Marks = {
  turn: string | undefined;
  /** Folds set by hand, by `entryKey`; the rest follow the viewed tick and the file's size. */
  expanded: Record<string, boolean>;
  reverted: string[];
  /** The file j and k move from. */
  current: string | null;
};

/** How many times a picked turn missing from the list is looked for again, and the first wait; each wait doubles. */
const MISSING_TRIES = 4;
const MISSING_WAIT_MS = 800;

export function TurnDiffs() {
  const threadId = useStore((s) => s.threadId) ?? "";
  // The list is reread when a checkpoint is written (turnsChanged), the window is focused, a turn
  // ends or starts (the chat's count of finished turns, for an engine without the push), and on a
  // poll below. Mid-turn the poll alone rereads it: a reread per step would read the working trees on every one.
  const turnsTick = useStore((s) => s.turnsTick);
  const finished = useStore(finishedTurns);
  const working = useStore((s) => s.chat?.working ?? false);
  const [poll, setPoll] = useState(0);
  const read = useRead(`${threadId} ${turnsTick} ${working ? "working" : finished} ${poll}`, async () => ({ threadId, list: await listTurns(threadId, working) }), { keep: true });
  // The last answer stays up while the next is read, so the panel does not blink; a thread
  // opened before starts from its last list. undefined is not read yet, null unreadable.
  const list = read?.threadId === threadId ? read.list : lastTurns(threadId);

  const view = useStore((s) => s.turnView);
  const panel = useStore((s) => s.turnPanels[threadId] ?? NO_TURN_PANEL);
  const turns = list?.turns ?? [];
  // A pick is kept even when the list does not have it (yet): it is looked for, never swapped for the latest.
  const turn = panel.turn === null ? turns.at(-1) : turns.find((t) => t.id === panel.turn);
  const missing = list != null && panel.turn !== null && !turn;
  const [looked, setLooked] = useState({ turn: panel.turn, tries: 0 });
  if (looked.turn !== panel.turn) setLooked({ turn: panel.turn, tries: 0 });
  const looking = missing && looked.tries < MISSING_TRIES;
  useEffect(() => {
    if (!looking) return;
    const wait = setTimeout(() => {
      setLooked((l) => ({ ...l, tries: l.tries + 1 }));
      setPoll((p) => p + 1);
    }, MISSING_WAIT_MS * 2 ** looked.tries);
    return () => clearTimeout(wait);
  }, [looking, looked.tries]);
  // While a turn runs its changes grow with no checkpoint written, so the list is polled while the window shows.
  const polling = turn?.live === true || (working && panel.turn === null);
  useEffect(() => {
    if (!polling) return;
    const every = setInterval(() => {
      if (!document.hidden) setPoll((p) => p + 1);
    }, LIVE_EVERY_MS);
    return () => clearInterval(every);
  }, [polling]);

  // A turn's diffs are reread when its counts move (a live turn) or the view asks for other
  // whitespace; the ones shown stay up meanwhile, but never under another turn's header.
  const sign = turn ? turnSign(turn) : "";
  const diffRead = useRead(`${threadId} ${sign} ${view.hideWhitespace}`, async () => ({ turn: turn?.id, diffs: turn ? await loadTurn(turn, view.hideWhitespace) : null }), { keep: true });
  const diffs = turn && diffRead?.turn === turn.id ? diffRead.diffs : undefined;

  const [marks, setMarks] = useState<Marks>({ turn: turn?.id, expanded: {}, reverted: [], current: null });
  if (marks.turn !== turn?.id) setMarks({ turn: turn?.id, expanded: {}, reverted: [], current: null });
  const [filtering, setFiltering] = useState(false);
  const [filter, setFilter] = useState("");
  const [reverting, setReverting] = useState<Entry | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const filterField = useRef<HTMLInputElement>(null);
  const cards = useRef(new Map<string, HTMLElement>());

  if (list === undefined) return null;
  if (list === null) {
    return (
      <EmptyState headline={l10n.turnsUnreadable}>
        <span className={styles.stateBody}>
          {l10n.turnsUnreadableBody}
          <Button data-action="reread-turns" onClick={rereadTurns}>
            {l10n.turnsTryAgain}
          </Button>
        </span>
      </EmptyState>
    );
  }
  if (missing) {
    return (
      <EmptyState headline={looking ? l10n.turnLooking : l10n.turnMissing}>
        <span className={styles.stateBody}>
          {looking ? l10n.turnLookingBody : l10n.turnMissingBody}
          {turns.length > 0 && (
            <Button data-action="show-latest-turn" onClick={() => pickTurn(null)}>
              {l10n.showLatestTurn}
            </Button>
          )}
        </span>
      </EmptyState>
    );
  }
  if (!turn) return <EmptyState headline={l10n.noTurns}>{l10n.noTurnsBody}</EmptyState>;

  const all: Entry[] = (diffs ?? []).flatMap((d) => (d.files ?? []).map((file) => ({ repo: d.repo, file })));
  const query = filter.trim().toLowerCase();
  const files = query ? all.filter((e) => e.file.path.toLowerCase().includes(query) || e.file.oldPath?.toLowerCase().includes(query)) : all;
  const failed = (diffs ?? []).filter((d) => d.files === null);
  const named = turn.repos.length > 1;

  const isViewed = (entry: Entry) => panel.viewed.includes(viewedKey(turn.id, entry.repo, entry.file.path));
  const isReverted = (entry: Entry) => marks.reverted.includes(entryKey(entry));
  const isExpanded = (entry: Entry) => marks.expanded[entryKey(entry)] ?? (!isViewed(entry) && entry.file.added + entry.file.removed <= FOLD_OVER);

  const fold = (entry: Entry, expanded: boolean) => setMarks((m) => ({ ...m, current: entryKey(entry), expanded: { ...m.expanded, [entryKey(entry)]: expanded } }));
  const foldAll = (expanded: boolean) => setMarks((m) => ({ ...m, expanded: { ...m.expanded, ...Object.fromEntries(files.map((e) => [entryKey(e), expanded])) } }));
  // A viewed file folds; unticking it unfolds it again.
  const tick = (entry: Entry, viewed: boolean) => {
    setMarks((m) => {
      const { [entryKey(entry)]: _, ...expanded } = m.expanded;
      return { ...m, expanded };
    });
    setViewed(viewedKey(turn.id, entry.repo, entry.file.path), viewed);
  };
  const jumpTo = (entry: Entry) => {
    fold(entry, true);
    // The card is drawn open first, so the scroll lands on where it ends up.
    requestAnimationFrame(() => cards.current.get(entryKey(entry))?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };
  const step = (by: number) => {
    if (files.length === 0) return;
    const at = files.findIndex((e) => entryKey(e) === marks.current);
    const next = at < 0 ? (by > 0 ? 0 : files.length - 1) : at + by;
    if (next >= 0 && next < files.length) jumpTo(files[next]);
  };
  // The running turn is picked as "the latest": its id need not outlive it, and the panel follows it as it ends.
  const pick = (next: Turn | undefined) => {
    if (next) pickTurn(next.live && next === turns.at(-1) ? null : next.id);
  };
  const stepTurn = (by: number) => {
    const next = turns[turns.findIndex((t) => t.id === turn.id) + by];
    if (next) pick(next);
  };
  const toggleFilter = () => {
    if (filtering) {
      setFilter("");
      root.current?.focus();
    } else requestAnimationFrame(() => filterField.current?.focus());
    setFiltering(!filtering);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // The filter field keeps its own keys; Escape leaves it.
    if (event.target === filterField.current) {
      if (event.key === "Escape") toggleFilter();
      return;
    }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (event.key === "j") step(1);
    else if (event.key === "k") step(-1);
    else if (event.key === "[") stepTurn(-1);
    else if (event.key === "]") stepTurn(1);
    else if (event.key === "/" && !filtering) toggleFilter();
    else if (event.key === "v") {
      const at = all.find((e) => entryKey(e) === marks.current);
      if (!at) return;
      tick(at, !isViewed(at));
    } else return;
    event.preventDefault();
  };

  const prompt = turn.prompt?.trim();
  let lastRepo: string | null = null;
  return (
    <div className={styles.panel} tabIndex={0} data-panel="turn-diffs" data-turn={turn.id} ref={root} onKeyDown={onKeyDown}>
      <TurnPager turns={turns} turn={turn} onPick={(id) => pick(turns.find((t) => t.id === id))} />
      <TurnTools
        view={view}
        files={all.length}
        viewed={all.filter(isViewed).length}
        added={all.reduce((sum, e) => sum + e.file.added, 0)}
        removed={all.reduce((sum, e) => sum + e.file.removed, 0)}
        filtering={filtering}
        anyOpen={files.some(isExpanded)}
        nothingListed={files.length === 0}
        onFilter={toggleFilter}
        onFoldAll={foldAll}
        patch={() => patchOf(diffs ?? [])}
      />
      {filtering && (
        <div className={styles.filter}>
          <Field ref={filterField} value={filter} placeholder={l10n.filterByPath} data-action="filter-by-path" onChange={(e) => setFilter(e.target.value)} />
        </div>
      )}
      {prompt && (
        <div className={styles.prompt} title={prompt}>
          {prompt}
        </div>
      )}
      <div className={styles.scroll}>
        {turn.live && <Note>{l10n.turnLive}</Note>}
        {failed.map((d) => (
          <Note key={d.repo}>{d.error ? l10n.turnLoadFailedWhy(d.repo, d.error) : l10n.turnLoadFailed(d.repo)}</Note>
        ))}
        {diffs && failed.length === 0 && all.length === 0 && <Note>{l10n.turnNoChanges}</Note>}
        {view.fileList && files.length > 0 && <FileList files={files} named={named} viewed={isViewed} reverted={isReverted} onJump={jumpTo} />}
        {all.length > 0 && files.length === 0 && <Note>{l10n.noFileMatchesFilter}</Note>}
        {files.map((entry) => {
          const key = entryKey(entry);
          const label = named && lastRepo !== entry.repo;
          lastRepo = entry.repo;
          return (
            <Fragment key={key}>
              {label && (
                <div className={styles.repo} data-repo={entry.repo}>
                  <Folder size={13} />
                  <span className={styles.repoName}>{entry.repo}</span>
                </div>
              )}
              <FileCard
                entry={entry}
                turn={turn.number}
                view={view}
                expanded={isExpanded(entry)}
                current={marks.current === key}
                viewed={isViewed(entry)}
                reverted={isReverted(entry)}
                onToggle={() => fold(entry, !isExpanded(entry))}
                onViewed={(viewed) => tick(entry, viewed)}
                // A running turn is not put back under the agent; its end can be.
                onRevert={turn.live ? undefined : () => setReverting(entry)}
                ref={(el) => {
                  if (el) cards.current.set(key, el);
                  else cards.current.delete(key);
                }}
              />
            </Fragment>
          );
        })}
        {diffs?.some((d) => d.truncated) && <Note>{l10n.turnPatchCut}</Note>}
      </div>
      {reverting && (
        <Confirm
          title={l10n.revertTitle}
          body={l10n.revertBody(reverting.file.path, turn.number)}
          action={l10n.revertAction}
          danger
          onClose={() => setReverting(null)}
          onConfirm={async () => {
            await revertTurnFile(turn.id, reverting.repo, reverting.file.path);
            setMarks((m) => ({ ...m, reverted: [...m.reverted, entryKey(reverting)] }));
            // The working tree moved: a running turn's counts and diffs with it.
            rereadTurns();
          }}
        />
      )}
    </div>
  );
}
