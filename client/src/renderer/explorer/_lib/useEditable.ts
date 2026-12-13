// A markdown or SVG file's source as it is on disk, for the Explorer's
// Preview / Edit switch: the text being edited,
// whether it differs from what was read or last saved, and the save. A file
// of a thread on another computer (files1) is read and saved there.
import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { readHostText, writeHostText, type HostFile } from "../../store.ts";

const bridge = window.commandslate;

/** The files with a rendered preview and an editable source. */
export const EDITABLE = /\.(md|markdown|svg)$/i;

export type SaveStatus = { text: string; error: boolean };

export type Editable = {
  /** Null while it is read, or when the file is not one this edits. */
  text: string | null;
  setText: (text: string) => void;
  dirty: boolean;
  save: () => Promise<void>;
  status: SaveStatus | null;
  clearStatus: () => void;
};

/**
 * [path] is absolute, or null when the file has no checkout on this machine.
 * With [host] the file is that one on the computer its thread runs on, and
 * [path] is only its name.
 */
export function useEditable(path: string | null, host?: HostFile | null): Editable {
  const [text, setTextNow] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const hostKey = host ? `${host.environmentId}\n${host.source.workspaceDir}\n${host.source.threadId}\n${host.source.repo}\n${host.source.path}` : "";

  useEffect(() => {
    let current = true;
    setTextNow(null);
    setDirty(false);
    setStatus(null);
    if (path && EDITABLE.test(path)) void (host ? readHostText(host) : bridge.readEditable(path)).then((read) => current && setTextNow(read));
    return () => {
      current = false;
    };
    // The host is read by its key: its object is new on every render.
  }, [path, hostKey]);

  const setText = (next: string) => {
    setTextNow(next);
    setDirty(true);
  };
  const save = async () => {
    if (!path || text === null) return;
    if (host) {
      const failed = await writeHostText(host, text);
      if (!failed) setDirty(false);
      setStatus(failed ? { text: failed, error: true } : { text: l10n.fileSaved, error: false });
      return;
    }
    const done = await bridge.saveEditable(path, text);
    if (done.ok) setDirty(false);
    setStatus(done.ok ? { text: l10n.fileSaved, error: false } : { text: l10n.fileCouldNotSave(done.name, done.os), error: true });
  };
  return { text, setText, dirty, save, status, clearStatus: () => setStatus(null) };
}
