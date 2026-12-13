/** How one checkout is synced: fetch only, or fetch and fast-forward; and whether a diverged branch may then be settled. */
export type SyncMode = { fetchOnly: boolean; settles: boolean };

/**
 * How a computer with [capabilities] syncs a checkout after a merge or, with
 * [catchUp], when it comes back to ready. A catch-up follows "Keep repos up
 * to date" ([autoSync]): off, it only fetches and never settles, and an
 * engine that cannot fetch without moving anything (no sync2) is left alone.
 * null: not synced at all.
 */
export function syncMode(capabilities: readonly string[], catchUp: boolean, autoSync: boolean): SyncMode | null {
  if (!capabilities.includes("sync1")) return null;
  if (!catchUp || autoSync) return { fetchOnly: false, settles: capabilities.includes("settle1") };
  return capabilities.includes("sync2") ? { fetchOnly: true, settles: false } : null;
}
