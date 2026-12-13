import { X } from "lucide-react";
import { useState, type Ref } from "react";

import { CiDot } from "../../ci/CiDot.tsx";
import { l10n } from "../../l10n.ts";
import { browserOwner, browserTabsOf, closeSurface, dragSurface, getState, placeSurface, showSurface, useStore } from "../../store.ts";
import { badgeKey, badgeOf, parseBadge } from "../_lib/badges.ts";
import { browserTabOf, isSurface, type Surface } from "../_lib/layout.ts";
import { useSurfaceInfo } from "../surfaces.ts";
import styles from "./DeckTab.module.scss";

/** A page's host, for its tab while it has no title. */
function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host || undefined;
  } catch {
    return undefined;
  }
}

/** The drag payload's type: only a deck tab carries it, so nothing else can be dropped on the deck. */
export const DRAGGED_SURFACE = "application/x-commandslate-surface";

/** The surface a drag carries, when it is a deck tab's. */
export function draggedSurface(e: React.DragEvent): Surface | null {
  const surface = e.dataTransfer.getData(DRAGGED_SURFACE);
  return isSurface(surface) ? surface : null;
}

/**
 * One surface's tab: its icon and name, and what its surface has to say
 * (`badgeOf`). Short of room it is its icon alone, the name a hover away.
 * Its close shows on hover in its icon's place, so a tab is as wide hovered,
 * in front or behind, and the rest of it still shows it; a middle click
 * closes it too, and a right click asks its group for the tab's menu.
 * Dragged onto another tab it takes that tab's place, and a bar marks the
 * side it lands on.
 */
export function DeckTab(props: {
  surface: Surface;
  active: boolean;
  tabs: Surface[];
  icon?: boolean;
  onMenu?: (at: { x: number; y: number }) => void;
  measure?: Ref<HTMLDivElement>;
}) {
  const { surface, active, tabs } = props;
  const info = useSurfaceInfo(surface);
  const Icon = info.icon;
  // A Browser page's tab is the page's own: its title (else its host) and its icon.
  const page = useStore((s) => {
    const id = browserTabOf(surface) ?? (surface === "browser" ? browserTabsOf(s, browserOwner(s)).active : null);
    return id ? browserTabsOf(s, browserOwner(s)).tabs.find((t) => t.id === id) : undefined;
  });
  const title = page?.title || hostOf(page?.url) || info.title;
  const favicon = page?.favicon;
  // The icon that would not load; a page's next icon is tried afresh.
  const [failedIcon, setFailedIcon] = useState<string | null>(null);
  const badge = parseBadge(useStore((s) => badgeKey(badgeOf(s, surface))));
  const said = badge && ("count" in badge ? (surface === "git" ? l10n.deckChanged(badge.count) : l10n.deckRunning(badge.count)) : null);
  const [mark, setMark] = useState<"before" | "after" | null>(null);
  // One from the left of this strip lands after the tab; any other lands before it.
  const lands = (dragged: Surface): "before" | "after" => {
    const from = tabs.indexOf(dragged);
    return from >= 0 && from < tabs.indexOf(surface) ? "after" : "before";
  };
  return (
    <div
      ref={props.measure}
      className={styles.tab}
      role="tab"
      aria-selected={active}
      draggable
      data-tab={surface}
      data-icon={props.icon || undefined}
      data-mark={mark ?? undefined}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        closeSurface(surface);
      }}
      onContextMenu={(e) => {
        if (!props.onMenu) return;
        e.preventDefault();
        props.onMenu({ x: e.clientX, y: e.clientY });
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAGGED_SURFACE, surface);
        e.dataTransfer.effectAllowed = "move";
        // Set a frame late: the drag image is taken from the strip as it is now.
        requestAnimationFrame(() => dragSurface(surface));
      }}
      onDragEnd={() => dragSurface(null)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAGGED_SURFACE)) return;
        e.preventDefault();
        e.stopPropagation();
        const dragged = getState().deckDragging;
        setMark(dragged && dragged !== surface ? lands(dragged) : null);
      }}
      onDragLeave={() => setMark(null)}
      onDrop={(e) => {
        setMark(null);
        const dragged = draggedSurface(e);
        if (!dragged || dragged === surface) return;
        e.preventDefault();
        e.stopPropagation();
        placeSurface(dragged, surface, lands(dragged) === "after");
      }}
    >
      <button className={styles.show} title={said ? `${title} · ${said}` : title} aria-label={said ? `${title}, ${said}` : title} onClick={() => showSurface(surface)}>
        <span className={styles.mark}>
          {favicon && favicon !== failedIcon ? <img className={styles.favicon} src={favicon} alt="" draggable={false} onError={() => setFailedIcon(favicon)} /> : <Icon size={14} />}
          {/* As an icon alone, the badge rides its corner. */}
          {props.icon && badge && <span className={styles.corner}>{"count" in badge ? <span className={styles.dot} /> : <CiDot state={badge.ci} small />}</span>}
        </span>
        {!props.icon && (
          <span className={page ? styles.pageTitle : styles.title} data-page-title={page ? "" : undefined}>
            {title}
          </span>
        )}
        {!props.icon && badge && (
          <span className={styles.badge} data-badge={surface}>
            {"count" in badge ? <span className={styles.count}>{badge.count > 99 ? "99+" : badge.count}</span> : <CiDot state={badge.ci} small />}
          </span>
        )}
      </button>
      {!props.icon && (
        <span className={styles.closeBox}>
          <button className={styles.close} title={l10n.deckCloseTab(title)} aria-label={l10n.deckCloseTab(title)} data-close={surface} onClick={() => closeSurface(surface)}>
            <X size={12} />
          </button>
        </span>
      )}
    </div>
  );
}
