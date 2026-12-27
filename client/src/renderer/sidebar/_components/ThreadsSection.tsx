// The Threads page of the thread list (home1), which the rail's first tile
// opens: threads with no project, as a chat app lists its chats. A head with
// New thread at its far right, then the rows. Never named a space or a
// project, and no folder shows: each thread's scratch is its own.
import { Import, SquarePen } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./ThreadsSection.module.scss";

export function ThreadsSection(props: {
  /** How many threads it holds; none shows the empty line. Not shown as a number, as a chat list does not count its chats. */
  count: number;
  onNew: () => void;
  /** Bring in Claude Code or Codex conversations as threads here; absent where the engine cannot. */
  onImport?: () => void;
  children: ReactNode;
}) {
  return (
    <section className={styles.section} data-threads-section>
      <div className={styles.head}>
        <span className={styles.name}>{l10n.projectless.heading}</span>
        {props.onImport && (
          <IconButton className={styles.tool} title={l10n.importConversations.command} aria-label={l10n.importConversations.command} data-action="threads-section-import" onClick={props.onImport}>
            <Import size={14} />
          </IconButton>
        )}
        <IconButton className={styles.tool} title={l10n.projectless.newThreadHint} aria-label={l10n.projectless.newThread} data-action="threads-section-new" onClick={props.onNew}>
          <SquarePen size={14} />
        </IconButton>
      </div>
      <div className={styles.body}>
        {props.count === 0 ? (
          <button className={styles.empty} data-action="threads-section-empty" onClick={props.onNew}>
            {l10n.projectless.empty}
          </button>
        ) : (
          props.children
        )}
      </div>
    </section>
  );
}
