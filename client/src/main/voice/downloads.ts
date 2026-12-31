// Voice payloads: each file fetched into a `.part` with
// progress, checked against the catalog's pinned size, and renamed into place
// only once every file of the download passed. A cancel aborts just its key.
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { rename } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

/** A pinned hash the bytes must match: a release's sha256 in hex, or an npm lockfile's `sha512-<base64>`. */
export type FileDigest = { algorithm: "sha256" | "sha512"; encoding: "hex" | "base64"; value: string };

export type DownloadFile = { url: string; dest: string; bytes: number; reportProgress: boolean; digest?: FileDigest; headers?: Record<string, string> };

const active = new Map<string, AbortController>();

export function cancelDownload(key: string): void {
  active.get(key)?.abort();
}

/** Fetches [files] under one cancel [key]; throws on any failure, leaving nothing behind. */
export async function downloadFiles(key: string, files: DownloadFile[], progress: (received: number, total: number | null) => void): Promise<void> {
  const abort = new AbortController();
  active.get(key)?.abort();
  active.set(key, abort);
  const parts: string[] = [];
  try {
    for (const file of files) {
      mkdirSync(dirname(file.dest), { recursive: true });
      const part = `${file.dest}.part`;
      parts.push(part);
      await fetchTo(file, part, abort.signal, file.reportProgress ? progress : undefined);
    }
    if (abort.signal.aborted) throw new Error("Download cancelled");
    for (let i = 0; i < files.length; i++) await rename(parts[i]!, files[i]!.dest);
  } catch (e) {
    for (const part of parts) rmSync(part, { force: true });
    throw abort.signal.aborted ? new Error("Download cancelled") : e;
  } finally {
    if (active.get(key) === abort) active.delete(key);
  }
}

/** Fetches one [file] into [part], checked against its pinned size and hash. */
export async function fetchTo(file: DownloadFile, part: string, signal: AbortSignal, progress?: (received: number, total: number | null) => void): Promise<void> {
  const response = await fetch(file.url, { signal, redirect: "follow", headers: file.headers });
  if (response.status !== 200 || !response.body) throw new Error(`HTTP ${response.status} fetching ${file.url}`);
  // The catalog's pinned size first; the server's length is a fallback.
  const length = Number(response.headers.get("content-length"));
  const total = file.bytes > 0 ? file.bytes : Number.isFinite(length) && length > 0 ? length : null;
  let received = 0;
  let told = 0;
  const hash = file.digest ? createHash(file.digest.algorithm) : null;
  const out = createWriteStream(part);
  // A full disk or a folder taken away mid-write: caught here, so it fails this download and nothing else.
  let broke: Error | null = null;
  out.on("error", (e) => (broke ??= e));
  const body = Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>);
  try {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      if (broke) throw broke;
      received += chunk.length;
      hash?.update(chunk);
      if (!out.write(chunk)) {
        await new Promise<void>((resolve, reject) => {
          const done = () => (out.off("drain", done), out.off("error", failed), resolve());
          const failed = (e: Error) => (out.off("drain", done), out.off("error", failed), reject(e));
          out.once("drain", done);
          out.once("error", failed);
        });
      }
      // At most every 256 KB, so progress does not flood the window.
      if (progress && (received - told > 256 * 1024 || received === total)) {
        told = received;
        progress(received, total);
      }
    }
  } finally {
    await new Promise<void>((resolve) => (out.destroyed ? resolve() : (out.once("error", () => resolve()), out.end(resolve))));
  }
  if (broke) throw broke;
  if (received === 0) throw new Error(`Download for ${file.url} was empty.`);
  if (file.bytes > 0 && received !== file.bytes) throw new Error(`Download size mismatch for ${file.url}: got ${received} bytes, expected ${file.bytes} (catalog).`);
  if (hash && file.digest && hash.digest(file.digest.encoding) !== file.digest.value) throw new Error(`Download for ${file.url} does not match its pinned ${file.digest.algorithm}.`);
}
