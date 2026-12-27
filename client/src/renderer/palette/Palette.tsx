// The command palette: one box to jump to a thread, teammate, project or
// view, or to run a command. A row can open a page under the search (a row's
// actions behind Tab, what a new thread starts on, where a new project comes
// from, a new space's name and then its repos); Backspace on an empty box, or
// the arrow in its place, goes back a page, to the search in the end.
import { ArrowLeft, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { useRead } from "../lib/useRead.ts";
import { l10n } from "../l10n.ts";
import { forWorkspace, getState, hostRepos } from "../store.ts";
import { Note, Refusal } from "../ui/Text.tsx";
import { PaletteKeys } from "./_components/PaletteKeys.tsx";
import { ItemRow } from "./_components/PaletteRow.tsx";
import { paletteItems } from "./_lib/items.tsx";
import { useMessages } from "./_lib/messages.tsx";
import { levelView, type Level } from "./_lib/pages.tsx";
import { inSpace, noteRecent, rank, recentIds, type Item, type Make, type Scope } from "./_lib/rank.ts";
import styles from "./Palette.module.scss";

export function Palette(props: { onClose: () => void }) {
  // The rows are the board as it was when the palette opened.
  const board = useMemo(getState, []);
  const all = useMemo(() => paletteItems(board), [board]);
  const scope = board.workspaceDir ?? "";
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  /** The pages opened under the search, the one shown last. A button elsewhere can open the palette on one. */
  const [levels, setLevels] = useState<Level[]>(() => (board.palettePage ? [{ page: board.palettePage }] : []));
  /** What a project being made says while the engine works. */
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  /** The space the search is narrowed to, its chip in the box. */
  const [scoped, setScoped] = useState<Scope | null>(null);
  /** The search's row the pages were opened from: the one the recents keep. */
  const origin = useRef<Item | null>(all.find((item) => "page" in item && item.page === board.palettePage) ?? null);
  const shown = useRef(true);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const level = levels.at(-1);
  // Read once the page that lists them is opened, and kept while a page under it is shown.
  const wantsRepos = levels.some((opened) => "page" in opened && opened.page === "repos");
  const sources = useRead(`hostRepos ${wantsRepos}`, async () => (wantsRepos ? hostRepos() : null));
  const view = useMemo(() => (level ? levelView(level, board, query, sources) : null), [level, board, query, sources]);
  const found = useMemo(() => rank(scoped ? inSpace(all, scoped.dir) : all, query, recentIds(scope)), [all, query, scope, scoped]);
  // The last answer stays under the rows while the next is read.
  const { said, searching } = useMessages(board, level ? "" : query, scoped?.dir);
  const rows = view ? view.rows : said ? [...found, ...said.items] : found;
  const selected = Math.min(at, rows.length - 1);
  const current = rows[selected];

  useEffect(() => setAt(0), [query, level, scoped]);
  // A page opened or left by the pointer leaves the box without the caret.
  useEffect(() => input.current?.focus(), [level]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const move = (to: Level[]) => {
    setLevels(to);
    setQuery("");
    setRefused(null);
  };
  const open = (next: Level, from: Item) => {
    if (levels.length === 0) origin.current = from;
    move([...levels, next]);
  };
  const back = () => move(levels.slice(0, -1));

  // A pick runs once the palette is gone, so what it opens takes the focus.
  const finish = (item: Item, run: () => void) => {
    // What was said is found by its words, not picked again from the list.
    if (item.kind !== "message") noteRecent(scope, (origin.current ?? item).id);
    props.onClose();
    run();
  };
  /** The palette waits on the engine. Closed meanwhile, the project is still made, and only a failure is said. */
  const make = (item: Item, work: Make) => {
    setBusy(work.busy);
    setRefused(null);
    work.work((step) => shown.current && setBusy(step)).then(
      (path) => {
        if (!shown.current) return;
        if (path === undefined) return setBusy(null);
        if (path === null) return props.onClose();
        finish(item, () => forWorkspace({ kind: "newThread", repos: [path] }));
      },
      (e: Error) => {
        if (!shown.current) return;
        setBusy(null);
        setRefused(e.message);
      },
    );
  };
  const pick = (item: Item | undefined, secondary: boolean) => {
    if (!item || busy) return;
    if ("page" in item) return open({ page: item.page }, item);
    if ("make" in item) return make(item, item.make);
    if ("scope" in item) {
      setScoped(item.scope);
      setQuery("");
      return input.current?.focus();
    }
    finish(item, (secondary && item.runSecondary) || item.run);
  };
  const hasActions = !level && Boolean(current?.actions?.length);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") return props.onClose();
    if (busy) return;
    // A held Backspace empties the box and stops there; the next press goes back.
    if (e.key === "Backspace" && level && query === "" && !e.repeat) {
      e.preventDefault();
      return back();
    }
    // Backspace on an empty box takes the space's chip out, back to every space.
    if (e.key === "Backspace" && !level && scoped && query === "" && !e.repeat) {
      e.preventDefault();
      return setScoped(null);
    }
    if (e.key === "Tab") {
      e.preventDefault();
      if (hasActions) return open({ actionsFor: current! }, current!);
      // The key that listed a row's actions puts them away.
      return level && "actionsFor" in level ? back() : undefined;
    }
    if (e.key === "Enter") return pick(current, e.shiftKey);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const count = rows.length;
    if (step === 0 || count === 0) return;
    e.preventDefault();
    // From the state as it is now, so held keys each move one row.
    setAt((now) => (Math.min(now, count - 1) + step + count) % count);
  };

  const empty = view ? view.empty : all.length === 0 ? l10n.paletteNothingYet : searching ? l10n.paletteSearchingMessages : l10n.searchNoMatches;

  return (
    <div className={styles.scrim} onMouseDown={props.onClose}>
      <div className={styles.modal} role="dialog" aria-label={l10n.paletteTitle} data-palette onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <div className={styles.field}>
          {level ? (
            <button type="button" className={styles.back} title={l10n.paletteBack} aria-label={l10n.paletteBack} data-action="palette-back" disabled={busy !== null} onClick={back}>
              <ArrowLeft size={16} />
            </button>
          ) : (
            <Search size={16} />
          )}
          {scoped && !level && (
            <span className={styles.scope} data-palette-scope={scoped.dir}>
              {scoped.tile}
              <span className={styles.scopeName}>{scoped.label}</span>
              <button
                type="button"
                className={styles.scopeClear}
                title={l10n.paletteClearSpace(scoped.label)}
                aria-label={l10n.paletteClearSpace(scoped.label)}
                data-action="palette-clear-space"
                onClick={() => (setScoped(null), input.current?.focus())}
              >
                <X size={12} />
              </button>
            </span>
          )}
          <input
            ref={input}
            className={styles.input}
            autoFocus
            spellCheck={false}
            aria-label={view?.placeholder ?? (scoped ? l10n.paletteSearchSpace(scoped.label) : l10n.palettePlaceholder)}
            placeholder={view?.placeholder ?? (scoped ? l10n.paletteSearchSpace(scoped.label) : l10n.palettePlaceholder)}
            readOnly={busy !== null}
            value={query}
            onChange={(e) => (setQuery(e.target.value), setRefused(null))}
          />
        </div>

        <div className={styles.results} role="listbox" ref={list} tabIndex={-1}>
          {refused && (
            <Note>
              <Refusal>{refused}</Refusal>
            </Note>
          )}
          {view?.notes.map((note) => <Note key={note}>{note}</Note>)}
          {busy ? (
            <Note>{busy}</Note>
          ) : rows.length === 0 ? (
            empty && <Note>{empty}</Note>
          ) : (
            rows.map((item, index) => (
              <ItemRow key={item.id} item={item} plain={Boolean(level)} selected={index === selected} onPick={(shift) => pick(item, shift)} onHover={() => setAt(index)} />
            ))
          )}
          {!view && said !== null && said.left > 0 && <Note>{l10n.paletteReadingThreads(said.left)}</Note>}
        </div>

        <PaletteKeys back={Boolean(level)} actions={hasActions} secondary={!level && current && "run" in current && current.runSecondary ? l10n.paletteNewThreadHere : undefined} />
      </div>
    </div>
  );
}
