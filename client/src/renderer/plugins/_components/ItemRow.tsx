// One work item of a list: its priority, mark, key and title, then its
// tags, subline and the thread working it, with its age (an open-in link
// in its place while pointed at). Pressing it sends `open` {item}.
import { createComponentImplementation } from "@a2ui/react";
import { ExternalLink, MessageSquare } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { ItemRowApi } from "../_lib/pageApis.ts";
import { usePage } from "../_lib/pageContext.ts";
import styles from "./ItemRow.module.scss";
import { Mark, type MarkSpec } from "./Mark.tsx";
import { PriorityMark } from "./PriorityMark.tsx";

/** Opens a web page a plugin named in the browser; anything but http(s) is ignored. */
export function openWeb(url: string | undefined): void {
  if (url && /^https?:\/\//.test(url)) window.open(url);
}

/** How long ago, in the list's short form. */
export function ago(iso: string, now: number): string {
  const w = l10n.plugins.installed;
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (!(minutes >= 1)) return w.agoNow;
  if (minutes < 60) return w.agoMinutes(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return w.agoHours(hours);
  const days = Math.floor(hours / 24);
  return days < 7 ? w.agoDays(days) : w.agoWeeks(Math.floor(days / 7));
}

export const PluginItemRow = createComponentImplementation(ItemRowApi, ({ props }) => {
  const { emit } = usePage();
  const now = useNow(true);
  return (
    <div className={styles.row} aria-selected={props.selected ?? false} data-issue={props.itemKey}>
      <button className={styles.open} onClick={() => emit(props.name ?? "open", { item: props.item })}>
        <PriorityMark priority={props.priority} name={props.priorityName} />
        {props.mark && <Mark mark={props.mark as MarkSpec} />}
        <span className={styles.key}>{props.itemKey}</span>
        <span className={styles.words}>
          <span className={styles.title}>{props.title}</span>
          <span className={styles.meta}>
            {(props.tags ?? []).slice(0, 3).map((tag) => (
              <span key={tag.name} className={styles.label}>
                <i className={styles.dot} style={{ background: tag.color ?? undefined }} />
                {tag.name}
              </span>
            ))}
            {props.subline && <span>{props.subline}</span>}
            {props.thread && (
              <span className={styles.thread} title={props.threadHint}>
                <MessageSquare size={11} />
                {props.thread}
              </span>
            )}
          </span>
        </span>
        {props.updatedAt && (
          <span className={styles.ago} title={new Date(props.updatedAt).toLocaleDateString([], { dateStyle: "medium" })}>
            {ago(props.updatedAt, now)}
          </span>
        )}
      </button>
      {props.url && (
        <span className={styles.external}>
          <IconButton title={props.openLabel} onClick={() => openWeb(props.url)}>
            <ExternalLink size={14} />
          </IconButton>
        </span>
      )}
    </div>
  );
});
