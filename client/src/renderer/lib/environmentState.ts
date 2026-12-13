// How a remote environment's connection reads wherever it is shown: Settings,
// the new-thread picker and a remote thread's composer (env1).
import type { EnvironmentStatus } from "../../shared/bridge.ts";
import { l10n } from "../l10n.ts";
import type { DotState } from "../ui/Dot.tsx";
import type { RemoteRepoState } from "./remoteRoute.ts";

const t = l10n.environments;

/** The word for [state]: Online, Offline, Revoked... */
export function environmentStateLabel(state: EnvironmentStatus["state"]): string {
  switch (state) {
    case "ready":
      return t.stateReady;
    case "connecting":
      return t.stateConnecting;
    case "offline":
      return t.stateOffline;
    case "auth_failed":
      return t.stateAuthFailed;
    case "cert_mismatch":
      return t.stateCertMismatch;
    case "version_mismatch":
      return t.stateVersionMismatch;
  }
}

/** The dot beside [state]: green online, pulsing connecting, grey offline, red when it needs the operator. */
export function environmentStateDot(state: EnvironmentStatus["state"]): DotState {
  if (state === "ready") return "done";
  if (state === "connecting") return "working";
  if (state === "offline") return "idle";
  return "error";
}

/** What [repo] comes to on [host], in a line beside it. */
export function remoteRepoNote(repo: RemoteRepoState, host: string): string {
  if (repo.state === "ready") return t.repoReady(host);
  if (repo.state === "clone") return t.repoWillClone(host);
  if (repo.why === "no_remote") return t.repoNoRemote(host);
  if (repo.why === "branch_not_on_remote") return t.repoBranchNotOnRemote(repo.baseBranch ?? "main");
  return t.repoUnpushed(repo.baseBranch ?? "main", repo.aheadCount ?? 1);
}

/** Where [env] is reached: its LAN address, its SSH destination, else its first route's kind. */
export function environmentAddress(env: EnvironmentStatus): string {
  const lan = env.routes.find((r) => r.kind === "lan") as { host?: string; port?: number } | undefined;
  const ssh = env.routes.find((r) => r.kind === "ssh") as { destination?: string } | undefined;
  const ways = [lan?.host && lan?.port ? `${lan.host}:${lan.port}` : null, ssh?.destination ? t.viaSsh(ssh.destination) : null].filter(Boolean);
  return ways.length > 0 ? ways.join(" · ") : (env.routes[0]?.kind ?? "");
}
