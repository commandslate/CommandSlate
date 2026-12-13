// The stable app keeps its data in the platform's `commandslate` folder, so
// an install that replaces an older release opens on its threads. Stable builds before that kept a folder of their own
// (`commandslate-react`); on the first start after the change its contents are
// brought across here, before the engine or the Electron profile touch the new
// folder.
//
// Nothing is overwritten: what the new folder already has wins. What it lacks
// is moved across whole (a rename, so a thread's gigabyte of scratch costs
// nothing), the engine's store (`commandslate.sqlite`) with it. Moved text
// files have the old folder's path rewritten, since prompts, panes and scratch
// notes name it. What could not move (a name both folders hold, the store
// among them) stays in the old folder, which is marked as moved.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";

/** Written in the old folder once its data is across, so the move runs once. */
const MOVED_MARKER = "MOVED-TO-COMMANDSLATE.txt";

/** Live state of the old folder's engine and its client, never data. */
const SKIP_TOP = new Set(["daemon.json", "daemon.endpoint", "diagnostics", MOVED_MARKER]);
const SKIP_NAME = (name: string) => name.endsWith(".lock") || name.endsWith(".lease");

/** Only text this small is read for the old path; scratch can hold large captures. */
const MAX_REWRITE_BYTES = 4 * 1024 * 1024;
const BINARY = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".webm", ".mp4", ".mov", ".wav", ".mp3", ".ogg", ".zip", ".gz", ".bin", ".onnx", ".pdf", ".ico", ".woff", ".woff2", ".ttf", ".sqlite", ".db"]);

type Counts = { moved: number; rewritten: number };

/** Brings [oldDir]'s data into [dataDir] once; never throws. */
export function adoptOldData(oldDir: string, dataDir: string, log: (line: string) => void): void {
  try {
    if (oldDir === dataDir || !existsSync(oldDir) || existsSync(join(oldDir, MOVED_MARKER))) return;
    stopOldEngine(oldDir, log);
    mkdirSync(dataDir, { recursive: true });
    const counts: Counts = { moved: 0, rewritten: 0 };
    const moved: string[] = [];
    mergeDir(oldDir, dataDir, true, counts, moved);
    // The Electron profile is binary stores; the old path in it is only cache.
    for (const path of moved) if (!path.startsWith(join(dataDir, "electron"))) rewriteTree(path, { oldDir, dataDir }, counts);
    const sessions = carryClaudeSessions(oldDir, dataDir);
    writeFileSync(
      join(oldDir, MOVED_MARKER),
      `This folder's threads and settings were moved to ${dataDir} on ${new Date().toISOString()}.\n` +
        "CommandSlate no longer reads this folder. Anything left here had the same name as something already there.\n",
    );
    log(`data: moved ${oldDir} into ${dataDir} (${counts.moved} moved, ${counts.rewritten} files repathed, ${sessions} Claude session folders carried)`);
  } catch (error) {
    // Without the marker it is tried again next start, and moves only what is still left.
    log(`data: could not move ${oldDir} into ${dataDir}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

type Dirs = { oldDir: string; dataDir: string };

function mergeDir(from: string, to: string, top: boolean, counts: Counts, moved: string[]): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const name = entry.name;
    if ((top && SKIP_TOP.has(name)) || SKIP_NAME(name)) continue;
    const source = join(from, name);
    const target = join(to, name);
    if (!existsSync(target)) {
      move(source, target);
      moved.push(target);
      counts.moved++;
    } else if (entry.isDirectory() && statSync(target).isDirectory()) {
      mergeDir(source, target, false, counts, moved);
    }
  }
}

/** A rename; a copy where the two folders are on different disks. */
function move(source: string, target: string): void {
  try {
    renameSync(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    cpSync(source, target, { recursive: true });
  }
}

/** Rewrites the old path in every small text file under [path]. */
function rewriteTree(path: string, dirs: Dirs, counts: Counts): void {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) rewriteTree(join(path, name), dirs, counts);
    return;
  }
  if (!stat.isFile() || stat.size > MAX_REWRITE_BYTES || BINARY.has(extname(path).toLowerCase())) return;
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return;
  const text = bytes.toString("utf8");
  const moved = rewrite(text, dirs);
  if (moved !== text) {
    writeFileSync(path, moved);
    counts.rewritten++;
  }
}

/**
 * Claude Code keeps each folder's sessions under ~/.claude/projects/<the path,
 * every non-alphanumeric made "-">. A thread whose agent ran in the data root
 * resumes from there, so its sessions are copied to the new path's name. Copied,
 * not moved: the folder is Claude Code's. Returns how many were copied.
 */
function carryClaudeSessions(oldDir: string, dataDir: string): number {
  const projects = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
  const slug = (path: string) => path.replace(/[^a-zA-Z0-9]/g, "-");
  const from = slug(oldDir);
  const to = slug(dataDir);
  let carried = 0;
  let names: string[];
  try {
    names = readdirSync(projects);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (name !== from && !name.startsWith(`${from}-`)) continue;
    const target = join(projects, to + name.slice(from.length));
    if (existsSync(target)) continue;
    try {
      cpSync(join(projects, name), target, { recursive: true });
      carried++;
    } catch {
      // A session folder that cannot be copied leaves that thread to start a new session.
    }
  }
  return carried;
}

/** [text] with the old folder's path, as written and JSON-escaped, naming the new one. */
function rewrite(text: string, { oldDir, dataDir }: Dirs): string {
  let out = text.split(oldDir).join(dataDir);
  const escaped = (s: string) => JSON.stringify(s).slice(1, -1);
  if (escaped(oldDir) !== oldDir) out = out.split(escaped(oldDir)).join(escaped(dataDir));
  return out;
}

/**
 * Stops an engine still serving the old folder (it outlives the app), so it
 * neither writes there during the move nor keeps agents on data no window
 * shows. Its agents end, as they do when the engine updates.
 */
function stopOldEngine(oldDir: string, log: (line: string) => void): void {
  let pid: number | undefined;
  try {
    const info = JSON.parse(readFileSync(join(oldDir, "daemon.json"), "utf8")) as { pid?: unknown };
    if (typeof info.pid === "number" && info.pid > 0) pid = info.pid;
  } catch {
    return;
  }
  if (pid === undefined || pid === process.pid || !alive(pid) || !servesFolder(pid, oldDir)) return;
  log(`data: stopping the engine on ${oldDir} (pid ${pid})`);
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const until = Date.now() + 5_000;
  while (alive(pid) && Date.now() < until) sleepSync(100);
  if (alive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone between the check and the kill.
    }
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether [pid] is an engine for [oldDir], not an unrelated process that reused the pid. */
function servesFolder(pid: number, oldDir: string): boolean {
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(oldDir);
    } catch {
      return false;
    }
  }
  if (process.platform === "darwin") {
    const ps = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    return ps.status === 0 && ps.stdout.includes(oldDir);
  }
  // Windows has no stable channel yet, and its command lines are not cheaply readable.
  return false;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
