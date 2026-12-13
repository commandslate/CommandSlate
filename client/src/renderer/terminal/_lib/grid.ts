// The terminal's face, and the grid a terminal will have in a box before it
// is drawn there. A shell started at one size and then fitted to another
// redraws its prompt on the resize, which leaves a multi-line prompt (and
// zsh's `%` mark) drawn twice, so a shell is started at the size its view
// will fit to. xterm is loaded only when a grid is measured, so what imports
// the font stack (the store, under Node's tests too) does not load it.

/** The Nerd and Powerline faces, so prompt glyphs draw. */
const NERD_STACK = [
  "CaskaydiaCove Nerd Font",
  "CaskaydiaCove NF",
  "MesloLGM Nerd Font",
  "MesloLGS NF",
  "JetBrainsMono Nerd Font",
  "JetBrainsMono NF",
  "Cascadia Mono",
  "Cascadia Code",
  "Consolas",
  "Menlo",
  "Monaco",
  "monospace",
  "Noto Color Emoji",
  "Segoe UI Emoji",
  "Noto Sans Mono CJK SC",
  "Microsoft YaHei",
  "sans-serif",
];

const quoted = (family: string) => (/^[a-z-]+$/.test(family) ? family : JSON.stringify(family));

/** The font families: the chosen font, then Cascadia Code NF, then the Nerd stack. */
export const fontStack = (family: string) => [family.trim(), "Cascadia Code NF", ...NERD_STACK].filter(Boolean).map(quoted).join(", ");

export const LINE_HEIGHT = 1.2;

/** Rows a terminal keeps above the screen; the fit leaves room for its scrollbar when there are any. */
export const SCROLLBACK = 10_000;

export type Grid = { cols: number; rows: number };

/**
 * The grid a terminal in [family] at [size] fits to in a [width] by [height]
 * box, as xterm itself works it out: a hidden terminal is laid out in a box
 * that size, fitted, and thrown away. Null when the box has no room.
 */
export async function gridIn(width: number, height: number, family: string, size: number): Promise<Grid | null> {
  if (width < 1 || height < 1) return null;
  const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
  const box = document.createElement("div");
  Object.assign(box.style, { position: "fixed", left: "-10000px", top: "0", width: `${width}px`, height: `${height}px`, visibility: "hidden" });
  document.body.append(box);
  const terminal = new Terminal({ fontFamily: fontStack(family), fontSize: size, lineHeight: LINE_HEIGHT, scrollback: SCROLLBACK });
  const fitter = new FitAddon();
  try {
    terminal.loadAddon(fitter);
    terminal.open(box);
    return fitter.proposeDimensions() ?? null;
  } catch {
    return null;
  } finally {
    terminal.dispose();
    box.remove();
  }
}
