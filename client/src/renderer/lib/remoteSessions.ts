// A paired host's terminals as this window shows them (env1): the shells,
// agents' runs and sign-ins it holds for the spaces mirrored from here,
// filed under this computer's folder for each space.
import type { SessionInfo } from "../../engine/wire.ts";

const norm = (dir: string) => dir.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * Which of this computer's space folders each of a host's space folders is,
 * learnt as threads and mirrors name them and kept while the host is away,
 * so its terminals keep their space while its mirror is being sent again.
 */
export class HostSpaces {
  private readonly byHost = new Map<string, Map<string, string>>();

  /** [hostDir] on [environmentId] is this computer's [localDir]. */
  learn(environmentId: string, hostDir: string, localDir: string): void {
    if (!hostDir || !localDir) return;
    let dirs = this.byHost.get(environmentId);
    if (!dirs) this.byHost.set(environmentId, (dirs = new Map()));
    dirs.set(norm(hostDir), localDir);
  }

  /** This computer's folder for [hostDir] on [environmentId], if it is a space of here. */
  localOf(environmentId: string, hostDir: string): string | undefined {
    return this.byHost.get(environmentId)?.get(norm(hostDir));
  }

  /** The hosts holding a space of here. */
  hosts(): string[] {
    return [...this.byHost.keys()];
  }

  forget(environmentId: string): void {
    this.byHost.delete(environmentId);
  }
}

/**
 * [sessions] as a host listed them, less those of no space of here (the
 * host's own operator's terminals stay theirs), each filed under this
 * computer's folder for its space, as a host's notices are.
 */
export function hostSessionsHere(sessions: readonly SessionInfo[], localOf: (hostDir: string) => string | undefined): SessionInfo[] {
  return sessions.flatMap((s) => {
    const boardDir = localOf(s.key.boardDir);
    return boardDir ? [{ ...s, key: { ...s.key, boardDir } }] : [];
  });
}
