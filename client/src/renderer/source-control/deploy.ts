// The engine's deploy requests (deploy1): each target and what it makes of
// the checkouts, its CLI's sign-in, previews, production, logs and secrets.
// The CLIs run in the engine; this window only asks and shows.
import type { DeployAccountReply, DeployedReply, DeployLogsReply, DeployRecord, DeployRepo, DeployStatusReply, DeployTarget } from "../../engine/wire.ts";
import { ask, capsOf, setSetting, type State } from "../store.ts";

export type { DeployRecord, DeployRepo, DeployTarget };
export type DeployStatus = Omit<DeployStatusReply, "type" | "id">;
export type DeployAccount = Omit<DeployAccountReply, "type" | "id">;
export type Deployed = Omit<DeployedReply, "type" | "id">;
export type DeployLogs = Omit<DeployLogsReply, "type" | "id">;

// Deploy runs on the engine of the thread on screen: a remote thread's host.
const hasDeploy = (s: State): boolean => capsOf(s, s.view === "thread" ? s.threadId : null).includes("deploy1");

/** With no saved set, both deploy plugins are off. */
const DEFAULT_OFF = ["cloudflare", "vercel"];

/** The deploy plugins switched off, as Settings > Plugins keeps them. */
function deployPluginsOff(settings: Record<string, unknown>): string[] {
  const saved = settings.disabledDeployPlugins;
  return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string") : DEFAULT_OFF;
}

/** Whether Source Control shows Deploy: the engine speaks deploy1 and Cloudflare or Vercel is switched on. */
export const showsDeploy = (s: State): boolean => {
  if (!hasDeploy(s)) return false;
  const off = deployPluginsOff(s.settings);
  return DEFAULT_OFF.some((id) => !off.includes(id));
};

/** Switches one deploy plugin on or off, in the set Settings > Plugins shows. */
export function setDeployPlugin(settings: Record<string, unknown>, id: string, on: boolean): Promise<void> {
  const off = new Set(deployPluginsOff(settings));
  if (on) off.delete(id);
  else off.add(id);
  return setSetting("disabledDeployPlugins", [...off].sort());
}

export const readDeployStatus = (workspaceDir: string, dirs: string[]) => ask({ type: "deployStatus", workspaceDir, dirs }, "deployStatus");

export const readDeployAccount = (target: string, dir: string) => ask({ type: "deployAccount", target, dir }, "deployAccount");

export const deployPreview = (workspaceDir: string, target: string, dir: string) => ask({ type: "deployPreview", workspaceDir, target, dir }, "deployed");

/** Production for the branch and commit the operator confirmed; refused when the main checkout has moved since. */
export const deployProduction = (workspaceDir: string, target: string, dir: string, branch: string, commit: string) =>
  ask({ type: "deployProduction", workspaceDir, target, dir, branch, commit }, "deployed");

export const readDeployLogs = (workspaceDir: string, target: string, dir: string, seconds: number) => ask({ type: "deployLogs", workspaceDir, target, dir, seconds }, "deployLogs");

export const setDeploySecret = (target: string, dir: string, name: string, value: string, scope?: string) =>
  ask({ type: "deploySecret", target, dir, name, value, ...(scope ? { scope } : {}) }, "deployed");

export const deploySetUp = (target: string, dir: string) => ask({ type: "deploySetUp", target, dir }, "deployed");

export const deployLogin = (target: string, dir: string) => ask({ type: "deployLogin", target, dir }, "deployed");

export const deployLogout = (target: string, dir: string) => ask({ type: "deployLogout", target, dir }, "deployed");

/**
 * Installs [target]'s CLI. A global install ignores [dir] on the engine, but
 * it still names the checkout so the install runs on the computer that holds
 * it: a remote thread's host, whose engine is the one that deploys.
 */
export const deployInstall = (target: string, dir: string | undefined, intoRepo: boolean) =>
  ask({ type: "deployInstall", target, ...(dir ? { dir } : {}), intoRepo }, "deployed");

/** Where a record is live: the branch's stable alias, else production's first address, else the deployment's own. */
export const recordUrl = (record: DeployRecord): string | undefined => record.aliasUrl ?? record.targets?.[0] ?? record.url;
