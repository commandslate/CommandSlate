// What each repo comes to on the computer a thread is to run on (env1): read
// as the repos are picked, so a repo that computer cannot get says so beside
// it rather than when the thread is started.
import { useCallback, useEffect, useState } from "react";

import type { RemoteRepoState } from "../../lib/remoteRoute.ts";
import { remoteRepoStatesFor, useStore } from "../../store.ts";

/**
 * [folders]' states on [environmentId], by lower-cased folder; null for this
 * computer, or until the first read lands. Read again when the folders, the
 * computer or its connection change, and on [refresh] (after a push).
 */
export function useRemoteRepoStates(environmentId: string | null, folders: readonly string[]) {
  const connection = useStore((s) => {
    const env = environmentId ? s.environments.find((e) => e.id === environmentId) : undefined;
    return env ? `${env.state}:${env.lastConnectedAt ?? 0}` : "";
  });
  const [states, setStates] = useState<ReadonlyMap<string, RemoteRepoState> | null>(null);
  const [checking, setChecking] = useState(false);
  const [asked, setAsked] = useState(0);
  const refresh = useCallback(() => setAsked((n) => n + 1), []);
  const key = folders.join("\n");

  useEffect(() => {
    if (!environmentId || key === "") {
      setStates(null);
      return;
    }
    let current = true;
    setChecking(true);
    remoteRepoStatesFor(environmentId, key.split("\n"))
      .then((read) => current && setStates(new Map(read.map((r) => [r.folder.toLowerCase(), r]))))
      // Unread, the repos show as they are and Start refuses with the reason, as before.
      .catch(() => current && setStates(null))
      .finally(() => current && setChecking(false));
    return () => {
      current = false;
    };
  }, [environmentId, key, connection, asked]);

  return { states, checking, refresh };
}
