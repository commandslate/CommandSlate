// Dictation through Apple Speech: the `apple-speech` helper (swift/apple-speech)
// runs SpeechAnalyzer on this Mac, one process per take. The helper answers
// one JSON line; the language model is the system's, downloaded once by macOS.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appleSpeechHelper } from "./paths.ts";

const STATUS_TIMEOUT_MS = 15_000;
/** A first take may wait on macOS downloading the language's model. */
const TRANSCRIBE_TIMEOUT_MS = 180_000;

type Answer = { text?: unknown; error?: unknown; available?: unknown; reason?: unknown };

function run(exe: string, args: string[], timeout: number): Promise<Answer> {
  return new Promise((resolve) => {
    execFile(exe, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const line = String(stdout).trim().split("\n").at(-1) ?? "";
      try {
        resolve(JSON.parse(line) as Answer);
      } catch {
        resolve({ error: error ? `apple-speech exited ${error.code ?? error.signal ?? "?"}: ${String(stderr).trim() || error.message}` : "apple-speech answered nothing" });
      }
    });
  });
}

export type AppleSpeechStatus = { helper: boolean; available: boolean; reason?: string };

/** Whether this Mac can use Apple Speech, asked once a run: the OS and its languages do not change under it. */
let status: Promise<AppleSpeechStatus> | null = null;

export function appleSpeechStatus(): Promise<AppleSpeechStatus> {
  const exe = appleSpeechHelper();
  if (!exe) return Promise.resolve({ helper: false, available: false });
  status ??= run(exe, ["status"], STATUS_TIMEOUT_MS).then((answer) => {
    const reason = typeof answer.reason === "string" ? answer.reason : typeof answer.error === "string" ? answer.error : undefined;
    // A failed check is asked again next time.
    if (answer.available !== true && typeof answer.error === "string") status = null;
    return { helper: true, available: answer.available === true, ...(reason ? { reason } : {}) };
  });
  return status;
}

export async function appleSpeechTranscribe(wav: Uint8Array): Promise<string> {
  const exe = appleSpeechHelper();
  if (!exe) throw new Error("The Apple Speech helper is missing. Run tool/build_apple_speech.sh.");
  const dir = await mkdtemp(join(tmpdir(), "commandslate-dictation-"));
  try {
    const wavPath = join(dir, "take.wav");
    await writeFile(wavPath, wav);
    const answer = await run(exe, ["transcribe", wavPath], TRANSCRIBE_TIMEOUT_MS);
    if (typeof answer.error === "string") throw new Error(answer.error);
    return typeof answer.text === "string" ? answer.text.trim() : "";
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
