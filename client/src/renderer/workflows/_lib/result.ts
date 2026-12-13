// What a workflow run or agent returned, recognised rather than assumed: agents return whatever their script asks
// for, so a record, a yes/no, numbers by name, a list or text is told apart
// here, and `ResultView.tsx` draws each. Nothing falls back to printing JSON.
import { l10n } from "../../l10n.ts";

/** Keys that name a record. */
export const TITLE_KEYS = ["title", "name", "label", "headline", "id"];
/** Keys that say what a record is about. */
export const BODY_KEYS = ["summary", "description", "detail", "details", "reason", "message", "explanation", "text", "answer", "result"];
export const SEVERITY_KEYS = ["severity", "priority", "level", "impact"];
export const FILE_KEYS = ["file", "path", "filePath", "file_path", "location"];
export const LINE_KEYS = ["line", "lineNumber", "line_number", "startLine"];

/** Strings this long or with a line break read as prose, not as a chip. */
const CHIP_CHARS = 32;

export type Data = Record<string, unknown>;

export const isMap = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);

/** [value], decoded when it is JSON text. */
export function decoded(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

export function blank(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (isMap(v)) return Object.keys(v).length === 0;
  return false;
}

function stringOf(map: Data, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = map[k];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
    if (typeof v === "number" && keys === TITLE_KEYS) return String(v);
  }
  return undefined;
}

/** Whether [map] reads as one record: it has a name or a body. */
export const isRecord = (map: Data): boolean => stringOf(map, TITLE_KEYS) !== undefined || stringOf(map, BODY_KEYS) !== undefined;

/** Two or more numbers by name. */
export function numbers(map: Data): boolean {
  const values = Object.values(map);
  return values.length >= 2 && values.every((v) => typeof v === "number");
}

/** A key whose numbers compare with each other, so read as bars. */
export const SCORE_KEY = /score|rating|vote|rank|weight|tally|points/i;

/** Text with markdown in it: a list, a heading, emphasis, code or a link. */
export const MARKDOWN = /(^|\n)\s*([-*+] |\d+\. |#{1,6} |```)|\*\*|`[^`]+`|\[[^\]]+\]\(/;

/** A short single line, which sits inline or as a chip. */
export const short = (v: unknown): boolean => typeof v === "string" && !v.includes("\n") && v.trim().length <= CHIP_CHARS;

/** A data key in words: `isReal` and `is_real` read "Is real". Keys come from the agent's script, so they are shown as written, not translated. */
export function keyLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  if (!words) return key;
  return words[0]!.toUpperCase() + words.slice(1);
}

export const formatNumber = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** How bad a severity word reads. */
export function severityTone(word: string): "danger" | "warning" | "neutral" {
  switch (word.toLowerCase()) {
    case "critical":
    case "high":
    case "severe":
    case "error":
    case "p0":
    case "p1":
      return "danger";
    case "medium":
    case "moderate":
    case "warning":
    case "warn":
    case "p2":
      return "warning";
    default:
      return "neutral";
  }
}

/**
 * One line for a result where there is room for only that (an agent's row,
 * the chat card): its text, its summary, or what it holds ("2 findings").
 * Undefined for a result with nothing to say in a line, and never JSON.
 */
export function resultLine(value: unknown): string | undefined {
  const data = decoded(value);
  if (typeof data === "string") {
    const text = data.trim();
    // A preview cut mid-object is JSON that does not parse: never shown.
    if (!text || text.startsWith("{") || text.startsWith("[")) return undefined;
    return text.split("\n")[0];
  }
  if (typeof data === "boolean") return data ? l10n.workflowResultYes : l10n.workflowResultNo;
  if (typeof data === "number") return String(data);
  if (Array.isArray(data)) return l10n.workflowResultItems(data.length);
  if (isMap(data)) {
    const said = stringOf(data, BODY_KEYS) ?? stringOf(data, TITLE_KEYS);
    if (said !== undefined) return said.split("\n")[0];
    const lists = Object.entries(data)
      .filter(([, v]) => Array.isArray(v))
      .map(([k, v]) => l10n.workflowResultCount((v as unknown[]).length, keyLabel(k).toLowerCase()));
    if (lists.length > 0) return lists.join(" · ");
  }
  return undefined;
}
