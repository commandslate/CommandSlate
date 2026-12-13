// A file a plugin's FileDrop copied into the workspace, as the plugin knows it:
// `dropped/<name>`, relative to the workspace folder and never anywhere
// else. An Image may show one, read and scaled by the engine.

/** The prefix of every path a FileDrop writes; rust/engine/src/mcp_server/plugin_guard.rs's DROPPED_PREFIX. */
export const DROPPED_PREFIX = "dropped/";

/** Whether [url] names one file straight inside `dropped/`: no other folder, no `..`, no separator. */
export function isDroppedRef(url: unknown): url is string {
  if (typeof url !== "string" || !url.startsWith(DROPPED_PREFIX)) return false;
  const name = url.slice(DROPPED_PREFIX.length);
  return name !== "" && name !== "." && name !== ".." && name.length <= 255 && !/[/\\\u0000]/.test(name);
}

/** The `dropped/<name>` path for a copy named [name]. */
export const droppedRef = (name: string) => `${DROPPED_PREFIX}${name}`;

/** [ref]'s file on disk in [workspaceDir], with the separator the workspace path already uses. */
export function droppedFile(workspaceDir: string, ref: string): string {
  const sep = workspaceDir.includes("\\") && !workspaceDir.includes("/") ? "\\" : "/";
  const base = workspaceDir.endsWith(sep) ? workspaceDir.slice(0, -1) : workspaceDir;
  return [base, "dropped", ref.slice(DROPPED_PREFIX.length)].join(sep);
}
