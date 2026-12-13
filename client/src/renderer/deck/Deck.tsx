// The deck: the panel beside the chat that holds the Explorer, Source
// Control, Turn diffs, the Browser and a Terminal. Its groups split side by
// side or stacked, so several surfaces can be seen at once; a tab dragged
// onto a group's edge, or the deck's own, makes a new one.
import { Fragment, useRef, useState } from "react";

import { l10n } from "../l10n.ts";
import { deckHasPanel, dropSurfaceOnEdge, resizeDeckSplit, useStore } from "../store.ts";
import { cx } from "../ui/cx.ts";
import { Panel } from "../ui/Panel.tsx";
import { SplitSeam } from "../ui/Splitter.tsx";
import { corner, onTopEdge, weights, type Edge, type Node, type Split } from "./_lib/layout.ts";
import { DeckEmpty } from "./_components/DeckEmpty.tsx";
import { DeckGroup } from "./_components/DeckGroup.tsx";
import { draggedSurface, DRAGGED_SURFACE } from "./_components/DeckTab.tsx";
import styles from "./Deck.module.scss";

const EDGE_LABEL: Record<Edge, string> = {
  left: l10n.deckEdgeLeft,
  right: l10n.deckEdgeRight,
  top: l10n.deckEdgeTop,
  bottom: l10n.deckEdgeBottom,
};

/** The least a part of a split may be dragged down to, in px. */
const LEAST_PART = 120;

/** A node of the layout: a group, or a split of them. [path] is the child indexes from the root that reach it. */
function Tree(props: { node: Node; root: Node; corner: string | undefined; path: number[] }) {
  const { node } = props;
  // A group on the deck's top edge is the window's title bar there, split or not.
  if (node.kind === "group") return <DeckGroup group={node} corner={node.id === props.corner} topEdge={onTopEdge(props.path, props.root)} />;
  return <SplitView split={node} root={props.root} corner={props.corner} path={props.path} />;
}

/**
 * A split's parts side by side or stacked, each its share of the room, with a
 * seam between each two: a drag moves room from one to the other, drawn as
 * it goes and kept when it ends; a double click shares the room evenly again.
 */
function SplitView(props: { split: Split; root: Node; corner: string | undefined; path: number[] }) {
  const { split } = props;
  const box = useRef<HTMLDivElement>(null);
  // The shares while a seam is held; kept in the layout only when it is let go.
  const [live, setLive] = useState<number[] | null>(null);
  const drag = useRef<{ start: number[]; perPx: number; now?: number[] } | null>(null);
  const shares = live ?? weights(split);
  const axis = split.across ? "x" : "y";
  return (
    <div ref={box} className={cx(styles.split, split.across ? styles.across : styles.down)}>
      {split.children.map((child, i) => (
        // Keyed by a group inside it, so a part keeps its surfaces mounted when one beside it goes.
        <Fragment key={child.kind === "group" ? child.id : firstId(child)}>
          {i > 0 && (
            <SplitSeam
              axis={axis}
              label={split.across ? l10n.deckResizeColumns : l10n.deckResizeRows}
              onStart={() => {
                const room = box.current ? (split.across ? box.current.clientWidth : box.current.clientHeight) : 0;
                const start = weights(split);
                const total = start.reduce((a, b) => a + b, 0);
                drag.current = room > 0 ? { start, perPx: total / room } : null;
              }}
              onDrag={(moved) => {
                const held = drag.current;
                if (!held) return;
                const least = LEAST_PART * held.perPx;
                const pair = held.start[i - 1]! + held.start[i]!;
                const before = Math.max(least, Math.min(pair - least, held.start[i - 1]! + moved * held.perPx));
                held.now = held.start.map((w, j) => (j === i - 1 ? before : j === i ? pair - before : w));
                setLive(held.now);
              }}
              onEnd={() => {
                const moved = drag.current?.now;
                drag.current = null;
                if (moved) resizeDeckSplit(props.path, moved);
                setLive(null);
              }}
              onReset={() => resizeDeckSplit(props.path, null)}
            />
          )}
          <div className={styles.part} style={{ flexGrow: shares[i] }}>
            <Tree node={child} root={props.root} corner={props.corner} path={[...props.path, i]} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

const firstId = (node: Node): string => (node.kind === "group" ? node.id : firstId(node.children[0]!));

/** A band along one of the deck's edges while a tab is dragged: dropped there, it opens a column or row along the whole deck. */
function EdgeBand(props: { edge: Edge }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={cx(styles.band, styles[props.edge])}
      data-edge={props.edge}
      data-over={over || undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAGGED_SURFACE)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const surface = draggedSurface(e);
        if (surface) dropSurfaceOnEdge(surface, props.edge);
      }}
    >
      {over && <span className={styles.bandLabel}>{EDGE_LABEL[props.edge]}</span>}
    </div>
  );
}

export function Deck() {
  const layout = useStore((s) => s.deck);
  const dragging = useStore((s) => s.deckDragging);
  const panel = useStore(deckHasPanel);
  if (!panel) return null;
  // Every tab closed, a thread's deck stays open on what it can open.
  if (!layout)
    return (
      <Panel as="aside" className={styles.deck}>
        <DeckEmpty />
      </Panel>
    );
  return (
    <Panel as="aside" className={styles.deck}>
      <Tree node={layout} root={layout} corner={corner(layout)?.id} path={[]} />
      {dragging && (["left", "right", "top", "bottom"] as const).map((edge) => <EdgeBand key={edge} edge={edge} />)}
    </Panel>
  );
}
