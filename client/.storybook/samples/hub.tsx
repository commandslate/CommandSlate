// Neutral sample data for the Projects hub, the model picker and the first
// run: one workspace of three repos, the three agents, and a few threads.
// Times are relative to the moment the story loads, so "2h ago" stays true.
import type { Decorator } from "@storybook/react-vite";

import type { Provider, RootFolder, RootFoldersReply, ThreadRecord, Workspace, WorkspacesRootReply } from "../../src/engine/wire.ts";
import type { State } from "../../src/renderer/store.ts";
import { ANTIGRAVITY } from "../fixtures/antigravity.ts";
import { SAMPLE_MACHINE, SAMPLE_STATUS } from "../mocks/index.ts";

export const SAMPLE_ROOT = "/Users/sample/Developer/Workspaces/acme";
export const SAMPLE_FOLDERS = [`${SAMPLE_ROOT}/acme-api`, `${SAMPLE_ROOT}/acme-web`, `${SAMPLE_ROOT}/acme-mobile`];

export const SAMPLE_WORKSPACE: Workspace = {
  name: "acme",
  label: "Acme",
  workspaceDir: "/Users/sample/.commandslate/workspaces/acme",
  root: SAMPLE_ROOT,
  folders: SAMPLE_FOLDERS,
  lastOpened: new Date().toISOString(),
};

/** The engine's three harnesses, shaped as its `providers` answer gives them. */
export const SAMPLE_PROVIDERS: Provider[] = [
  {
    id: "claude",
    name: "Claude Code",
    installed: true,
    takesTurns: true,
    steer: "join",
    models: [
      { id: "opus", name: "Opus", description: "Most capable, for complex work", primary: true },
      { id: "sonnet", name: "Sonnet", description: "Fast and capable for everyday work", primary: true },
      { id: "haiku", name: "Haiku", description: "Quickest, for small tasks", primary: false },
    ],
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultModel: "opus",
    defaultEffort: "medium",
    boost: "ultracode",
  },
  {
    id: "codex",
    name: "Codex",
    installed: true,
    takesTurns: true,
    steer: "native",
    models: [
      { id: "gpt-5.5", name: "GPT-5.5", description: "Frontier model for coding", primary: true },
      { id: "gpt-5.5-mini", name: "GPT-5.5 mini", description: "Smaller and faster", primary: false },
    ],
    efforts: ["minimal", "low", "medium", "high"],
    defaultModel: "gpt-5.5",
    defaultEffort: "medium",
    boost: "fast",
  },
  {
    id: "grok",
    name: "Grok",
    installed: false,
    takesTurns: true,
    steer: "none",
    models: [{ id: "grok-code", name: "Grok Code", primary: true }],
    efforts: [],
    defaultModel: "grok-code",
  },
  ANTIGRAVITY,
];

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const SAMPLE_THREADS: ThreadRecord[] = [
  { id: "t-1", title: "Rate limit the public API", folders: [SAMPLE_FOLDERS[0]!], createdAt: hoursAgo(30), lastActiveAt: hoursAgo(2) },
  { id: "t-2", title: "Sign-in page redesign", folders: [SAMPLE_FOLDERS[1]!], createdAt: hoursAgo(80), lastActiveAt: hoursAgo(26) },
  { id: "t-3", title: "Share types between web and api", folders: [SAMPLE_FOLDERS[0]!, SAMPLE_FOLDERS[1]!], createdAt: hoursAgo(5), lastActiveAt: hoursAgo(0.2) },
];

/** What the engine says it offers: every agent runs (`run2`), the workspace stores access (`wset1`), remote sync (`sync1`: Fetch all, and Sync now in a row's menu). */
export const HUB_STATUS = { ...SAMPLE_STATUS, capabilities: ["run2", "wset1", "sync1"] };

/** The store with the sample workspace open, its threads and the agents listed. */
export const hubStore = (extra: Partial<State> = {}): Partial<State> => ({
  status: HUB_STATUS,
  machine: SAMPLE_MACHINE,
  workspaces: [SAMPLE_WORKSPACE],
  workspacesLoaded: true,
  workspaceDir: SAMPLE_WORKSPACE.workspaceDir,
  openWorkspaces: [SAMPLE_WORKSPACE.workspaceDir],
  threads: SAMPLE_THREADS,
  providers: SAMPLE_PROVIDERS,
  ...extra,
});

/** Keys the hub keeps on this machine, cleared so each story starts from the first agent. */
const HUB_KEYS = ["cs.hubTuning","cs.issueRepos", "cs.issuesGrouped", "cs.modelFavourites"];

export const forgetHubPicks = () => {
  for (const key of HUB_KEYS) localStorage.removeItem(key);
};

export const WORKSPACES_ROOT = "/Users/sample/Developer/Workspaces";

const rootFolder = (base: string, name: string, git = false, linked = false): RootFolder => ({ path: `${base}/${name}`, name, git, linked });

/** The workspaces folder, as `workspacesRoot` answers it: one folder per workspace. */
export const workspacesRootReply = (rest: Partial<WorkspacesRootReply> = {}): WorkspacesRootReply => ({
  type: "workspacesRoot",
  root: WORKSPACES_ROOT,
  custom: false,
  exists: true,
  folders: ["acme", "personal-site", "research-notes"].map((name) => rootFolder(WORKSPACES_ROOT, name)),
  ...rest,
});

/** Enough workspaces to fold the list behind See all and show its filter. */
export const MANY_WORKSPACES = Array.from({ length: 16 }, (_, i) => rootFolder(WORKSPACES_ROOT, i === 4 ? "a-workspace-whose-name-runs-on-and-on-past-the-row" : `client-${String(i + 1).padStart(2, "0")}`));

/** What `rootFolders` answers for a chosen workspace: its folders, the repos among them marked. */
export const rootFoldersReply = (root: string): RootFoldersReply => ({
  type: "rootFolders",
  root,
  folders: [rootFolder(root, "acme-api", true), rootFolder(root, "acme-web", true), rootFolder(root, "acme-mobile", true), rootFolder(root, "design-notes")],
});

/** A window-sized box on the chat's own panel, as the app's thread panel lays it (white on a light deck, not the frame). */
export const chatPanel: Decorator = (Story) => (
  <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--cs-panel-chat)" }}>
    <Story />
  </div>
);

/** A window-sized box, for a view that fills the panel it sits in. */
export const windowFrame: Decorator = (Story) => (
  <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--cs-frame)" }}>
    <Story />
  </div>
);
