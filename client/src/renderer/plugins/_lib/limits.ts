// The fixed numbers and names of user plugins, as rust/engine/src/user_plugins.rs
// holds them; change both together.
// Every value a panel hands the engine is held to these before it goes.

const MAX_COMPONENTS = 300;
const MAX_DATA_MODEL_BYTES = 131_072;
/** A scalar is 0, an object or a list one more than its deepest member. */
const MAX_DEPTH = 24;
const MAX_ARRAY = 1000;
export const MAX_ACTION_BYTES = 32_768;
/** The shortest gap between two delivered actions of one plugin, in milliseconds. */
export const ACTION_GAP_MS = 750;

export const DECK_CATALOG_ID = "https://commandslate.ai/a2ui/catalogs/deck/v1/catalog.json";
export const PROTOCOL_VERSION = "1.0";

/** The A2UI surface a plugin is drawn under. */
export const pluginSurfaceId = (id: string) => `plugin-${id}`;

/** [value]'s encoded size in bytes, as the limits count it. */
export const encodedBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * Why a plugin cannot be shown, as the engine's `broken_code` gives it; l10n words each.
 * The engine's list carries the file readers' codes, and a panel adds its
 * own checks under the same names.
 */
export const BROKEN = {
  noComponents: "noComponents",
  noDataModel: "noDataModel",
  tooManyComponents: "tooManyComponents",
  tooDeep: "tooDeep",
  listTooLong: "listTooLong",
  dataModelTooBig: "dataModelTooBig",
  media: "media",
} as const;

/**
 * [value] over the depth limit, or holding a list over
 * its cap, depth first. Walked without recursion and never below the depth
 * limit, so a deep value cannot overflow the stack.
 */
function shapeProblem(value: unknown): string | null {
  let long = false;
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [at, level] = stack.pop()!;
    if (Array.isArray(at)) {
      if (level + 1 > MAX_DEPTH) return BROKEN.tooDeep;
      if (at.length > MAX_ARRAY) long = true;
      for (const item of at) stack.push([item, level + 1]);
    } else if (at !== null && typeof at === "object") {
      if (level + 1 > MAX_DEPTH) return BROKEN.tooDeep;
      for (const item of Object.values(at)) stack.push([item, level + 1]);
    }
  }
  return long ? BROKEN.listTooLong : null;
}

/** Why a data model cannot be drawn or saved, by the shape first (encoding recurses), then its size; null when it is within the limits. */
function dataProblem(data: unknown): string | null {
  return shapeProblem(data) ?? (encodedBytes(data) > MAX_DATA_MODEL_BYTES ? BROKEN.dataModelTooBig : null);
}

/** Whether a data model the operator's own typing produced may be saved: the size, depth and list limits. */
export const dataWithinLimits = (data: unknown): boolean => dataProblem(data) === null;

/**
 * Why a stored plugin cannot be drawn, before any of it reaches a schema
 * validator, as a `BROKEN` code, or null. In `UserPlugin.brokenReason`'s order;
 * the engine caps the file already, and this holds a panel to the same
 * limits whatever the engine let through.
 */
export function overLimit(components: unknown, dataModel: unknown): string | null {
  if (!Array.isArray(components)) return BROKEN.noComponents;
  if (dataModel === null || typeof dataModel !== "object" || Array.isArray(dataModel)) return BROKEN.noDataModel;
  if (components.length > MAX_COMPONENTS) return BROKEN.tooManyComponents;
  return shapeProblem(components) ?? dataProblem(dataModel);
}

/**
 * Whether openUrl may open [url]: http or https with a host.
 */
export function isOpenableUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url.trim());
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "";
  } catch {
    return false;
  }
}

/**
 * Whether a media component may load [url]: https with a host only, as the
 * page policy allows.
 */
export function isMediaUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" && parsed.hostname !== "";
  } catch {
    return false;
  }
}

/** The properties of the media components that name a URL to load; each loads only when it is https. */
const MEDIA_URLS: Record<string, readonly string[]> = { Image: ["url"], Video: ["url", "posterUrl"], AudioPlayer: ["url"] };
/**
 * The inputs, each writing the operator's typing, ticking or choice into its
 * `value`. A FileDrop is not one: it writes only what the app made, a
 * `dropped/` path an Image reads from the workspace and never from a host.
 */
const INPUTS = new Set([
  "TextField",
  "CheckBox",
  "ChoicePicker",
  "Slider",
  "ColorInput",
  // --- Inputs group ---
  "DateTimeInput",
  "DateRange",
  "Switch",
  "Select",
  "SegmentedControl",
  "RadioGroup",
  "NumberStepper",
  "TagInput",
  "RangeSlider",
  "CodeEditor",
  "MarkdownEditor",
  // --- end Inputs group ---
]);

// --- Interactive (data) group ---
/** The property a data component writes the operator's pick, order or move into, held as an input's value is. */
const DATA_CHOICES: Record<string, string> = { Table: "value", Tree: "value", SortableList: "items", Board: "cards" };
/** The property [component] writes what the operator does into, or null. */
const writtenProperty = (component: string): string | null => (INPUTS.has(component) ? "value" : Object.hasOwn(DATA_CHOICES, component) ? DATA_CHOICES[component] : null);

const pathOf = (v: unknown): string | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) && typeof (v as { "@path"?: unknown })["@path"] === "string"
    ? ((v as { "@path": string })["@path"])
    : null;

/**
 * Media URLs only as a literal, or a plain
 * `@path` that no input's path starts or ends (so nothing the operator
 * types streams to a host). A file written past the guard is held to it here.
 */
export function mediaBindingsOk(components: unknown[]): boolean {
  const segments = (path: string) => path.split("/").filter((s) => s !== "");
  const startsWith = (a: string[], b: string[]) => b.length <= a.length && b.every((s, i) => a[i] === s);
  const endsWith = (a: string[], b: string[]) => b.length <= a.length && b.every((s, i) => a[a.length - b.length + i] === s);
  const meet = (a: string[], b: string[]) => startsWith(a, b) || startsWith(b, a) || endsWith(a, b) || endsWith(b, a);
  const list = components.filter((c): c is Record<string, unknown> => c !== null && typeof c === "object" && !Array.isArray(c));
  const inputs: string[][] = [];
  for (const c of list) {
    const key = writtenProperty(String(c.component));
    const path = key === null ? null : pathOf(c[key]);
    if (path !== null) inputs.push(segments(path));
  }
  for (const c of list) {
    for (const key of MEDIA_URLS[String(c.component)] ?? []) {
      const url = c[key];
      if (url === null || typeof url !== "object") continue;
      const path = pathOf(url);
      if (path === null || Object.keys(url).length !== 1) return false;
      if (inputs.some((input) => meet(segments(path), input))) return false;
    }
  }
  return true;
}

/** The deepest Markdown a Text draws as Markdown; deeper text is drawn as plain text, since the parser recurses once per level. */
export const MAX_MARKDOWN_DEPTH = 16;

const BLOCK_MARKER = /[ \t]*(?:>|[-*+](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$))/y;

/**
 * An upper bound on how deep [text] nests as Markdown,
 * in one pass with no recursion: the block quote and list markers starting
 * a line (with the indent of a list line), and the open brackets,
 * parentheses and emphasis runs.
 */
export function markdownDepth(text: string): number {
  let deepest = 0;
  for (const line of text.split("\n")) {
    let at = 0;
    let markers = 0;
    for (;;) {
      BLOCK_MARKER.lastIndex = at;
      const m = BLOCK_MARKER.exec(line);
      if (!m || BLOCK_MARKER.lastIndex <= at) break;
      markers++;
      at = BLOCK_MARKER.lastIndex;
    }
    if (markers === 0) continue;
    let indent = 0;
    for (const c of line) {
      if (c === " ") indent++;
      else if (c === "\t") indent += 4;
      else break;
    }
    deepest = Math.max(deepest, markers + Math.floor(indent / 2));
  }
  let brackets = 0;
  let parens = 0;
  let emphasis = 0;
  const blank = (i: number) => i < 0 || i >= text.length || text[i].trim() === "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "[") brackets++;
    else if (c === "]") brackets = Math.max(0, brackets - 1);
    else if (c === "(") parens++;
    else if (c === ")") parens = Math.max(0, parens - 1);
    else if (c === "*" || c === "_" || c === "~") {
      let end = i;
      while (end < text.length && text[end] === c) end++;
      const run = end - i;
      const opens = !blank(end);
      const closes = !blank(i - 1);
      if (opens && !closes) emphasis += run;
      else if (closes && !opens) emphasis = Math.max(0, emphasis - run);
      i = end - 1;
    }
    deepest = Math.max(deepest, brackets, parens, emphasis);
  }
  return deepest;
}

// --- Canvas group ---

/** The most HTML a Canvas carries, in characters: its markup, inline styles and inline scripts together. */
export const MAX_CANVAS_HTML_LENGTH = 65_536;
/** The largest message a Canvas frame may post, in bytes as JSON. */
export const MAX_CANVAS_MESSAGE_BYTES = 16_384;
/** The most action names a Canvas declares, and the longest name. */
export const MAX_CANVAS_ACTIONS = 32;
export const MAX_CANVAS_ACTION_NAME = 64;
/** How many value writes a Canvas frame may make in a burst, and how many it earns back a second. */
export const CANVAS_SET_BURST = 20;
export const CANVAS_SETS_PER_SECOND = 10;
/** The shortest gap between two actions a Canvas frame raises, in milliseconds: the plugins' own. */
export const CANVAS_ACTION_GAP_MS = ACTION_GAP_MS;
/** The heights a Canvas is drawn at, in pixels. */
export const MIN_CANVAS_HEIGHT = 80;
export const MAX_CANVAS_HEIGHT = 800;

/** Whether [value] is plain JSON (null, booleans, finite numbers, strings, lists and plain objects) within the depth and list limits. */
export function isPlainJson(value: unknown): boolean {
  if (shapeProblem(value) !== null) return false;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const at = stack.pop();
    if (at === null || typeof at === "string" || typeof at === "boolean") continue;
    if (typeof at === "number") {
      if (!Number.isFinite(at)) return false;
      continue;
    }
    if (Array.isArray(at)) {
      stack.push(...at);
      continue;
    }
    if (typeof at !== "object" || Object.getPrototypeOf(at) !== Object.prototype) return false;
    stack.push(...Object.values(at as object));
  }
  return true;
}

// A Canvas's value is written by its frame, which may draw what the operator typed: held to the media rule as an input's is.
INPUTS.add("Canvas");
