// Which engine a request belongs to when its caller named none (env1): this
// computer's, or the remote environment that holds the thread, session,
// space folder or path the request is about.

/** The fields a request names a place on its engine's disk by. */
const PATH_FIELDS = ["dir", "path", "folder", "root", "repo", "cwd", "workingDirectory", "oldPath"] as const;
const PATH_LIST_FIELDS = ["folders", "paths", "dirs"] as const;

const isAbsolutePath = (value: unknown): value is string => typeof value === "string" && (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value));
const normPath = (path: string): string => path.replace(/\\/g, "/").replace(/\/+$/, "");

/** Whether [path] is [base] or inside it. */
export const isUnder = (path: string, base: string): boolean => {
  const [p, b] = [normPath(path), normPath(base)];
  return b !== "" && (p === b || p.startsWith(`${b}/`));
};

/** Whether two spellings of a folder name the same one, whatever their case, separators or trailing slash. */
const sameDir = (a: string, b: string): boolean => normPath(a).toLowerCase() === normPath(b).toLowerCase();

/** The absolute paths [body] names. */
export function pathsNamedBy(body: Record<string, unknown>): string[] {
  const named: string[] = PATH_FIELDS.map((f) => body[f]).filter(isAbsolutePath);
  for (const f of PATH_LIST_FIELDS) {
    const list = body[f];
    if (Array.isArray(list)) named.push(...list.filter(isAbsolutePath));
  }
  return named;
}

export type RemoteRouteContext = {
  /** Each remote thread's environment and its space's folder on that host. */
  readonly threadHosts: Readonly<Record<string, { environmentId: string; workspaceDir: string }>>;
  /** Each remote session's environment. */
  readonly sessionHosts: ReadonlyMap<string, string>;
  /** Local space folder, then environment, to that space's folder on the host. */
  readonly mirrored: Readonly<Record<string, Readonly<Record<string, { workspaceDir: string }>>>>;
  /** This computer's space folders. */
  readonly localWorkspaceDirs: readonly string[];
  /** The places on this computer's disk the spaces and their local threads have. */
  readonly localPlaces: () => readonly string[];
  /** The places on an environment's disk this client knows of. */
  readonly remotePlaces: (environmentId: string) => readonly string[];
  /** The environment of the remote thread on screen, if one is. */
  readonly onScreen: string | undefined;
};

export type RemoteRoute = {
  readonly environmentId: string;
  /** The host's folder for the space the request named by its local folder. */
  readonly workspaceDir?: string;
};

/**
 * The remote environment [body] belongs to, or null for this computer's
 * engine. A thread's requests go to its engine by `threadId`; so do the ones
 * that name only a session, a space folder or a path of that engine (Source
 * Control's `gitWrite {dir}`, the Explorer, a terminal's), which would
 * otherwise reach the local engine with the host's paths. A path both
 * computers have (the same repos folder on each) goes by the thread on
 * screen, and to this computer when none of a host's is.
 */
export function remoteRouteOf(body: Record<string, unknown>, ctx: RemoteRouteContext): RemoteRoute | null {
  const tid = body.threadId;
  if (typeof tid === "string") {
    const host = ctx.threadHosts[tid];
    // A thread id is its engine's whole address: a local thread is never routed by its paths.
    return host ? { environmentId: host.environmentId, workspaceDir: host.workspaceDir } : null;
  }
  const hosts = Object.values(ctx.threadHosts);
  const environmentIds = [...new Set([...hosts.map((h) => h.environmentId), ...Object.values(ctx.mirrored).flatMap((byEnv) => Object.keys(byEnv))])];
  if (environmentIds.length === 0) return null;
  const sid = body.sessionId;
  const sessionHost = typeof sid === "string" ? ctx.sessionHosts.get(sid) : undefined;
  if (sessionHost) return { environmentId: sessionHost };
  const dir = body.workspaceDir;
  if (typeof dir === "string" && !ctx.localWorkspaceDirs.some((w) => sameDir(w, dir))) {
    const host = hosts.find((h) => sameDir(h.workspaceDir, dir));
    if (host) return { environmentId: host.environmentId };
    for (const byEnv of Object.values(ctx.mirrored)) {
      const environmentId = Object.keys(byEnv).find((id) => sameDir(byEnv[id]!.workspaceDir, dir));
      if (environmentId) return { environmentId };
    }
  }
  const paths = pathsNamedBy(body);
  if (paths.length === 0) return null;
  const local = ctx.localPlaces();
  const alsoHere = paths.some((p) => local.some((base) => isUnder(p, base)));
  // The thread on screen first, so a path two hosts both have is its host's.
  const ordered = ctx.onScreen ? [ctx.onScreen, ...environmentIds.filter((id) => id !== ctx.onScreen)] : environmentIds;
  for (const environmentId of ordered) {
    const places = ctx.remotePlaces(environmentId);
    if (!paths.some((p) => places.some((base) => isUnder(p, base)))) continue;
    if (alsoHere && environmentId !== ctx.onScreen) continue;
    return { environmentId, workspaceDir: typeof dir === "string" ? ctx.mirrored[dir]?.[environmentId]?.workspaceDir : undefined };
  }
  return null;
}

/** A repo of a space's mirror on a host, as the host reports it. */
export type MirroredRepo = { name: string; path: string; cloned: boolean; orphaned: boolean; normalizedUrl?: string };

const leafOf = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

/**
 * The mirrored repo that is this computer's [folder]: by its remote's
 * [normalizedUrl] when known, which tells apart two repos of one folder
 * name; else by its folder's name, and only when one repo has that name.
 */
export function mirroredRepoOf<R extends MirroredRepo>(folder: string, normalizedUrl: string | undefined, repos: readonly R[]): R | undefined {
  const live = repos.filter((r) => !r.orphaned);
  if (normalizedUrl) {
    const byUrl = live.find((r) => r.normalizedUrl === normalizedUrl);
    if (byUrl) return byUrl;
  }
  const named = live.filter((r) => r.name === leafOf(folder));
  return named.length === 1 ? named[0] : undefined;
}

/**
 * Where a host keeps this computer's [folders], from its mirror's [repos],
 * matched as [mirroredRepoOf] does with [urlOf] giving each folder's remote.
 * A folder the host has no clone of yet has no place there and is left out.
 */
export function hostFoldersOf(folders: readonly string[], repos: readonly MirroredRepo[], urlOf: (folder: string) => string | undefined = () => undefined): string[] {
  const found: string[] = [];
  for (const folder of folders) {
    const repo = mirroredRepoOf(folder, urlOf(folder), repos);
    if (repo?.cloned && !found.includes(repo.path)) found.push(repo.path);
  }
  return found;
}

/**
 * This computer's folder for the host's clone at [hostPath], among
 * [folders]; undefined for a clone of a repo this space has no folder of.
 */
export function localFolderOf(hostPath: string, folders: readonly string[], repos: readonly MirroredRepo[], urlOf: (folder: string) => string | undefined = () => undefined): string | undefined {
  return folders.find((folder) => {
    const repo = mirroredRepoOf(folder, urlOf(folder), repos);
    return !!repo && sameDir(repo.path, hostPath);
  });
}

/** Whether a host can have a repo of this computer for a thread, and what it takes. */
export type RemoteRepoState =
  /** The host has its clone: it goes on at once. */
  | { folder: string; name: string; state: "ready"; hostPath: string }
  /** The host clones it first, from its remote. */
  | { folder: string; name: string; state: "clone" }
  /** The host cannot get it as it is here: [why] says what stops it, and a push fixes [pushable] ones. */
  | { folder: string; name: string; state: "blocked"; why: "no_remote" | "branch_not_on_remote" | "unpushed_commits"; baseBranch?: string; aheadCount?: number; pushable: boolean };

/** A local repo's preflight, as the engine answers it for a remote thread. */
export type RepoPreflight = {
  folder: string;
  name: string;
  normalizedUrl?: string;
  baseBranch?: string;
  status: "ok" | "no_remote" | "branch_not_on_remote" | "unpushed_commits";
  aheadCount?: number;
};

/** What each preflighted repo comes to on a host whose mirror holds [repos] (none known yet: each is to be cloned). */
export function remoteRepoStates(preflight: readonly RepoPreflight[], repos: readonly MirroredRepo[] | undefined): RemoteRepoState[] {
  return preflight.map((p): RemoteRepoState => {
    const { folder, name } = p;
    if (p.status !== "ok") {
      return { folder, name, state: "blocked", why: p.status, baseBranch: p.baseBranch, aheadCount: p.aheadCount, pushable: p.status !== "no_remote" };
    }
    const repo = repos ? mirroredRepoOf(folder, p.normalizedUrl, repos) : undefined;
    return repo?.cloned ? { folder, name, state: "ready", hostPath: repo.path } : { folder, name, state: "clone" };
  });
}
