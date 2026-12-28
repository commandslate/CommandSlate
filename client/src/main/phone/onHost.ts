// Getting a space and its repos onto a paired computer, as the window does it
// before a thread starts or moves there (`prepareRemoteRepos` in the
// renderer's store): the space's definition as it is now, its tool approval
// choice, and a clone of every repo asked for. Every repo or none.
import { hostname } from "node:os";

import type { MirroredRepoState, Reply, Workspace } from "../../engine/wire.ts";
import { l10n } from "../../renderer/l10n.ts";
import { sendToHost } from "../hostFiles.ts";
import { type Computer, type FeedEngine, pathless, Refused } from "./computers.ts";

const t = l10n.environments;

/** A paired computer as these steps ask it. */
export type Host = Pick<Computer, "name" | "ask">;
/** This computer's engine, likewise. */
type Local = Pick<FeedEngine, "ask">;

/** Whether [space] can be on another computer at all: not one mirrored from there, the Mod Space or the home of threads with no project. */
export const shareable = (space: Workspace): boolean => !space.mirroredFrom && !space.modSpace && !space.threadsHome;

/** The reply to [asked] when it is a [type]; else a refusal in the engine's words. */
export async function said<T extends Reply["type"]>(asked: Promise<Reply>, type: T, otherwise: string): Promise<Extract<Reply, { type: T }>> {
  const reply = await asked;
  if (reply.type === type) return reply as Extract<Reply, { type: T }>;
  throw new Refused((reply.type === "error" && pathless(reply.message ?? "")) || otherwise);
}

/** This computer's name, as a paired one knows it. */
export async function thisComputer(local: Local): Promise<string> {
  const lan = await local.ask({ type: "lanStatus" }).catch(() => null);
  return (lan?.type === "lanStatus" && lan.hostName) || hostname() || t.thisComputer;
}

/** Stores [asks] (whether agents ask before a tool) for the space at [workspaceDir] on [computer]; a space that asks is refused when it cannot be, since its threads would run there unasked. */
export async function carryAccess(computer: Host, workspaceDir: string, asks: boolean): Promise<void> {
  const mode = asks ? "prompt" : "auto";
  const set = await computer.ask({ type: "setWorkspaceSettings", workspaceDir, values: { director_approval_mode: mode } }).catch(() => null);
  const stored = set?.type === "workspaceSettings" && ((set.values as Record<string, unknown>).director_approval_mode === "prompt") === asks;
  if (asks && !stored) throw new Refused(t.accessNotCarried(computer.name));
}

/** Sends [space] as it is now to [computer]; its folder there. [home]: whether the space's threads start there unless told otherwise. */
export async function sendSpace(local: Local, computer: Host, space: Workspace, home: boolean): Promise<{ workspaceDir: string; repos: MirroredRepoState[] }> {
  const { workspaceDir } = space;
  const def = await said(local.ask({ type: "ensureSharedId", workspaceDir }), "workspaceShareDef", "that project cannot be on another computer");
  const settings = (await said(local.ask({ type: "workspaceSettings", workspaceDir }), "workspaceSettings", "the project's settings could not be read")).values as Record<string, unknown>;
  const shows = settings.show_on_paired_computers;
  const mirrored = await said(
    computer.ask({
      type: "mirrorWorkspace",
      sharedId: def.sharedId,
      name: def.name,
      displayName: def.displayName,
      folderColors: def.folderColors,
      sourceName: await thisComputer(local),
      repos: def.repos,
      hidden: !(typeof shows === "boolean" ? shows : home),
      icon: space.icon ?? "",
      links: true,
    }),
    "workspaceMirrored",
    `the project could not be put on ${computer.name}`,
  );
  const asks = settings.director_approval_mode === "prompt";
  // That computer's own project keeps its own choice, unless the one here asks and it must too.
  if (asks || !mirrored.linked) await carryAccess(computer, mirrored.workspaceDir, asks);
  return { workspaceDir: mirrored.workspaceDir, repos: mirrored.repos };
}

/**
 * [computer]'s own project that is [space], set up there by itself and told by
 * its repos; its folder there, or undefined when it has none or is too old to
 * say (envown1). Nothing is made or cloned there.
 */
export async function ownSpaceOn(local: Local, computer: Computer, space: Workspace): Promise<string | undefined> {
  if (!computer.capabilities.includes("envown1") || space.folders.length === 0) return undefined;
  const def = await said(local.ask({ type: "ensureSharedId", workspaceDir: space.workspaceDir }), "workspaceShareDef", "that project cannot be on another computer");
  if (def.repos.length === 0) return undefined;
  const { sharedId, name, displayName, repos } = def;
  const found = await said(computer.ask({ type: "mirrorWorkspace", sharedId, name, displayName, sourceName: await thisComputer(local), repos, links: true, linkOnly: true }), "workspaceMirrored", `${computer.name} could not be asked for the project`);
  return found.workspaceDir || undefined;
}

/** The clones [computer] has of the repos at [remoteUrls], cloned there first when it has none, by normalized url. */
export async function clonesOn(local: Local, computer: Host, space: Workspace, home: boolean, remoteUrls: string[]): Promise<{ workspaceDir: string; byUrl: Map<string, string> }> {
  const { workspaceDir } = await sendSpace(local, computer, space, home);
  // The host reads an empty list as every repo of the space.
  if (remoteUrls.length === 0) return { workspaceDir, byUrl: new Map() };
  const prepared = await said(computer.ask({ type: "prepareMirroredRepos", workspaceDir, repoUrls: remoteUrls }), "mirroredReposPrepared", `the repos could not be cloned on ${computer.name}`);
  return { workspaceDir, byUrl: new Map(prepared.repos.filter((repo) => repo.cloned).map((repo) => [repo.normalizedUrl, repo.path])) };
}

/** Where [computer] keeps each of this computer's [folders], repos of [space], in their order: refused, before anything is changed, when one could not be the same there. */
export async function foldersOn(local: Local, computer: Host, space: Workspace, home: boolean, folders: string[]): Promise<{ workspaceDir: string; paths: string[] }> {
  const checked = folders.length > 0 ? await said(local.ask({ type: "preflightRemoteThread", workspaceDir: space.workspaceDir, folders }), "remoteThreadPreflight", "the repos could not be checked") : null;
  for (const repo of checked?.repos ?? []) {
    if (repo.status === "no_remote" || (repo.status === "ok" && !repo.remoteUrl)) throw new Refused(t.preflightNoRemote(repo.name));
    if (repo.status === "branch_not_on_remote") throw new Refused(t.preflightBranchNotOnRemote(repo.name, repo.baseBranch ?? ""));
    if (repo.status === "unpushed_commits") throw new Refused(t.preflightUnpushed(repo.name, repo.baseBranch ?? "", repo.aheadCount ?? 0));
  }
  if (checked && (!checked.ok || checked.repos.length !== folders.length)) throw new Refused(t.preflightHeading(computer.name));
  const { workspaceDir, byUrl } = await clonesOn(local, computer, space, home, (checked?.repos ?? []).map((repo) => repo.remoteUrl!));
  const paths = (checked?.repos ?? []).map((repo) => {
    const path = repo.normalizedUrl ? byUrl.get(repo.normalizedUrl) : undefined;
    if (!path) throw new Refused(t.repoNotPrepared(repo.name, computer.name));
    return path;
  });
  return { workspaceDir, paths };
}

/** Turns pictures down when [computer] cannot be sent any now. */
export function takesPhotos(computer: Computer): void {
  computer.check();
  if (!computer.takesFiles) throw new Refused(`${computer.name} runs a CommandSlate that cannot take pictures from a phone: update it first`);
}

/** Copies the pictures at [files] into the space at [workspaceDir] on [computer], one after another; where each is there. One that does not get there refuses them all. */
export async function sendPhotos(computer: Computer, workspaceDir: string, files: string[]): Promise<string[]> {
  if (files.length > 0) takesPhotos(computer);
  const there: string[] = [];
  for (const file of files) {
    const sent = await sendToHost(computer.asHost, computer.env, file, { workspaceDir });
    if (!sent.ok) throw new Refused(`a picture could not be sent to ${computer.name}: ${pathless(sent.reason)}`);
    there.push(sent.path);
  }
  return there;
}
