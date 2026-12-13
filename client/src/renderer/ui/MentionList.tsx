import { Folder, FolderPlus, Info, MessageSquare } from "lucide-react";
import { useEffect, useRef } from "react";

import { leaf } from "../lib/paths.ts";
import { cx } from "./cx.ts";
import styles from "./MentionList.module.scss";

/**
 * A thread row: its title, a word for where it stands, and a quiet line
 * beside it, such as the repos and branch it works in, so threads with
 * like titles can be told apart. A `tone` colours the state word.
 */
export type MentionThread = {
  id: string;
  title: string;
  state?: { label: string; tone?: MentionTone };
  hint?: string;
};

/** How a thread row's state word is coloured: plain without one. */
export type MentionTone = "attention" | "done" | "quiet";

/**
 * The folders an `@` in a box could mean, hung under the box, or over it
 * where the box sits at the foot of the window, or at `at`. The box keeps the caret
 * and the keys; this only draws and takes a click. With `threads`, the
 * threads it could mean come first, and the folders' indexes go on from
 * `threads.length`. With `create`, a last row offers to make a folder of
 * that name; its index follows every other row's. A `note` heads the list:
 * why some rows are not offered.
 */
export function MentionList(props: {
  folders: string[];
  threads?: MentionThread[];
  highlight: number;
  /** What to say when nothing matches. */
  none: string;
  note?: string;
  above?: boolean;
  /** Where it hangs in the box, in pixels: under the `@` being typed, as most mention lists do. */
  at?: { left: number; top: number; width: number };
  create?: { name: string; label: string; hint: string; onCreate: () => void };
  onHighlight: (index: number) => void;
  onPick: (folder: string) => void;
  onPickThread?: (id: string) => void;
}) {
  const create = props.create;
  const threads = props.threads ?? [];
  const rows = props.folders.length + threads.length;
  const list = useRef<HTMLDivElement>(null);
  // The keys move the light past the fold: the list alone scrolls to keep the lit row in view.
  useEffect(() => {
    const box = list.current;
    const lit = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!box || !lit) return;
    const bottom = lit.offsetTop + lit.offsetHeight;
    if (lit.offsetTop < box.scrollTop) box.scrollTop = lit.offsetTop;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [props.highlight]);
  return (
    <div ref={list} className={cx(styles.list, props.above && styles.above)} style={props.at} role="listbox" data-mentions>
      {props.note && (
        <div className={styles.note} role="note" data-mention-note>
          <Info size={14} className={styles.icon} />
          <span>{props.note}</span>
        </div>
      )}
      {rows === 0 && !create && !props.note && <div className={styles.none}>{props.none}</div>}
      {threads.map((thread, index) => (
        <div
          key={thread.id}
          className={cx(styles.row, index === props.highlight && styles.lit)}
          role="option"
          aria-selected={index === props.highlight}
          data-mention-thread={thread.id}
          onMouseEnter={() => props.onHighlight(index)}
          // The box must not lose the caret to the click.
          onMouseDown={(event) => (event.preventDefault(), props.onPickThread?.(thread.id))}
        >
          <MessageSquare size={14} className={styles.icon} />
          <span className={styles.title}>{thread.title}</span>
          {thread.state && (
            <span className={styles.state} data-tone={thread.state.tone}>
              {thread.state.label}
            </span>
          )}
          {thread.hint && (
            <span className={styles.about} title={thread.hint}>
              {thread.hint}
            </span>
          )}
        </div>
      ))}
      {props.folders.map((folder, at) => {
        const index = threads.length + at;
        return (
          <div
            key={folder}
            className={cx(styles.row, index === props.highlight && styles.lit)}
            role="option"
            aria-selected={index === props.highlight}
            data-mention={leaf(folder)}
            onMouseEnter={() => props.onHighlight(index)}
            onMouseDown={(event) => (event.preventDefault(), props.onPick(folder))}
          >
            <Folder size={14} className={styles.icon} />
            <span className={styles.name}>{leaf(folder)}</span>
            <span className={styles.path} title={folder}>
              {folder}
            </span>
          </div>
        );
      })}
      {create && (
        <div
          className={cx(styles.row, props.highlight === rows && styles.lit)}
          role="option"
          aria-selected={props.highlight === rows}
          data-action="create-mention-folder"
          onMouseEnter={() => props.onHighlight(rows)}
          onMouseDown={(event) => (event.preventDefault(), create.onCreate())}
        >
          <FolderPlus size={14} className={styles.icon} />
          <span className={styles.label}>{create.label}</span>
          <span className={styles.name}>{create.name}</span>
          <span className={styles.hint}>{create.hint}</span>
        </div>
      )}
    </div>
  );
}
