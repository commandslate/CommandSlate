// Search across the open thread's repos: one input, files by name as it is
// typed, lines holding it from three characters, and the files opened lately
// before anything is typed. Enter opens the selection in the Explorer.
import { Search } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { leaf } from "../lib/paths.ts";
import { useRead } from "../lib/useRead.ts";
import { l10n } from "../l10n.ts";
import { browsable, deckCheckouts, explorerKey, fileKey, openFile, useStore } from "../store.ts";
import { Eyebrow } from "../ui/Eyebrow.tsx";
import { Note } from "../ui/Text.tsx";
import { FileHitRow } from "./_components/FileHitRow.tsx";
import { LineHitRow } from "./_components/LineHitRow.tsx";
import { byFile, find, type Found, type Target } from "./_lib/search.ts";
import styles from "./SearchModal.module.scss";

/** How long typing rests before the repos are asked. */
const SETTLE_MS = 140;

const NOTHING: Found = { files: [], lines: [], capped: false };

export function SearchModal(props: { onClose: () => void }) {
  // The thread whose files it searches, on the hub the project clicked there, or beside a teammate its folders.
  const threadId = useStore(explorerKey);
  const checkouts = useStore(deckCheckouts);
  const recent = useStore((s) => s.recentFiles[explorerKey(s) ?? ""]) ?? [];
  const view = useStore((s) => s.view);
  const repos = checkouts.filter((c) => browsable(view, c)).map((c) => leaf(c.folder));

  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const settle = setTimeout(() => setAsked(query.trim()), SETTLE_MS);
    return () => clearTimeout(settle);
  }, [query]);

  const read = useRead(`${repos.join(" ")}\n${asked}`, async () => (asked ? find(repos, asked) : NOTHING));
  // The last answer stays up while the next is read, so the list does not blink.
  const last = useRef<Found>(NOTHING);
  if (read) last.current = read;
  const found = read ?? last.current;

  const groups = byFile(found.lines);
  const targets: Target[] = asked ? [...found.files, ...groups.flatMap((g) => g.lines.map((l) => ({ repo: l.repo, path: l.path, line: l.line })))] : recent;
  const selected = Math.min(at, targets.length - 1);

  useEffect(() => setAt(0), [asked]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const open = (target: Target | undefined) => {
    if (!target) return;
    props.onClose();
    openFile(target.repo, target.path, target.line);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") return props.onClose();
    if (e.key === "Enter") return open(targets[selected]);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step === 0 || targets.length === 0) return;
    e.preventDefault();
    const count = targets.length;
    // From the state as it is now, so held keys each move one row.
    setAt((now) => (Math.min(now, count - 1) + step + count) % count);
  };

  const showRepo = repos.length > 1;
  const fileRow = (file: { repo: string; path: string }, index: number) => (
    <FileHitRow key={fileKey(file.repo, file.path)} {...file} showRepo={showRepo} selected={index === selected} onPick={() => open(file)} onHover={() => setAt(index)} />
  );
  // Lines are numbered after the files, in the order they are drawn.
  let next = found.files.length;

  return (
    <div className={styles.scrim} onMouseDown={props.onClose}>
      <div className={styles.modal} role="dialog" aria-label={l10n.searchPlaceholder} data-search onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <label className={styles.field}>
          <Search size={16} />
          <input className={styles.input} autoFocus spellCheck={false} placeholder={l10n.searchPlaceholder} value={query} onChange={(e) => setQuery(e.target.value)} disabled={!threadId} />
        </label>

        <div className={styles.results} role="listbox" ref={list}>
          {!threadId ? (
            <Note>{l10n.searchNeedsThread}</Note>
          ) : !asked ? (
            recent.length === 0 ? (
              <Note>{l10n.searchHint}</Note>
            ) : (
              <>
                <Heading>{l10n.searchRecent}</Heading>
                {recent.map(fileRow)}
              </>
            )
          ) : targets.length === 0 ? (
            read !== undefined && <Note>{l10n.searchNoMatches}</Note>
          ) : (
            <>
              {found.files.length > 0 && <Heading>{l10n.searchFilesGroup}</Heading>}
              {found.files.map(fileRow)}
              {groups.length > 0 && <Heading>{l10n.searchInFiles}</Heading>}
              {groups.map((group) => (
                <div key={fileKey(group.repo, group.path)} className={styles.group}>
                  <div className={styles.file}>{showRepo ? fileKey(group.repo, group.path) : group.path}</div>
                  {group.lines.map((hit) => {
                    const index = next++;
                    return <LineHitRow key={hit.line} hit={hit} selected={index === selected} onPick={() => open(hit)} onHover={() => setAt(index)} />;
                  })}
                </div>
              ))}
              {found.capped && <Note>{l10n.searchCapped(found.lines.length)}</Note>}
            </>
          )}
        </div>

        <div className={styles.foot}>{l10n.searchKeys}</div>
      </div>
    </div>
  );
}

function Heading(props: { children: string }) {
  return (
    <div className={styles.heading}>
      <Eyebrow>{props.children}</Eyebrow>
    </div>
  );
}
