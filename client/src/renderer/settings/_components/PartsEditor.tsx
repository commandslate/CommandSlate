import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";

import { lineParts, movedPart, partsOff, SIDES, type PartLine, type PartPlace, type PartTarget, type Side } from "../../lib/partLayout.ts";
import { cx } from "../../ui/cx.ts";
import styles from "./PartsEditor.module.scss";

/** What a dragged part carries; not a thread's drag, so the thread list's drop zones ignore it. */
const PART_DRAG = "application/x-cs-row-part";

/** Where a carried or keyed part goes: a place in the layout, or "off" it. */
type Target = PartTarget | "off";

const sameTarget = (a: Target | null, b: Target | null) => JSON.stringify(a) === JSON.stringify(b);

/** The editor's own words, about whatever it lays out. */
export type PartsEditorWords = {
  /** The editor's spoken name. */
  blueprint: string;
  sides: Record<Side, string>;
  sideOfLine: (side: string, line: number) => string;
  newLine: string;
  off: string;
  offEmpty: string;
  /** A part's spoken name in its place; [side] is one of `sides`. */
  partPlace: (name: string, line: number, side: string, at: number, of: number) => string;
  partOff: (name: string) => string;
};

/**
 * A layout drawn large as its own editor (lib/partLayout.ts). Each line has
 * a start side and an end side; a part is carried onto a side, between two
 * lines to make a line of its own, or off the layout, and the arrow keys do
 * the same for the part in focus. [onChange] is given the lines after each
 * move that changed them; the [required] part cannot be taken off.
 */
export function PartsEditor<P extends string>(props: {
  lines: PartLine<P>[];
  /** Every part there is, in the order the ones off the layout are listed. */
  parts: readonly P[];
  required: P;
  maxLines: number;
  names: Record<P, string>;
  about: Record<P, string>;
  words: PartsEditorWords;
  onChange: (lines: PartLine<P>[]) => void;
}) {
  const { lines, words, names } = props;
  const rules = { required: props.required, maxLines: props.maxLines };
  const off = partsOff(props.parts, lines);
  const [dragged, setDragged] = useState<{ part: P; from: PartPlace | null } | null>(null);
  const [over, setOver] = useState<Target | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** The part to focus once the stored layout comes back: a keyed move takes the focus with it. */
  const focusNext = useRef<P | null>(null);

  useEffect(() => {
    const part = focusNext.current;
    if (!part) return;
    focusNext.current = null;
    root.current?.querySelector<HTMLElement>(`[data-part="${part}"]`)?.focus();
  }, [lines]);

  const move = (part: P, from: PartPlace | null, to: Target, keepFocus = false) => {
    const next = movedPart(lines, part, from, to === "off" ? null : to, rules);
    // Refused (the required part taken off, a line too many): nothing to store.
    if (next === lines) return;
    if (keepFocus) focusNext.current = part;
    props.onChange(next);
  };

  /** A line of its own for a part, before line [at], while there is room for one and the part is not already alone on a line. */
  const ownLine = (at: number, from: PartPlace | null, side: Side): Target | undefined =>
    lines.length < props.maxLines && !(from && lineParts(lines[from.line]!).length === 1) ? { newLine: at, side } : undefined;

  const keyed = (event: KeyboardEvent, part: P, from: PartPlace | null) => {
    const to = ((): Target | undefined => {
      // Off the layout lies under its last line: up puts the part on that line.
      if (!from) return event.key === "ArrowUp" ? { line: lines.length - 1, side: "start", at: lines.at(-1)!.start.length } : undefined;
      const line = lines[from.line]!;
      switch (event.key) {
        case "ArrowLeft":
          if (from.at > 0) return { ...from, at: from.at - 1 };
          return from.side === "end" ? { line: from.line, side: "start", at: line.start.length } : undefined;
        case "ArrowRight":
          if (from.at < line[from.side].length - 1) return { ...from, at: from.at + 2 };
          return from.side === "start" ? { line: from.line, side: "end", at: 0 } : undefined;
        case "ArrowUp":
          return from.line > 0 ? { line: from.line - 1, side: from.side, at: lines[from.line - 1]![from.side].length } : ownLine(0, from, from.side);
        case "ArrowDown":
          return from.line < lines.length - 1 ? { line: from.line + 1, side: from.side, at: lines[from.line + 1]![from.side].length } : ownLine(lines.length, from, from.side);
        case "Delete":
        case "Backspace":
          return "off";
        default:
          return undefined;
      }
    })();
    if (to === undefined) return;
    event.preventDefault();
    move(part, from, to, true);
  };

  const carries = (event: DragEvent) => event.dataTransfer.types.includes(PART_DRAG);
  const hover = (event: DragEvent, target: Target) => {
    if (!carries(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setOver((was) => (sameTarget(was, target) ? was : target));
  };
  const drop = (event: DragEvent) => {
    if (!carries(event) || !dragged || !over) return;
    event.preventDefault();
    event.stopPropagation();
    move(dragged.part, dragged.from, over);
    setDragged(null);
    setOver(null);
  };
  const isOver = (target: Target) => sameTarget(over, target);

  const chip = (part: P, from: PartPlace | null, spoken: string) => (
    <button
      key={part}
      className={cx(styles.chip, part === props.required && styles.requiredChip)}
      draggable
      aria-label={spoken}
      title={props.about[part]}
      data-part={part}
      data-drop={(from !== null && isOver(from)) || undefined}
      data-dragged={dragged?.part === part || undefined}
      onDragStart={(e) => {
        e.dataTransfer.setData(PART_DRAG, part);
        e.dataTransfer.effectAllowed = "move";
        setDragged({ part, from });
      }}
      onDragEnd={() => (setDragged(null), setOver(null))}
      onDragOver={
        from
          ? (e) => {
              // Over a chip's first half the part goes before it, over its second half after.
              const box = e.currentTarget.getBoundingClientRect();
              hover(e, { ...from, at: e.clientX < box.left + box.width / 2 ? from.at : from.at + 1 });
            }
          : undefined
      }
      onKeyDown={(e) => keyed(e, part, from)}
      // A part off the layout goes on with a click too: at the start side's end on the last line.
      onClick={from ? undefined : () => move(part, null, { line: lines.length - 1, side: "start", at: lines.at(-1)!.start.length }, true)}
    >
      {names[part]}
    </button>
  );

  /**
   * The gap before line [at] (or under the last), which takes a carried part
   * as a line of its own. Drawn only while one is carried that there is room
   * for, and laid over the space between the lines, so nothing moves under
   * the pointer as a drag begins.
   */
  const gap = (at: number, under = false) => {
    const target = dragged && ownLine(at, dragged.from, "start");
    return (
      target && (
        <div className={cx(styles.gap, under && styles.under)} title={words.newLine} data-row-gap={at} data-over={isOver(target) || undefined} onDragOver={(e) => hover(e, target)} onDrop={drop} />
      )
    );
  };

  return (
    <div className={styles.editor} ref={root}>
      {/* The layout itself, large: its lines, each with its two sides. */}
      <div className={styles.blueprint} role="group" aria-label={words.blueprint} data-row-blueprint data-dragging={dragged !== null || undefined}>
        {lines.map((line, i) => (
          <div key={i} className={styles.slot}>
            {gap(i)}
            {i === lines.length - 1 && gap(lines.length, true)}
            <div className={cx(styles.line, lineParts(line).includes(props.required) && styles.main)} data-row-lane={i}>
              {SIDES.map((side) => {
                const end: PartPlace = { line: i, side, at: line[side].length };
                return (
                  <div
                    key={side}
                    className={styles.side}
                    role="group"
                    aria-label={words.sideOfLine(words.sides[side], i + 1)}
                    data-row-side={side}
                    data-over={(over !== null && over !== "off" && "line" in over && over.line === i && over.side === side) || undefined}
                    data-drop-end={(line[side].length > 0 && isOver(end)) || undefined}
                    // Over the side itself, clear of its chips, the part goes at its end.
                    onDragOver={(e) => hover(e, end)}
                    onDrop={drop}
                  >
                    {line[side].length === 0 && <span className={styles.empty}>{words.sides[side]}</span>}
                    {line[side].map((part, at) => chip(part, { line: i, side, at }, words.partPlace(names[part], i + 1, words.sides[side], at + 1, line[side].length)))}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className={styles.off} role="group" aria-label={words.off} data-row-off data-over={over === "off" || undefined} onDragOver={(e) => hover(e, "off")} onDrop={drop}>
        <span className={styles.offName}>{words.off}</span>
        {off.length === 0 && <span className={styles.empty}>{words.offEmpty}</span>}
        {off.map((part) => chip(part, null, words.partOff(names[part])))}
      </div>
    </div>
  );
}
