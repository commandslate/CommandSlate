// The graph docked at the foot of Source Control, as VS Code docks it: a
// header that folds it, and while it is open, a drag on that header trades
// height with the panel above. Folded and height are kept across launches.
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { follow } from "../../ui/Splitter.tsx";
import styles from "./GraphDock.module.scss";

const KEY = "cs.scGraph";
/** The open graph's share of the panel at first. */
const INITIAL = 0.4;
/** The least the graph's rows, and the panel above them, keep. */
const MIN_GRAPH = 66;
const MIN_ABOVE = 120;
/** A press that moves less than this is a click, which folds. */
const SLOP = 3;

type Saved = { collapsed: boolean; fraction: number };

function saved(): Saved {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Saved>;
    return {
      collapsed: typeof value.collapsed === "boolean" ? value.collapsed : true,
      fraction: typeof value.fraction === "number" && value.fraction > 0 && value.fraction < 1 ? value.fraction : INITIAL,
    };
  } catch {
    return { collapsed: true, fraction: INITIAL };
  }
}

const keep = (value: Saved) => localStorage.setItem(KEY, JSON.stringify(value));

export function GraphDock(props: { count: string; busy: boolean; onRefresh: () => void; children: ReactNode }) {
  const [state, setState] = useState(saved);
  const [held, setHeld] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  // The panel the dock sits in: the height the fraction is of.
  const [extent, setExtent] = useState(0);
  const dragged = useRef(false);

  useLayoutEffect(() => {
    // The dock is portalled into a slot at the panel's foot; the panel is the slot's parent.
    const panel = root.current?.parentElement?.parentElement;
    if (!panel) return;
    const watch = new ResizeObserver(() => setExtent(panel.clientHeight));
    watch.observe(panel);
    return () => watch.disconnect();
  }, []);

  const headHeight = head.current?.offsetHeight ?? 28;
  const clamp = (px: number) => Math.max(MIN_GRAPH, Math.min(extent - MIN_ABOVE - headHeight, px));
  const body = extent > 0 ? clamp(state.fraction * extent) : 0;
  // Too short for the rows and a panel above them: the header alone.
  const room = extent - MIN_ABOVE - headHeight >= MIN_GRAPH;
  const open = !state.collapsed && room;

  const set = (next: Saved) => {
    setState(next);
    keep(next);
  };

  return (
    <div className={styles.dock} ref={root} data-graph-dock data-open={open || undefined}>
      <div
        ref={head}
        className={cx(styles.head, open && styles.resizable, held && styles.held)}
        onPointerDown={(e) => {
          dragged.current = false;
          if (!open || e.button !== 0 || (e.target as HTMLElement).closest("[data-action]")) return;
          const from = e.clientY;
          const started = body;
          let fraction = state.fraction;
          setHeld(true);
          follow(
            "y",
            (at) => {
              if (!dragged.current && Math.abs(at - from) < SLOP) return;
              dragged.current = true;
              // Up grows the graph.
              fraction = clamp(started + from - at) / extent;
              setState((s) => ({ ...s, fraction }));
            },
            () => {
              setHeld(false);
              if (dragged.current) keep({ collapsed: false, fraction });
            },
          );
        }}
        // A drag is not a click: the fold stays as it was.
        onClickCapture={(e) => {
          if (dragged.current) e.stopPropagation();
          dragged.current = false;
        }}
        onDoubleClick={() => open && set({ ...state, fraction: INITIAL })}
      >
        <button
          className={styles.fold}
          aria-expanded={open}
          title={open ? l10n.scCollapse : l10n.scExpand}
          onClick={() => set({ ...state, collapsed: open })}
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Eyebrow>{l10n.graph}</Eyebrow>
          <span className={styles.count}>{props.count}</span>
        </button>
        <IconButton className={styles.refresh} title={l10n.refresh} data-action="refresh-graph" disabled={props.busy} onClick={props.onRefresh}>
          <RefreshCw size={13} />
        </IconButton>
      </div>
      {open && (
        <div className={styles.body} style={{ height: body }}>
          {props.children}
        </div>
      )}
    </div>
  );
}
