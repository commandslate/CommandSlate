import { useEffect, useRef, useState } from "react";
import { Tag as TagIcon } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { HoverCard } from "../../ui/HoverCard.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { rowRefs, type Edge, type GraphRow } from "../gitGraph.ts";
import { CommitCard } from "./CommitCard.tsx";
import styles from "./Graph.module.scss";

/** A row's height, the first lane's width and each further lane's, in px; the rails are drawn to them. */
const ROW = 22;
const RAIL = 18;
const LANE = 10;
const DOT = 3.5;
/** The most lanes the gutter widens for, so subjects keep room. */
const MAX_LANES = 8;
/** Rows from the end at which the next page is asked for, about a viewport. */
const PREFETCH = 20 * ROW;

const x = (lane: number) => RAIL / 2 + lane * LANE;

/** Into the node from above: straight on its own lane, an S-curve from another; stops at the node's edge. */
function into(edge: Edge): string {
  const [from, to, end] = [x(edge.from), x(edge.to), ROW / 2 - DOT];
  if (from === to) return `M${from} 0V${end}`;
  return `M${from} 0C${from} ${end / 2} ${to} ${end / 2} ${to} ${end}`;
}

/** Out of the node below, the same way round. */
function out(edge: Edge): string {
  const [from, to, start] = [x(edge.from), x(edge.to), ROW / 2 + DOT];
  if (from === to) return `M${to} ${start}V${ROW}`;
  const mid = (start + ROW) / 2;
  return `M${from} ${start}C${from} ${mid} ${to} ${mid} ${to} ${ROW}`;
}

/** The rails beside one commit: what passes, what arrives, what leaves, and its node; HEAD's filled. */
function Rails(props: { row: GraphRow; width: number; head: boolean }) {
  const { row } = props;
  const cx = x(row.lane);
  return (
    <svg className={styles.rails} width={props.width} height={ROW} aria-hidden>
      {row.through.map((e, i) => (
        <path key={`t${i}`} className={styles.through} d={`M${x(e.from)} 0V${ROW}`} data-color={e.color} />
      ))}
      {row.above.map((e, i) => (
        <path key={`a${i}`} d={into(e)} data-color={e.color} />
      ))}
      {row.below.map((e, i) => (
        <path key={`b${i}`} d={out(e)} data-color={e.color} />
      ))}
      <circle className={styles.node} cx={cx} cy={ROW / 2} r={DOT} data-color={row.color} />
      {props.head && <circle className={styles.head} cx={cx} cy={ROW / 2} r={DOT - 1.7} data-color={row.color} />}
    </svg>
  );
}

/** The rails carried straight past a commit's tag line: every lane still open below the commit. */
function PassingRails(props: { row: GraphRow; width: number }) {
  const lanes = [...props.row.through.map((e) => ({ lane: e.from, color: e.color })), ...props.row.below.map((e) => ({ lane: e.to, color: e.color }))];
  return (
    <svg className={styles.rails} width={props.width} height={ROW} aria-hidden>
      {lanes.map((l, i) => (
        <path key={i} className={styles.through} d={`M${x(l.lane)} 0V${ROW}`} data-color={l.color} />
      ))}
    </svg>
  );
}

function Row(props: {
  row: GraphRow;
  tip: boolean;
  width: number;
  authors: boolean;
  selected: boolean;
  onOpen?: (row: GraphRow) => void;
  onMenu: (row: GraphRow, at: { x: number; y: number }) => void;
}) {
  const { row, onOpen } = props;
  const { commit } = row;
  // Tags take a line of their own under the commit (a release over a merge), so the chip keeps to branches.
  const tags = commit.refs.filter((r) => r.kind === "tag");
  const { shown, hidden } = rowRefs(commit.refs.filter((r) => r.kind !== "tag"));
  return (
    <>
    <HoverCard side="left" width={340} card={() => <CommitCard commit={commit} color={row.color} opens={!!onOpen} />}>
      <div
        className={styles.commit}
        data-commit={commit.short}
        data-tip={props.tip || undefined}
        aria-selected={props.selected || undefined}
        aria-label={commit.subject}
        onContextMenu={(e) => (e.preventDefault(), props.onMenu(row, { x: e.clientX, y: e.clientY }))}
        {...(onOpen && {
          role: "button",
          tabIndex: 0,
          "data-opens": true,
          onClick: () => onOpen(row),
          onKeyDown: (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onOpen(row)),
        })}
      >
        <Rails row={row} width={props.width} head={props.tip} />
        <span className={styles.subject}>{commit.subject}</span>
        {shown && (
          <span className={styles.ref} data-kind={shown.kind}>
            {shown.name}
          </span>
        )}
        {hidden > 0 && <span className={styles.hidden}>+{hidden}</span>}
        {props.authors && commit.author && <span className={styles.author}>{commit.author}</span>}
      </div>
    </HoverCard>
    {tags.length > 0 && (
      <div className={styles.tags} data-commit-tags={commit.short}>
        <PassingRails row={row} width={props.width} />
        <TagIcon size={11} className={styles.tagIcon} aria-hidden />
        {tags.map((t) => (
          <span key={t.name} className={styles.ref} data-kind="tag">
            {t.name}
          </span>
        ))}
      </div>
    )}
    </>
  );
}

/**
 * The branch's history as a graph, like VS Code's: a rail per line of work,
 * a row per commit with its subject and at most one ref; the rest of the
 * commit is on its hover card. It scrolls on its own and asks for the next
 * page as the end nears. The first row is HEAD: the log starts there.
 */
export function Graph(props: {
  rows: GraphRow[];
  more: boolean;
  onMore: () => void;
  onOpen?: (row: GraphRow) => void;
  /** The commit whose detail is open, kept lit. */
  selected?: string;
  loading?: boolean;
}) {
  const { rows, more, onMore } = props;
  const scroller = useRef<HTMLDivElement>(null);
  // The page asked for, by how many rows there were; a reread at the same length does not ask again.
  const asked = useRef(-1);
  const [menu, setMenu] = useState<{ row: GraphRow; x: number; y: number } | null>(null);

  const near = () => {
    const el = scroller.current;
    if (!el || !more || asked.current === rows.length) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= PREFETCH) {
      asked.current = rows.length;
      onMore();
    }
  };
  // A first page shorter than the viewport never scrolls, so look after each read too.
  useEffect(near);

  if (rows.length === 0) {
    return <div className={styles.empty}>{props.loading ? "" : l10n.scNoCommits}</div>;
  }
  // One gutter for every row, as wide as the widest.
  const width = RAIL + (Math.min(MAX_LANES, Math.max(1, ...rows.map((r) => r.lanes))) - 1) * LANE;
  // One author on every loaded row says nothing per row; the card names them.
  const authors = new Set(rows.map((r) => r.commit.author)).size > 1;
  const copy = (text: string) => void navigator.clipboard.writeText(text);
  const m = l10n.commitMenu;
  return (
    <div className={styles.scroll} ref={scroller} onScroll={near}>
      {rows.map((row, i) => (
        <Row
          key={row.commit.hash}
          row={row}
          tip={i === 0}
          width={width}
          authors={authors}
          selected={props.selected === row.commit.hash}
          onOpen={props.onOpen}
          onMenu={(row, at) => setMenu({ row, ...at })}
        />
      ))}
      {more && <div className={styles.more}>{l10n.scLoadingOlder}</div>}
      {menu && (
        <ContextMenu at={menu} onClose={() => setMenu(null)} data-panel="commit-menu">
          {props.onOpen && (
            <>
              <MenuItem data-action="open-commit" onClick={() => props.onOpen!(menu.row)}>
                {m.open}
              </MenuItem>
              <MenuSeparator />
            </>
          )}
          <MenuItem data-action="copy-commit-hash" onClick={() => copy(menu.row.commit.hash)}>
            {m.copyHash}
          </MenuItem>
          <MenuItem data-action="copy-short-hash" onClick={() => copy(menu.row.commit.short)}>
            {m.copyShortHash}
          </MenuItem>
          <MenuItem data-action="copy-commit-subject" onClick={() => copy(menu.row.commit.subject)}>
            {m.copySubject}
          </MenuItem>
        </ContextMenu>
      )}
    </div>
  );
}
