// The Threads section at the top of the thread list (home1): threads with no
// project, as a chat app lists its chats. A head with its own small toolbar
// (New thread, and the fold at the far right), then the rows. Never named a
// space or a project, and no folder shows: each thread's scratch is its own.
// Drag a row onto a project to move it there; a thread from a project with no
// repos is let go anywhere on this section to take it out of its project.
import { ChevronDown, ChevronRight, MessageSquare, SquarePen } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { MoveDrop, type MoveDrag } from "./MoveDrop.tsx";
import styles from "./ThreadsSection.module.scss";

export function ThreadsSection(props: {
  /** The home's dir, once the first thread with no project was started; until then the section is empty. */
  homeDir: string | undefined;
  /** How many threads it holds; none shows the empty line. Not shown as a number, as a chat list does not count its chats. */
  count: number;
  /** What of its threads waits on the operator, shown folded or not. */
  waiting: number;
  open: boolean;
  onToggle: () => void;
  onNew: () => void;
  /** A thread dragged from a project, to take it out of its project here. */
  moving: MoveDrag | null;
  refusal: string | null;
  onMove: (drag: MoveDrag) => void;
  /** Lights the drop as if a thread were over it, for its stories. */
  lit?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={styles.section} data-threads-section={props.open ? "open" : "folded"}>
      {/* The whole section, head and rows, takes a thread out of its project. */}
      <MoveDrop to={props.homeDir ?? ""} name={l10n.projectless.heading} moving={props.moving} refusal={props.refusal} onMove={props.onMove} lit={props.lit}>
        <div className={styles.head}>
          <button className={styles.title} aria-expanded={props.open} data-action="threads-section-fold" onClick={props.onToggle}>
            <span className={styles.mark} aria-hidden>
              <MessageSquare size={15} />
            </span>
            <span className={styles.name}>{l10n.projectless.heading}</span>
            {props.waiting > 0 && (
              <span className={styles.waiting} title={l10n.threadsWaiting(props.waiting)} data-threads-waiting={props.waiting}>
                {props.waiting}
              </span>
            )}
          </button>
          <div className={styles.tools}>
            <IconButton className={styles.tool} title={l10n.projectless.newThreadHint} aria-label={l10n.projectless.newThread} data-action="threads-section-new" onClick={props.onNew}>
              <SquarePen size={14} />
            </IconButton>
            <IconButton className={styles.tool} title={props.open ? l10n.projectless.fold : l10n.projectless.unfold} aria-label={props.open ? l10n.projectless.fold : l10n.projectless.unfold} data-action="threads-section-chevron" onClick={props.onToggle}>
              {props.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </IconButton>
          </div>
        </div>
        {props.open && (
          <div className={styles.body}>
            {props.count === 0 ? (
              <button className={styles.empty} data-action="threads-section-empty" onClick={props.onNew}>
                {l10n.projectless.empty}
              </button>
            ) : (
              props.children
            )}
          </div>
        )}
      </MoveDrop>
    </section>
  );
}
