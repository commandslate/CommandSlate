// A user plugin's FileDrop (renderer/plugins/_components/FileDrop.tsx): the window
// hands over the bytes of a file the operator dropped or picked, and this
// writes them into the workspace's `dropped/` folder under a name of their
// own. The plugin is told only `dropped/<name>`, never where the file came from.
// The engine clears copies there a week old, as it does the chat's.
import { mkdir, open, stat } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";

/** The workspace folder copies go in, as the engine's chat attachments do. */
export const DROPPED = "dropped";

/** The largest file a FileDrop takes, whatever the plugin's own maxSize. */
export const MAX_DROP_BYTES = 64 * 1024 * 1024;

const MAX_NAME = 120;

/**
 * [raw] as one file name, safe on every platform: its last path part,
 * without control characters, characters Windows refuses, or leading dots
 * and trailing dots and spaces; "file" when nothing is left. Long names
 * keep their extension.
 */
export function safeDropName(raw: string): string {
  const last = raw.split(/[/\\]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  let name = last.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = `_${name}`;
  if (name === "") return "file";
  if (name.length > MAX_NAME) {
    const ext = extname(name).slice(0, 16);
    name = name.slice(0, MAX_NAME - ext.length) + ext;
  }
  return name;
}

/** [name] with ` 2`, ` 3`, ... before its extension, for the [n]th try. */
const numbered = (name: string, n: number) => {
  if (n === 1) return name;
  const ext = extname(name);
  return `${name.slice(0, name.length - ext.length)} ${n}${ext}`;
};

/**
 * Writes [bytes] into [workspaceDir]'s `dropped/` as a new file named after
 * [name], never over one already there, and gives the name it took; null
 * when it could not be written.
 */
export async function dropPluginFile(workspaceDir: unknown, name: unknown, bytes: unknown): Promise<string | null> {
  if (typeof workspaceDir !== "string" || !isAbsolute(workspaceDir) || typeof name !== "string") return null;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_DROP_BYTES) return null;
  try {
    if (!(await stat(workspaceDir)).isDirectory()) return null;
    const folder = join(workspaceDir, DROPPED);
    await mkdir(folder, { recursive: true });
    const safe = safeDropName(name);
    for (let n = 1; n <= 1000; n++) {
      const taken = numbered(safe, n);
      let file;
      try {
        // "wx": a new file only, so two drops of one name never write over each other.
        file = await open(join(folder, taken), "wx");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw e;
      }
      try {
        await file.writeFile(bytes);
      } finally {
        await file.close();
      }
      return taken;
    }
    return null;
  } catch {
    return null;
  }
}
