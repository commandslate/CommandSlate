// A terminal's output as a phone reads it: plain lines. The engine sends a
// PTY's raw bytes; a phone has no terminal emulator, so colours and cursor
// moves are dropped, and a line a program redraws in place (a progress bar)
// keeps its last drawing.

/** The most lines kept for one terminal, and the longest one. */
export const MAX_LINES = 400;
const MAX_LINE = 2000;

// CSI, OSC (ended by BEL or ST), and the two-character escapes.
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\x1b[()][0-9A-Za-z]/g;

const WHOLE = new RegExp(`^(?:${ESCAPES.source})`);

export class Screen {
  private done: string[] = [];
  private line = "";
  /** Where the next character lands in the open line. */
  private at = 0;
  /** An escape cut in two by the end of a chunk. */
  private held = "";

  write(bytes: Buffer | string): void {
    let text = this.held + (typeof bytes === "string" ? bytes : bytes.toString("utf8"));
    this.held = "";
    // An escape still open at the end waits for the rest of it.
    const open = text.lastIndexOf("\x1b");
    if (open >= 0 && text.length - open < 64 && !WHOLE.test(text.slice(open))) {
      this.held = text.slice(open);
      text = text.slice(0, open);
    }
    for (const char of text.replace(ESCAPES, "")) {
      if (char === "\n") {
        this.done.push(this.line);
        if (this.done.length > MAX_LINES) this.done.splice(0, this.done.length - MAX_LINES);
        this.line = "";
        this.at = 0;
      } else if (char === "\r") this.at = 0;
      else if (char === "\b") this.at = Math.max(0, this.at - 1);
      else if (char === "\t") this.put(" ".repeat(8 - (this.at % 8)));
      else if (char >= " ") this.put(char);
    }
  }

  private put(chars: string): void {
    if (this.at >= MAX_LINE) return;
    this.line = (this.line.slice(0, this.at) + chars + this.line.slice(this.at + chars.length)).slice(0, MAX_LINE);
    this.at += chars.length;
  }

  text(): string {
    return [...this.done, this.line].join("\n");
  }
}

/** The keys a phone sends by name, as a terminal reads them. */
export const KEYS: Record<string, string> = { enter: "\r", tab: "\t", esc: "\x1b", up: "\x1b[A", down: "\x1b[B", left: "\x1b[D", right: "\x1b[C", "ctrl-c": "\x03", "ctrl-d": "\x04", "ctrl-z": "\x1a", "ctrl-l": "\x0c" };
