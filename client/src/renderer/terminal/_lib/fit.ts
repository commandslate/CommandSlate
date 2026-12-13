// Fitting a terminal to its box so that what is on screen stays on screen.
//
// xterm ties a change of height to the cursor: shrinking, it deletes every
// line under the cursor before it scrolls any into the scrollback; growing, it
// brings scrollback back only when the cursor is on the last line, and
// otherwise adds blank lines at the foot. A shell's prompt is on the last
// line, so a shell resizes well. An app drawn inline with lines under its
// cursor (an agent CLI's input box with a status line below it) does not:
// each shrink scrolls its history away, each grow leaves blank rows under it
// instead of bringing the history back, and so dragging the panel down and up
// walks the app to the top of the screen and what was above it out of view.
//
// Here the last line with something on it is the anchor instead, as in a
// native terminal: shrinking removes only blank lines at the foot and scrolls
// the rest, growing brings the scrollback back whenever the screen is full to
// its last line. xterm's own resize does the work; it is only told a cursor
// row that makes it choose so, and the cursor is put back after.
import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";

/** The part of xterm's own buffer this reads and sets: its cursor row, and how the screen sits over the scrollback. */
type Inner = { y: number; ybase: number; lines: { length: number } };

/**
 * The normal buffer as xterm holds it, or null when it is not as this file
 * expects, and xterm's own resize is left alone. It is the normal buffer
 * whichever is shown: xterm resizes it under a full-screen app too, and
 * what was on screen before the app has to be there when it leaves.
 */
function innerOf(terminal: Terminal): Inner | null {
  const shown = terminal.buffer.normal;
  const inner = (terminal as unknown as { _core?: { _bufferService?: { buffers?: { normal?: Partial<Inner> } } } })._core?._bufferService?.buffers?.normal;
  if (!inner || typeof inner.y !== "number" || typeof inner.ybase !== "number" || typeof inner.lines?.length !== "number") return null;
  // The same buffer the public API reads, and a screen with every row in it.
  if (inner.y !== shown.cursorY || inner.ybase !== shown.baseY || inner.lines.length !== shown.length) return null;
  if (inner.lines.length !== inner.ybase + terminal.rows) return null;
  return inner as Inner;
}

/** How many lines under the cursor, counted up from the foot of the screen, have nothing on them. */
function blankAtFoot(terminal: Terminal, under: number): number {
  const shown = terminal.buffer.normal;
  let blank = 0;
  while (blank < under && shown.getLine(shown.length - 1 - blank)?.translateToString(true) === "") blank += 1;
  return blank;
}

/**
 * Gives the terminal [rows] at the width it has, keeping the foot of what it
 * shows in view. The alternate screen itself is left to xterm, as an app
 * there owns every row and draws them again; the normal screen under it is
 * kept as it is when shown.
 */
export function resizeRows(terminal: Terminal, rows: number): void {
  const before = terminal.rows;
  const inner = rows === before ? null : innerOf(terminal);
  if (!inner) return terminal.resize(terminal.cols, rows);
  const y = inner.y;
  const under = before - 1 - y;
  const blank = blankAtFoot(terminal, under);
  if (rows > before) {
    // Blank at the foot, or the cursor there: xterm already does what is wanted.
    const back = blank === 0 && under > 0 ? Math.min(rows - before, inner.ybase) : 0;
    if (back > 0) inner.y = before - 1;
    terminal.resize(terminal.cols, rows);
    if (back > 0) inner.y = y + back;
    return;
  }
  // The lines under the cursor that stay: those with something on them, as far as the new screen has room under the cursor's own row.
  const kept = Math.min(under - blank, rows - 1);
  if (kept === 0) return terminal.resize(terminal.cols, rows);
  const scrolled = before - rows - Math.min(before - rows, under - kept);
  inner.y = y + kept;
  terminal.resize(terminal.cols, rows);
  inner.y = y - scrolled;
}

/** Fits the terminal to its box: the height first, by [resizeRows], then the width as xterm does it. */
export function fitToBox(terminal: Terminal, fitter: FitAddon): void {
  const grid = fitter.proposeDimensions();
  if (!grid || Number.isNaN(grid.cols) || Number.isNaN(grid.rows)) return;
  if (grid.rows !== terminal.rows) resizeRows(terminal, grid.rows);
  fitter.fit();
}
