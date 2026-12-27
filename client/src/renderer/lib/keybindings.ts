// Every rebindable shortcut. The overrides live in settings.json under
// `keyBindings` as `{actionId: chord}`, a chord in its machine form
// (`ctrl+shift+e`, `meta+k`, `f12`).
import { useEffect, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";

import { BROWSER_TAB, forWorkspace, getState, setKeyCapturing, togglePalette, useStore } from "../store.ts";
import { useObject } from "./settings.ts";

type AnyKeyEvent = KeyboardEvent | ReactKeyboardEvent;

type KeyGroup = "board" | "chat" | "editor" | "git" | "markdown" | "voice";

export const KEY_GROUPS: KeyGroup[] = ["board", "chat", "editor", "git", "markdown", "voice"];

export type KeyAction =
  | "commandPalette"
  | "quickSearch"
  | "toggleSourceControl"
  | "toggleExplorer"
  | "toggleTurnDiffs"
  | "toggleBrowser"
  | "toggleDeckTerminal"
  | "showProjects"
  | "closeTab"
  | "findInChat"
  | "citeSelection"
  | "captureScreenshot"
  | "themePicker"
  | "editLatestQueued"
  | "steerOldestQueued"
  | "stashPrompt"
  | "saveFile"
  | "commit"
  | "markdownBold"
  | "markdownItalic"
  | "dictate";

/**
 * An action's group and default; `primary` is Cmd on macOS and Ctrl elsewhere.
 * `mouse` lets a mouse button (middle, back, forward) stand in for the key.
 */
const ACTIONS: Record<KeyAction, { group: KeyGroup; key: string; primary?: boolean; shift?: boolean; alt?: boolean; mouse?: boolean }> = {
  commandPalette: { group: "board", key: "k", primary: true },
  // Not bare Shift+Space: that is typed mid-sentence.
  quickSearch: { group: "board", key: "space", primary: true, shift: true },
  toggleSourceControl: { group: "board", key: "g", primary: true, shift: true },
  toggleExplorer: { group: "board", key: "e", primary: true, shift: true },
  toggleTurnDiffs: { group: "board", key: "d", primary: true, shift: true },
  toggleBrowser: { group: "board", key: "b", primary: true, shift: true },
  // Off macOS a focused terminal keeps Ctrl+J (`useMenuChords`).
  toggleDeckTerminal: { group: "board", key: "j", primary: true },
  showProjects: { group: "board", key: "p", primary: true },
  closeTab: { group: "board", key: "w", primary: true },
  // Shares its default with the editor's Find, which only answers while the editor has focus.
  findInChat: { group: "board", key: "f", primary: true },
  // The quote key. Not Shift+C: off macOS a terminal copies with Ctrl+Shift+C.
  citeSelection: { group: "board", key: "'", primary: true, shift: true },
  // Not Cmd+Shift+3/4/5: those are macOS's own.
  captureScreenshot: { group: "board", key: "2", primary: true, shift: true },
  // Opens the cover stack; the arrows then flip through the themes.
  themePicker: { group: "board", key: "t", primary: true, shift: true },
  // Both answer in the composer, and only while the queue has a message for them.
  editLatestQueued: { group: "chat", key: "arrowup", alt: true },
  steerOldestQueued: { group: "chat", key: "enter", primary: true, shift: true },
  // Shares its default with Save file, which only answers in the Explorer's editor.
  stashPrompt: { group: "chat", key: "s", primary: true },
  saveFile: { group: "editor", key: "s", primary: true },
  commit: { group: "git", key: "enter", primary: true },
  markdownBold: { group: "markdown", key: "b", primary: true },
  markdownItalic: { group: "markdown", key: "i", primary: true },
  // Starts a take in the focused field's mic, and stops it. Cmd+M is macOS's Minimize.
  dictate: { group: "voice", key: "m", primary: true, shift: true, mouse: true },
};

/** Whether [action] may be bound to a mouse button. */
export const allowsMouse = (action: KeyAction) => ACTIONS[action].mouse === true;

/**
 * The mouse buttons a binding may use, by `MouseEvent.button`: middle, back,
 * forward. Left and right never: they would stop clicking working.
 */
const MOUSE_BUTTONS: Record<number, string> = { 1: "mouse3", 3: "mouse4", 4: "mouse5" };

export const isMouseKey = (key: string) => Object.values(MOUSE_BUTTONS).includes(key);

export const KEY_ACTIONS = Object.keys(ACTIONS) as KeyAction[];

export const groupOf = (action: KeyAction) => ACTIONS[action].group;

/** The deck tabs a chord shows or hides, each with its action, as the deck's empty state lists them. */
export const SURFACE_KEYS: Partial<Record<string, KeyAction>> = {
  files: "toggleExplorer",
  git: "toggleSourceControl",
  turns: "toggleTurnDiffs",
  browser: "toggleBrowser",
  terminal: "toggleDeckTerminal",
};

/** One non-modifier key, as its token, plus the modifiers held with it. */
export type Chord = { key: string; control: boolean; shift: boolean; alt: boolean; meta: boolean };

export const sameChord = (a: Chord, b: Chord) => a.key === b.key && a.control === b.control && a.shift === b.shift && a.alt === b.alt && a.meta === b.meta;

export function defaultChord(action: KeyAction, mac: boolean): Chord {
  const { key, primary = false, shift = false, alt = false } = ACTIONS[action];
  return { key, control: primary && !mac, meta: primary && mac, shift, alt };
}

/** The composer's modifier with Enter, as a person reads it: Cmd+Enter on a Mac, Ctrl+Enter elsewhere. Either key answers on both. */
export const modifiedEnterLabel = (platform: string | undefined) =>
  chordLabel({ key: "enter", control: platform !== "darwin", meta: platform === "darwin", shift: false, alt: false }, platform);

/** The machine form, stable across platforms: `ctrl+shift+e`, `f12`. */
function serialize(chord: Chord): string {
  const parts: string[] = [];
  if (chord.control) parts.push("ctrl");
  if (chord.alt) parts.push("alt");
  if (chord.shift) parts.push("shift");
  if (chord.meta) parts.push("meta");
  parts.push(chord.key);
  return parts.join("+");
}

/** The inverse of `serialize`; null for anything malformed. */
export function parse(text: string): Chord | null {
  const parts = text.trim().toLowerCase().split("+");
  const chord: Chord = { key: "", control: false, shift: false, alt: false, meta: false };
  for (const [index, part] of parts.entries()) {
    if (part === "ctrl" || part === "control") chord.control = true;
    else if (part === "shift") chord.shift = true;
    else if (part === "alt" || part === "option") chord.alt = true;
    else if (part === "meta" || part === "cmd" || part === "win" || part === "super") chord.meta = true;
    else if (index === parts.length - 1 && part) chord.key = part;
    else return null;
  }
  return chord.key ? chord : null;
}

/** The overrides read out of settings: unknown ids, bad chords and ones equal to the default are dropped. */
function overridesOf(stored: Record<string, unknown> | null, mac: boolean): Partial<Record<KeyAction, Chord>> {
  const out: Partial<Record<KeyAction, Chord>> = {};
  for (const [id, value] of Object.entries(stored ?? {})) {
    if (!(id in ACTIONS) || typeof value !== "string") continue;
    const chord = parse(value);
    // A mouse button only where the action takes one.
    if (chord && isMouseKey(chord.key) && !allowsMouse(id as KeyAction)) continue;
    if (chord && !sameChord(chord, defaultChord(id as KeyAction, mac))) out[id as KeyAction] = chord;
  }
  return out;
}

/** Every action's live chord, its override or else its default. */
export type Bindings = { chords: Record<KeyAction, Chord>; overridden: Set<KeyAction> };

export function bindingsOf(stored: Record<string, unknown> | null, mac: boolean): Bindings {
  const overrides = overridesOf(stored, mac);
  const chords = Object.fromEntries(KEY_ACTIONS.map((action) => [action, overrides[action] ?? defaultChord(action, mac)])) as Record<KeyAction, Chord>;
  return { chords, overridden: new Set(Object.keys(overrides) as KeyAction[]) };
}

const isMac = () => getState().machine?.platform === "darwin";

export function useBindings(): Bindings {
  const stored = useObject("keyBindings");
  const mac = useStore((s) => s.machine?.platform === "darwin");
  return bindingsOf(stored, mac);
}

/** The bindings now, for a handler outside React's render. */
function currentBindings(): Bindings {
  const stored = getState().settings.keyBindings;
  return bindingsOf(stored && typeof stored === "object" ? (stored as Record<string, unknown>) : null, isMac());
}

/** The persisted form after setting `action` to `chord`; null restores its default. Preserves plugin shortcut overrides when [stored] is given. */
export function withBinding(bindings: Bindings, action: KeyAction, chord: Chord | null, mac: boolean, stored?: Record<string, unknown> | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, value] of Object.entries(stored ?? {})) {
    if (id.startsWith("plugin:") && typeof value === "string") out[id] = value;
  }
  for (const each of bindings.overridden) if (each !== action) out[each] = serialize(bindings.chords[each]);
  if (chord && !sameChord(chord, defaultChord(action, mac))) out[action] = serialize(chord);
  return out;
}

/** Stable `keyBindings` settings key for an installed plugin's contributed hotkey. */
export const pluginKeyId = (pluginId: string, hotkeyId: string) => `plugin:${pluginId}:${hotkeyId}`;

/** Plugin shortcut overrides read out of `settings.keyBindings`, keyed by `plugin:<pluginId>:<hotkeyId>`. */
export function pluginOverridesOf(stored: Record<string, unknown> | null): Record<string, Chord> {
  const out: Record<string, Chord> = {};
  for (const [id, value] of Object.entries(stored ?? {})) {
    if (!id.startsWith("plugin:") || typeof value !== "string") continue;
    const chord = parse(value);
    if (chord && !isMouseKey(chord.key)) out[id] = chord;
  }
  return out;
}

/** The persisted `keyBindings` map after setting a plugin shortcut [keyId] to [chord]; null or equal to [fallback] restores its default. */
export function withPluginBinding(stored: Record<string, unknown> | null, keyId: string, chord: Chord | null, fallback: Chord | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, value] of Object.entries(stored ?? {})) {
    if (id !== keyId && typeof value === "string") out[id] = value;
  }
  if (chord && (!fallback || !sameChord(chord, fallback))) out[keyId] = serialize(chord);
  return out;
}

/** Other actions on `action`'s chord: allowed, since they may answer in different places, but shown. */
export const conflictsWith = (bindings: Bindings, action: KeyAction) =>
  KEY_ACTIONS.filter((other) => other !== action && sameChord(bindings.chords[other], bindings.chords[action]));

/** True while Settings > Keyboard records a chord, so no shortcut answers the keys meant for it. */
let capturing = false;
export const setCapturing = (on: boolean) => {
  capturing = on;
  setKeyCapturing(on);
};

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS", "AltGraph"]);

const CODE_TOKENS: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

/** The chord a key-down spells; null for a modifier on its own. */
export function chordOf(event: AnyKeyEvent): Chord | null {
  if (MODIFIERS.has(event.key)) return null;
  let key: string;
  // A letter or digit as the layout types it; anything else by where it sits,
  // since Shift and Option change what `key` reports.
  if (/^[a-z0-9]$/i.test(event.key) && !event.altKey) key = event.key.toLowerCase();
  else if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else if (event.code in CODE_TOKENS) key = CODE_TOKENS[event.code]!;
  else if (event.code === "Space") key = "space";
  else key = (event.code || event.key).toLowerCase();
  return { key, control: event.ctrlKey, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey };
}

/** Whether a key-down is `action`'s chord, modifiers included. */
export function triggered(action: KeyAction, event: AnyKeyEvent): boolean {
  if (capturing) return false;
  const chord = chordOf(event);
  return chord !== null && sameChord(chord, currentBindings().chords[action]);
}

/** The chord a mouse-down spells: a bindable button with the modifiers held; null for left, right and any other. */
export function chordOfMouse(event: MouseEvent | ReactMouseEvent): Chord | null {
  const key = MOUSE_BUTTONS[event.button];
  return key ? { key, control: event.ctrlKey, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey } : null;
}

/** Whether a mouse-down is `action`'s chord, for an action that allows the mouse. */
export function triggeredByMouse(action: KeyAction, event: MouseEvent): boolean {
  if (capturing || !allowsMouse(action)) return false;
  const chord = chordOfMouse(event);
  return chord !== null && sameChord(chord, currentBindings().chords[action]);
}

/** A printable key needs a modifier so it never swallows typing; function, navigation and editing keys, and mouse buttons, may stand alone. */
export const isBindable = (chord: Chord) => chord.control || chord.alt || chord.meta || chord.shift || !(chord.key.length === 1 || chord.key === "space");

const NAMES: Record<string, string> = {
  space: "Space",
  enter: "Enter",
  numpadenter: "Numpad Enter",
  escape: "Esc",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "Page Up",
  pagedown: "Page Down",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  mouse3: "Middle click",
  mouse4: "Mouse back",
  mouse5: "Mouse forward",
};

const keyName = (key: string) => NAMES[key] ?? (key.length === 1 || /^f\d+$/.test(key) ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1));

/** The chord as a person reads it: `Ctrl+Shift+E`, `Cmd+S`, `Shift+Space`. */
export function chordLabel(chord: Chord, platform: string | undefined): string {
  const parts: string[] = [];
  if (chord.control) parts.push("Ctrl");
  if (chord.alt) parts.push(platform === "darwin" ? "Option" : "Alt");
  if (chord.shift) parts.push("Shift");
  if (chord.meta) parts.push(platform === "darwin" ? "Cmd" : platform === "win32" ? "Win" : "Super");
  parts.push(keyName(chord.key));
  return parts.join("+");
}

const MAC_GLYPHS: Record<string, string> = {
  space: "␣",
  enter: "↩",
  numpadenter: "⌤",
  escape: "⎋",
  tab: "⇥",
  backspace: "⌫",
  delete: "⌦",
  home: "↖",
  end: "↘",
  pageup: "⇞",
  pagedown: "⇟",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
};

/** The chord as a menu row's hint (`KeyChord.menuHint`): glyphs (`⇧⌘F`) on a Mac, the label elsewhere. */
export function menuHint(chord: Chord, platform: string | undefined): string {
  if (platform !== "darwin") return chordLabel(chord, platform);
  const plugins = `${chord.control ? "⌃" : ""}${chord.alt ? "⌥" : ""}${chord.shift ? "⇧" : ""}${chord.meta ? "⌘" : ""}`;
  return plugins + (MAC_GLYPHS[chord.key] ?? keyName(chord.key).toUpperCase());
}

/** Whether a key-down came from inside a terminal: off macOS one keeps Ctrl chords for the shell. */
export const fromTerminal = (event: AnyKeyEvent) => event.target instanceof Element && event.target.closest(".xterm") !== null;

/**
 * The View menu's chords the window answers itself, and what each opens: the
 * palette over this window, popped or not, and Projects and the Terminal tab
 * in the workspace window.
 */
const WINDOW_CHORDS: readonly { action: KeyAction; run: () => void }[] = [
  // Wrapped, since the store imports this module and is not evaluated yet.
  { action: "commandPalette", run: () => togglePalette() },
  { action: "showProjects", run: () => forWorkspace({ kind: "projects" }) },
  { action: "toggleDeckTerminal", run: () => forWorkspace({ kind: "deckTerminal" }) },
];

/** The rest of the View menu's chords, which a browser tab answers itself since it has no menu. */
const TAB_CHORDS: readonly { action: KeyAction; run: () => void }[] = [
  { action: "quickSearch", run: () => forWorkspace({ kind: "search" }) },
  { action: "toggleSourceControl", run: () => forWorkspace({ kind: "sourceControl" }) },
  { action: "toggleExplorer", run: () => forWorkspace({ kind: "explorer" }) },
  { action: "toggleTurnDiffs", run: () => forWorkspace({ kind: "turnDiffs" }) },
];

/**
 * The palette's, Projects' and the Terminal tab's chords where the View menu
 * does not answer them: off macOS, where a focused terminal keeps them
 * (Ctrl+K is the shell's kill-line, Ctrl+P its history, Ctrl+J a newline),
 * and on a Mac for a chord no accelerator can name. A browser tab has no
 * menu, so it answers every View menu chord, keeping off-Mac terminals' keys.
 */
export function useMenuChords(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const chords = BROWSER_TAB ? [...WINDOW_CHORDS, ...TAB_CHORDS] : WINDOW_CHORDS;
    const onKey = (event: KeyboardEvent) => {
      const chord = chords.find((each) => triggered(each.action, event));
      if (!chord) return;
      const menuAnswers = !BROWSER_TAB && isMac() && accelerator(currentBindings().chords[chord.action]) !== undefined;
      if (menuAnswers || (!isMac() && fromTerminal(event))) return;
      event.preventDefault();
      chord.run();
    };
    // Ahead of the page, so a field that takes the keys does not swallow it.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [on]);
}

const ACCELERATOR_KEYS: Record<string, string> = {
  space: "Space",
  enter: "Enter",
  escape: "Esc",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  "+": "Plus",
};

/** The chord as an Electron menu accelerator; undefined for a key a menu cannot carry. */
export function accelerator(chord: Chord): string | undefined {
  const key = ACCELERATOR_KEYS[chord.key] ?? (chord.key.length === 1 || /^f\d+$/.test(chord.key) ? chord.key.toUpperCase() : undefined);
  if (!key) return undefined;
  const parts: string[] = [];
  if (chord.control) parts.push("Ctrl");
  if (chord.alt) parts.push("Alt");
  if (chord.shift) parts.push("Shift");
  if (chord.meta) parts.push("Super");
  return [...parts, key].join("+");
}
