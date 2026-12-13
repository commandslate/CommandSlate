// How a file shown in the chat is drawn, by its extension.

export type FileMode = "markdown" | "html" | "pdf" | "image" | "svg" | "text" | "csv" | "mermaid" | "external" | "unknown";

const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);
const TEXTS = new Set(["txt", "log", "json", "yaml", "yml"]);

/** The lowercase extension of [path] without its dot, or empty. */
export function fileExtension(path: string): string {
  const name = path.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function fileMode(path: string): FileMode {
  const ext = fileExtension(path);
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "pdf") return "pdf";
  if (ext === "svg") return "svg";
  if (IMAGES.has(ext)) return "image";
  if (TEXTS.has(ext)) return "text";
  if (ext === "csv" || ext === "tsv") return "csv";
  // A diagram as Mermaid source: read as text, drawn by the card.
  if (ext === "mmd" || ext === "mermaid") return "mermaid";
  if (ext === "xlsx") return "external";
  return "unknown";
}

/** The folder, in a thread's or a teammate's own, that the engine copies a shown file into (`mcp_server/chat_files.rs`). */
const SHOWN_DIR = "shown";

/**
 * Whether [parts], a path below `<data>/workspaces/` split at its
 * separators, is a file a chat holds: in the `shown/` folder of a workspace,
 * of one of its threads or of one of its teammates. A conversation from
 * before `show_in_chat` kept its files under the workspace's `repos/`, and
 * still draws them from there.
 */
export function isShownPath(parts: readonly string[]): boolean {
  const [, first, , third] = parts;
  if (first === SHOWN_DIR || first === "repos") return parts.length >= 3;
  return (first === "threads" || first === "team") && third === SHOWN_DIR && parts.length >= 5;
}

/** A text file's card reads this much of it. */
export const PREVIEW_BYTES = 48 * 1024;

/** The scheme the main process serves this machine's files on: what a chat shows, a backdrop, a plugin's frame, a chart. */
export const LOCAL_SCHEME = "cs-file";
