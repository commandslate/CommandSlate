// Key chords such as "ctrl+a" or "shift+Tab" as CDP key events.

export type KeyChord = {
  key: string;
  code: string;
  keyCode: number;
  /** CDP's bitmask: Alt 1, Ctrl 2, Meta 4, Shift 8. */
  modifiers: number;
  text?: string;
  /** Chromium editing commands for shortcuts, which CDP does not derive. */
  commands: string[];
};

export const keyDown = (c: KeyChord): Record<string, unknown> => ({
  type: c.text === undefined ? "rawKeyDown" : "keyDown",
  key: c.key,
  code: c.code,
  windowsVirtualKeyCode: c.keyCode,
  nativeVirtualKeyCode: c.keyCode,
  modifiers: c.modifiers,
  ...(c.text !== undefined && { text: c.text, unmodifiedText: c.text }),
  ...(c.commands.length > 0 && { commands: c.commands }),
});

export const keyUp = (c: KeyChord): Record<string, unknown> => ({
  type: "keyUp",
  key: c.key,
  code: c.code,
  windowsVirtualKeyCode: c.keyCode,
  nativeVirtualKeyCode: c.keyCode,
  modifiers: c.modifiers,
});

const NAMED: Record<string, [code: string, keyCode: number, text: string | undefined]> = {
  Enter: ["Enter", 13, "\r"],
  Tab: ["Tab", 9, undefined],
  Escape: ["Escape", 27, undefined],
  Backspace: ["Backspace", 8, undefined],
  Delete: ["Delete", 46, undefined],
  ArrowUp: ["ArrowUp", 38, undefined],
  ArrowDown: ["ArrowDown", 40, undefined],
  ArrowLeft: ["ArrowLeft", 37, undefined],
  ArrowRight: ["ArrowRight", 39, undefined],
  Home: ["Home", 36, undefined],
  End: ["End", 35, undefined],
  PageUp: ["PageUp", 33, undefined],
  PageDown: ["PageDown", 34, undefined],
  Insert: ["Insert", 45, undefined],
  " ": ["Space", 32, " "],
};

const ALIASES: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  escape: "Escape",
  esc: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  up: "ArrowUp",
  arrowup: "ArrowUp",
  down: "ArrowDown",
  arrowdown: "ArrowDown",
  left: "ArrowLeft",
  arrowleft: "ArrowLeft",
  right: "ArrowRight",
  arrowright: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  insert: "Insert",
  space: " ",
};

const CTRL_COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", x: "cut", v: "paste", z: "undo", y: "redo" };

/** Reads "Enter", "ctrl+a", "shift+Tab", "F5", "a"; null for anything else. */
export function parseKeyChord(chord: string): KeyChord | null {
  let parts = chord.split("+").map((s) => s.trim());
  // "ctrl++": the last key is a plus.
  if (chord.endsWith("++")) {
    parts = parts.filter((s) => s.length > 0);
    parts.push("+");
  }
  if (parts.length === 0 || parts.some((s) => s.length === 0)) {
    return chord === " " ? parseKeyChord("space") : null;
  }
  let modifiers = 0;
  for (const m of parts.slice(0, -1)) {
    switch (m.toLowerCase()) {
      case "alt":
      case "option":
        modifiers |= 1;
        break;
      case "ctrl":
      case "control":
        modifiers |= 2;
        break;
      case "meta":
      case "cmd":
      case "command":
      case "win":
        modifiers |= 4;
        break;
      case "shift":
        modifiers |= 8;
        break;
      default:
        return null;
    }
  }
  const shift = (modifiers & 8) !== 0;
  const typing = (modifiers & (1 | 2 | 4)) === 0;
  let name = parts[parts.length - 1]!;
  name = ALIASES[name.toLowerCase()] ?? name;

  const named = NAMED[name];
  if (named) {
    return { key: name, code: named[0], keyCode: named[1], modifiers, text: typing ? named[2] : undefined, commands: [] };
  }
  const fn = /^[fF](\d{1,2})$/.exec(name);
  if (fn) {
    const n = Number(fn[1]);
    if (n < 1 || n > 12) return null;
    return { key: `F${n}`, code: `F${n}`, keyCode: 111 + n, modifiers, commands: [] };
  }
  if ([...name].length !== 1) return null;
  const lower = name.toLowerCase();
  const upper = name.toUpperCase();
  const c = lower.charCodeAt(0);
  let code = "";
  let keyCode = 0;
  if (c >= 0x61 && c <= 0x7a) {
    code = `Key${upper}`;
    keyCode = upper.charCodeAt(0);
  } else if (c >= 0x30 && c <= 0x39) {
    code = `Digit${name}`;
    keyCode = c;
  }
  const key = shift ? upper : name;
  const command = modifiers === 2 ? CTRL_COMMANDS[lower] : undefined;
  return { key, code, keyCode, modifiers, text: typing ? key : undefined, commands: command ? [command] : [] };
}

/** One typed character as a chord, for typing key by key; a newline is Enter. */
export function chordForChar(char: string): KeyChord | null {
  if (char === "\r") return null;
  if (char === "\n") return parseKeyChord("Enter");
  return parseKeyChord(char === " " ? "space" : char) ?? { key: char, code: "", keyCode: 0, modifiers: 0, text: char, commands: [] };
}

/** CDP's modifier bitmask from ["shift", "ctrl", ...]. */
export function modifierMask(value: unknown): number {
  if (!Array.isArray(value)) return 0;
  let mask = 0;
  for (const m of value) {
    switch (String(m).toLowerCase()) {
      case "alt":
        mask |= 1;
        break;
      case "ctrl":
      case "control":
        mask |= 2;
        break;
      case "meta":
      case "cmd":
        mask |= 4;
        break;
      case "shift":
        mask |= 8;
        break;
    }
  }
  return mask;
}
