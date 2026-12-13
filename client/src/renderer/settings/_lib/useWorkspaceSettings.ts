import { useEffect, useState } from "react";

import { ask, useStore } from "../../store.ts";
import { workspaceChanged, type WorkspaceKey } from "./model.ts";

type Values = Record<string, unknown>;

const NONE: Values = {};

/**
 * The open workspace's own settings, read when a page that shows them opens.
 * `ready` is false with no workspace open or before the first read: the page
 * then shows the defaults and changes nothing.
 */
export function useWorkspaceSettings() {
  const workspaceDir = useStore((s) => s.workspaceDir);
  const served = useStore((s) => s.status?.capabilities?.includes("wset1") ?? false);
  const [read, setRead] = useState<{ dir: string; values: Values; defaults: Record<string, string> } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const dir = served ? workspaceDir : null;

  useEffect(() => {
    if (!dir) return;
    let current = true;
    ask({ type: "workspaceSettings", workspaceDir: dir }, "workspaceSettings")
      .then((reply) => current && setRead({ dir, values: reply.values, defaults: reply.defaults }))
      .catch((e: Error) => current && setRefused(e.message));
    return () => {
      current = false;
    };
  }, [dir]);

  const ready = read !== null && read.dir === dir;
  const value = (key: string): unknown => (ready ? read.values[key] : undefined);
  const text = (key: string): string => {
    const stored = value(key);
    return typeof stored === "string" ? stored : "";
  };
  /** A yes-or-no key: what is stored when it is a bool, else [fallback]. */
  const flag = (key: string, fallback: boolean): boolean => {
    const stored = value(key);
    return typeof stored === "boolean" ? stored : fallback;
  };
  /** Stores these keys in one write; null clears one back to its default. Settles once the engine answers; a refusal shows as `refused`. */
  const saveAll = async (values: Record<string, string | boolean | null>): Promise<void> => {
    if (!dir) return;
    setRefused(null);
    // Shown at once, so a switch moves as it is clicked.
    setRead((was) => (was && was.dir === dir ? { ...was, values: { ...was.values, ...values } } : was));
    await ask({ type: "setWorkspaceSettings", workspaceDir: dir, values }, "workspaceSettings")
      .then((reply) => setRead({ dir, values: reply.values, defaults: reply.defaults }))
      .catch((e: Error) => setRefused(e.message));
  };
  const save = (key: string, next: string | boolean | null) => saveAll({ [key]: next });
  /** A row's changed mark and Reset for the space's [key]. */
  const defaultOf = (key: WorkspaceKey) => ({ changed: ready && workspaceChanged(read.values, key), onReset: () => save(key, null) });
  return { open: dir !== null, dir, ready, values: ready ? read.values : NONE, text, flag, defaults: ready ? read.defaults : {}, save, saveAll, defaultOf, refused };
}

export type WorkspaceSettings = ReturnType<typeof useWorkspaceSettings>;
