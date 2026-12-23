import { GripVertical, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";

import { lineParts, movedLine, movedPart, partsOff, sameLines, SIDES, type PartLine, type PartPlace, type PartTarget, type Side } from "../../lib/partLayout.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./PartsEditor.module.scss";

/** What a dragged part carries; not a thread's drag, so the thread list's drop zones ignore it. */
const PART_DRAG = "application/x-cs-row-part";
/** What a line dragged by its handle carries. */
const LINE_DRAG = "application/x-cs-row-line";

/** Where a carried or keyed part goes: a place in the layout, or "off" it. */
type Target = PartTarget | "off";

const sameTarget = (a: Target | null, b: Target | null) => JSON.stringify(a) === JSON.stringify(b);

/** The lines that hold a part: what is stored of the ones in the editor. */
const filled = <P extends string>(lines: PartLine<P>[]) => lines.filter((line) => lineParts(line).length > 0);

/** The editor's own words, about whatever it lays out. */
export type PartsEditorWords = {
  /** The editor's spoken name. */
  blueprint: string;
  sides: Record<Side, string>;
  sideOfLine: (side: string, line: number) => string;
  newLine: string;
  addLine: string;
  moveLine: (line: number) => string;
  removeLine: (line: number) => string;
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
 * the same for the part in focus. A line is carried by its handle, and taken
 * off with its parts by its button; an added one is empty, and not stored,
 * until a part is put on it. [onChange] is given the lines after each change
 * to the ones with parts; the [required] part, and so its line, cannot be
 * taken off.
 */
export function PartsEditor<P extends string>(props: {
  lines: PartLine<P>[];
  /** Every part there is, in the order the ones off the layout are listed. */
  parts: readonly P[];
  required: P;
  /** The most lines there can be; as many as are added when not given. */
  maxLines?: number;
  names: Record<P, string>;
  about: Record<P, string>;
  words: PartsEditorWords;
  onChange: (lines: PartLine<P>[]) => void;
}) {
  const { words, names } = props;
  const maxLines = props.maxLines ?? Infinity;
  const rules = { required: props.required, maxLines };
  /** The lines with the empty ones added here, drawn while the rest of them are what is stored. */
  const [draft, setDraft] = useState(props.lines);
  const settled = sameLines(filled(draft), props.lines);
  const lines = settled ? draft : props.lines;
  const off = partsOff(props.parts, lines);
  const [dragged, setDragged] = useState<{ part: P; from: PartPlace | null } | null>(null);
  const [over, setOver] = useState<Target | null>(null);
  /** The line carried by its handle, and the line it would go before. */
  const [carried, setCarried] = useState<{ line: number; before: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** What to focus once the stored layout comes back: a keyed change takes the focus with it. */
  const focusNext = useRef<string | null>(null);

  useEffect(() => {
    if (!settled || !focusNext.current) return;
    root.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = null;
  }, [settled, lines]);

  const change = (next: PartLine<P>[], focus?: string) => {
    focusNext.current = focus ?? null;
    setDraft(next);
    if (!sameLines(filled(next), props.lines)) props.onChange(filled(next));
  };

  const move = (part: P, from: PartPlace | null, to: Target, keepFocus = false) => {
    const next = movedPart(lines, part, from, to === "off" ? null : to, rules);
    // Refused (the required part taken off, a line too many): nothing to store.
    if (next !== lines) change(next, keepFocus ? `[data-part="${part}"]` : undefined);
  };

  const moveLine = (from: number, before: number, keepFocus = false) => {
    // Before itself or the line after it is where it is.
    if (before < 0 || before > lines.length || before === from || before === from + 1) return;
    change(movedLine(lines, from, before), keepFocus ? `[data-line-handle="${before > from ? before - 1 : before}"]` : undefined);
  };

  const holdsRequired = (line: PartLine<P>) => lineParts(line).includes(props.required);
  const removeLine = (at: number) => {
    if (holdsRequired(lines[at]!)) return;
    change(
      lines.filter((_, i) => i !== at),
      `[data-line-handle="${Math.min(at, lines.length - 2)}"]`,
    );
  };

  /** A line of its own for a part, before line [at], while there is room for one and the part is not already alone on a line. */
  const ownLine = (at: number, from: PartPlace | null, side: Side): Target | undefined =>
    lines.length < maxLines && !(from && lineParts(lines[from.line]!).length === 1) ? { newLine: at, side } : undefined;

  /** Where a part from off the layout goes when it is not carried: the first empty line, else the last, at its start side's end. */
  const onto = (): Target => {
    const empty = lines.findIndex((line) => lineParts(line).length === 0);
    const line = empty < 0 ? lines.length - 1 : empty;
    return { line, side: "start", at: lines[line]!.start.length };
  };

  const keyed = (event: KeyboardEvent, part: P, from: PartPlace | null) => {
    const to = ((): Target | undefined => {
      // Off the layout lies under its last line: up puts the part on the layout.
      if (!from) return event.key === "ArrowUp" ? onto() : undefined;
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

  const keyedLine = (event: KeyboardEvent, at: number) => {
    if (event.key === "ArrowUp") moveLine(at, at - 1, true);
    else if (event.key === "ArrowDown") moveLine(at, at + 2, true);
    else if (event.key === "Delete" || event.key === "Backspace") removeLine(at);
    else return;
    event.preventDefault();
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

  /** A carried line goes before the first line whose middle is under the pointer, anywhere over the layout. */
  const hoverLine = (event: DragEvent<HTMLElement>) => {
    if (!carried || !event.dataTransfer.types.includes(LINE_DRAG)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const middles = [...event.currentTarget.querySelectorAll("[data-row-lane]")].map((lane) => {
      const box = lane.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    const under = middles.findIndex((middle) => event.clientY < middle);
    const before = under < 0 ? lines.length : under;
    if (before !== carried.before) setCarried({ line: carried.line, before });
  };
  const dropLine = (event: DragEvent) => {
    if (!carried || !event.dataTransfer.types.includes(LINE_DRAG)) return;
    event.preventDefault();
    moveLine(carried.line, carried.before);
    setCarried(null);
  };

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
      // A part off the layout goes on with a click too.
      onClick={from ? undefined : () => move(part, null, onto(), true)}
    >
      {names[part]}
    </button>
  );

  /**
   * The gap before line [at] (or under the last), which takes a carried part
   * as a line of its own, or marks where a carried line goes. Drawn only
   * while there is something to take, and laid over the space between the
   * lines, so nothing moves under the pointer as a drag begins.
   */
  const gap = (at: number, under = false) => {
    if (carried)
      return carried.before === at && at !== carried.line && at !== carried.line + 1 && <div className={cx(styles.gap, under && styles.under)} data-line-mark={at} data-over />;
    const target = dragged && ownLine(at, dragged.from, "start");
    return (
      target && (
        <div className={cx(styles.gap, under && styles.under)} title={words.newLine} data-row-gap={at} data-over={isOver(target) || undefined} onDragOver={(e) => hover(e, target)} onDrop={drop} />
      )
    );
  };

  /** Dropped on the button that adds a line, a part gets one. */
  const added = dragged ? ownLine(lines.length, dragged.from, "start") : undefined;

  return (
    <div className={styles.editor} ref={root}>
      {/* The layout itself, large: its lines, each with its two sides. */}
      <div className={styles.blueprint} role="group" aria-label={words.blueprint} data-row-blueprint data-dragging={dragged !== null || undefined} onDragOver={hoverLine} onDrop={dropLine}>
        {lines.map((line, i) => (
          <div key={i} className={styles.slot}>
            {gap(i)}
            {i === lines.length - 1 && gap(lines.length, true)}
            <div className={cx(styles.line, holdsRequired(line) && styles.main)} data-row-lane={i} data-dragged={carried?.line === i || undefined}>
              <button
                className={styles.handle}
                draggable
                title={words.moveLine(i + 1)}
                aria-label={words.moveLine(i + 1)}
                data-line-handle={i}
                onDragStart={(e) => {
                  e.dataTransfer.setData(LINE_DRAG, String(i));
                  e.dataTransfer.effectAllowed = "move";
                  // The whole line goes with the pointer, not the handle alone.
                  const lane = e.currentTarget.parentElement!;
                  const box = lane.getBoundingClientRect();
                  e.dataTransfer.setDragImage(lane, e.clientX - box.left, e.clientY - box.top);
                  setCarried({ line: i, before: i });
                }}
                onDragEnd={() => setCarried(null)}
                onKeyDown={(e) => keyedLine(e, i)}
              >
                <GripVertical size={13} />
              </button>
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
              {/* The required part's line stays; its button's place is kept, so the sides line up. */}
              <IconButton
                className={cx(styles.remove, holdsRequired(line) && styles.kept)}
                title={words.removeLine(i + 1)}
                aria-label={words.removeLine(i + 1)}
                data-action="remove-line"
                onClick={() => removeLine(i)}
              >
                <X size={13} />
              </IconButton>
            </div>
          </div>
        ))}
        {lines.length < maxLines && (
          <Button
            variant="quiet"
            className={styles.add}
            data-action="add-line"
            data-over={(added && isOver(added)) || undefined}
            onClick={() => change([...lines, { start: [], end: [] }])}
            onDragOver={(e) => added && hover(e, added)}
            onDrop={drop}
          >
            <Plus size={12} />
            {words.addLine}
          </Button>
        )}
      </div>
      <div className={styles.off} role="group" aria-label={words.off} data-row-off data-over={over === "off" || undefined} onDragOver={(e) => hover(e, "off")} onDrop={drop}>
        <span className={styles.offName}>{words.off}</span>
        {off.length === 0 && <span className={styles.empty}>{words.offEmpty}</span>}
        {off.map((part) => chip(part, null, words.partOff(names[part])))}
      </div>
    </div>
  );
}
