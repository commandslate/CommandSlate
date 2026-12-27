import type { PhoneTermKey } from "../../shared/phone.ts";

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

const KEYS: Record<string, string> = { enter: "\r", tab: "\t", "shift-tab": "\x1b[Z", esc: "\x1b", up: "\x1b[A", down: "\x1b[B", left: "\x1b[D", right: "\x1b[C", home: "\x1b[H", end: "\x1b[F", pgup: "\x1b[5~", pgdn: "\x1b[6~", backspace: "\x7f", delete: "\x1b[3~" };

/** A key a phone sends by name, as a terminal reads it; Ctrl with a letter is that letter's control code. */
export const keyBytes = (key: PhoneTermKey): string => KEYS[key] ?? String.fromCharCode(key.charCodeAt(key.length - 1) - 96);

/** The shell a terminal opens with on this computer, as the window's own terminals do. */
export const localShell = (): string => (process.platform === "win32" ? (process.env.COMSPEC ?? "cmd.exe") : `${process.env.SHELL ?? "/bin/sh"} -l`);

/** A terminal asking where its cursor is, which a shell on Windows waits on before it starts. */
export const CURSOR_ASK = "\x1b[6n";
export const CURSOR_ANSWER = "\x1b[1;1R";
