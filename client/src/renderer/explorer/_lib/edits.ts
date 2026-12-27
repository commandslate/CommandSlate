// The files open for editing, kept outside the components so that unsaved
// text outlives a tab in the background, another thread and a closed deck.
//
// A file is an agent's too, so each one in front is reread as it is worked
// on. Unedited text follows the disk; edited text never gives way by itself:
// the operator is told, and picks which of the two stays. The main process
// checks the version again on every save (main/checkoutText.ts).
import { useEffect, useSyncExternalStore } from "react";

import type { EditableRead, EditRefusal, EditSource, TextFormat } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import { BROWSER_TAB } from "../../store.ts";

const bridge = window.commandslate;

/** How often the file in front is reread: here, and over the network. */
const REREAD_MS = 3000;
const REREAD_HOST_MS = 15_000;

/** What is on disk now, under edits it did not come from. */
export type Conflict = { kind: "text"; text: string; version: string; format: TextFormat } | { kind: "refused"; why: EditRefusal };

export type FileEdit = {
  source: EditSource;
  /** What is in the editor. */
  text: string;
  /** What was read or last saved. */
  base: string;
  version: string;
  format: TextFormat;
  conflict: Conflict | null;
  saving: boolean;
  status: { text: string; error: boolean } | null;
};
/** An open file: being read, refused for a reason, or its text. */
export type OpenEdit = { state: "reading" } | { state: "refused"; why: EditRefusal; os?: string } | ({ state: "text" } & FileEdit);

const READING: OpenEdit = { state: "reading" };
const files = new Map<string, OpenEdit>();
const listeners = new Set<() => void>();

export const editKey = (s: EditSource): string => JSON.stringify([s.environmentId, s.workspaceDir, s.threadId, s.folder, s.teammateId, s.repo, s.path]);
export const isDirty = (file: OpenEdit | undefined): file is OpenEdit & { state: "text" } => file?.state === "text" && file.text !== file.base;

let told = "[]";
function put(key: string, file: OpenEdit | null): void {
  if (file) files.set(key, file);
  else files.delete(key);
  const names = [...files.values()].filter(isDirty).map((f) => `${f.source.repo}/${f.source.path}`);
  if (JSON.stringify(names) !== told) {
    told = JSON.stringify(names);
    bridge.unsavedEdits(names);
  }
  for (const heard of listeners) heard();
}
const change = (key: string, by: Partial<FileEdit>) => {
  const file = files.get(key);
  if (file?.state === "text") put(key, { ...file, ...by });
};

// A tab asks for itself as it is closed; the main process asks for an app window (main/unsavedEdits.ts).
if (BROWSER_TAB) window.addEventListener("beforeunload", (e) => told !== "[]" && e.preventDefault());

const adopted = (source: EditSource, read: EditableRead & { kind: "text" }): OpenEdit => ({
  state: "text",
  source,
  text: read.text,
  base: read.text,
  version: read.version,
  format: read.format,
  conflict: null,
  saving: false,
  status: null,
});

/** Reads [source], or reads it again: unedited text follows the disk, edited text gets a `conflict`. */
export async function rereadFile(source: EditSource): Promise<void> {
  const key = editKey(source);
  const before = files.get(key);
  if (before?.state === "text" && before.saving) return;
  const known = before?.state === "text" ? before.version : undefined;
  const read = await bridge.readEditable(source, known).catch((e: unknown): EditableRead => ({ kind: "refused", why: "failed", os: e instanceof Error ? e.message : undefined }));
  const now = files.get(key);
  // Closed since, or saved, which makes this read an old one.
  if (!now || (now.state === "text" && (now.saving || now.version !== known))) return;
  if (now.state !== "text") {
    if (read.kind !== "same" && !(read.kind === "refused" && now.state === "refused" && now.why === read.why)) put(key, read.kind === "text" ? adopted(source, read) : { state: "refused", why: read.why, os: read.os });
    return;
  }
  if (read.kind === "same") return now.conflict ? change(key, { conflict: null }) : undefined;
  // A read that failed says nothing about the file: a computer out of reach, say.
  if (read.kind === "refused" && (read.why === "failed" || read.why === "hostTooOld")) return;
  // A newer version of what is on screen: nothing to choose when it is the same text.
  if (!isDirty(now) || (read.kind === "text" && read.text === now.text)) return put(key, read.kind === "text" ? adopted(source, read) : { state: "refused", why: read.why });
  if (read.kind === "text" && now.conflict?.kind === "text" && now.conflict.version === read.version) return;
  if (read.kind === "refused" && now.conflict?.kind === "refused" && now.conflict.why === read.why) return;
  change(key, { conflict: read });
}

export function editFile(source: EditSource, text: string): void {
  change(editKey(source), { text, status: null });
}

/** Saves over [expect], the version the operator last saw; null makes a deleted file again. */
async function save(source: EditSource, expect: string | null): Promise<void> {
  const key = editKey(source);
  const file = files.get(key);
  if (file?.state !== "text" || file.saving) return;
  const { text, format } = file;
  const name = leaf(source.path);
  change(key, { saving: true, status: null });
  const done = await bridge.saveEditable(source, text, expect, format).catch((e: unknown) => ({ ok: false as const, why: "failed" as const, os: e instanceof Error ? e.message : undefined }));
  // What was typed while it was written stays, unsaved.
  if (done.ok) return change(key, { saving: false, base: text, version: done.version, conflict: null, status: { text: l10n.fileSaved, error: false } });
  if (done.why === "changed") {
    const { now } = done;
    // A save that did land, its answer lost on the way.
    if (now.kind === "text" && now.text === text) return change(key, { saving: false, base: text, version: now.version, format: now.format, conflict: null, status: { text: l10n.fileSaved, error: false } });
    if (now.kind !== "same") return change(key, { saving: false, conflict: now });
  }
  const os = done.why === "failed" ? done.os : done.why === "changed" ? undefined : l10n.fileRefused[done.why];
  change(key, { saving: false, status: { text: l10n.fileCouldNotSave(name, os), error: true } });
}

/** Saves the file while the disk still has the version the edit began from. */
export function saveFile(source: EditSource): void {
  const file = files.get(editKey(source));
  if (isDirty(file) && !file.conflict) void save(source, file.version);
}

/** Writes the operator's text over the version the conflict showed, or makes the deleted file again. */
export function keepMine(source: EditSource): void {
  const file = files.get(editKey(source));
  if (file?.state !== "text" || !file.conflict) return;
  if (file.conflict.kind === "text") void save(source, file.conflict.version);
  else if (file.conflict.why === "missing") void save(source, null);
}

/** Drops the operator's text for what is on disk. */
export function takeTheirs(source: EditSource): void {
  const key = editKey(source);
  const file = files.get(key);
  if (file?.state !== "text" || !file.conflict) return;
  put(key, file.conflict.kind === "text" ? adopted(source, file.conflict) : { state: "refused", why: file.conflict.why });
}

export const clearStatus = (source: EditSource): void => change(editKey(source), { status: null });

/** Forgets a file, its unsaved text with it. */
export const dropEdits = (source: EditSource): void => {
  if (files.has(editKey(source))) put(editKey(source), null);
};

/** The unsaved ones among [sources]. */
export const unsavedOf = (sources: (EditSource | null)[]): EditSource[] => sources.filter((s): s is EditSource => s !== null && isDirty(files.get(editKey(s))));

const listen = (heard: () => void) => {
  listeners.add(heard);
  return () => listeners.delete(heard);
};

/** Whether [source] has unsaved text. */
export const useUnsaved = (source: EditSource | null): boolean => {
  const read = () => source !== null && isDirty(files.get(editKey(source)));
  return useSyncExternalStore(listen, read, read);
};

/** [source] open for editing, reread while it is [front]; null opens nothing. */
export function useFileEdit(source: EditSource | null, front: boolean): OpenEdit {
  const key = source ? editKey(source) : null;
  const read = () => (key === null ? READING : (files.get(key) ?? READING));
  const file = useSyncExternalStore(listen, read, read);
  useEffect(() => {
    if (!source || !key) return;
    if (!files.has(key)) put(key, READING);
    return () => {
      if (!isDirty(files.get(key))) put(key, null);
    };
    // The source is read by its key: its object is new on every render.
  }, [key]);
  useEffect(() => {
    if (!source || !front) return;
    const reread = () => void (document.visibilityState === "visible" && rereadFile(source));
    void rereadFile(source);
    const timer = setInterval(reread, source.environmentId ? REREAD_HOST_MS : REREAD_MS);
    window.addEventListener("focus", reread);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", reread);
    };
  }, [key, front]);
  return file;
}
