import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import { CLAUDE, CODEX, view } from "../../../.storybook/fixtures/accounts.ts";
import { mocked } from "../../../.storybook/mocks/index.ts";
import { forgetHubPicks, HUB_STATUS, hubStore, SAMPLE_FOLDERS, SAMPLE_ROOT, SAMPLE_WORKSPACE, windowFrame } from "../../../.storybook/samples/hub.tsx";
import { Projects } from "./Projects.tsx";

const meta = {
  title: "Projects/Projects",
  component: Projects,
  decorators: [windowFrame],
  parameters: { layout: "fullscreen", ...mocked({ store: hubStore() }) },
  beforeEach: forgetHubPicks,
} satisfies Meta<typeof Projects>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The open workspace's hub: the question, the idea box, and its folders at the foot. */
export const Default: Story = {};

/** A request typed and tagged with two repos, drawn as folder tags, with the checkout chip beside them. */
export const WithARequest: Story = {
  parameters: mocked({
    store: hubStore({ idea: { text: "Share the request types between @acme-web and @acme-api", repos: [SAMPLE_FOLDERS[0]!, SAMPLE_FOLDERS[1]!], files: [], focus: 0 } }),
  }),
};

/** The space's own account in the header, pinned here (the dot), its switcher open. */
export const SpaceAccount: Story = {
  parameters: mocked({
    store: hubStore({ status: { ...HUB_STATUS, capabilities: [...HUB_STATUS.capabilities, "hacct1"] } }),
    bridge: {
      ask: {
        harnessAccounts: () => ({ type: "harnessAccounts", ...view([{ ...CLAUDE, pinnedHere: true }, CODEX]) }),
        harnessAccountAction: () => ({ type: "harnessAccounts", ...view([{ ...CLAUDE, pinnedHere: true }, CODEX]) }),
      },
    },
  }),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /Claude Code is using/ }));
  },
};

/** No thread has run on any repo yet. */
export const NoThreadsYet: Story = {
  parameters: mocked({ store: hubStore({ threads: [] }) }),
};

/** A workspace with no root folder: its foot reads as a folder count. */
export const NoRoot: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, root: undefined }] }) }),
};

/** A workspace with no repos yet: the foot says so. */
export const NoProjects: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, folders: [] }], threads: [] }) }),
};

const LINKS = { ...HUB_STATUS, capabilities: [...HUB_STATUS.capabilities, "link1"] };

/** A project just made: the first request, or folders from anywhere on this computer. */
export const JustMade: Story = {
  parameters: mocked({ store: hubStore({ status: LINKS, workspaces: [{ ...SAMPLE_WORKSPACE, folders: [] }], threads: [] }) }),
};

/** A folder on a drive that is not connected, in the open list: found again or removed. */
export const FolderMissing: Story = {
  parameters: mocked({
    store: hubStore({ status: LINKS, workspaces: [{ ...SAMPLE_WORKSPACE, folders: [...SAMPLE_FOLDERS, "/Volumes/Work/invoice-tracker"], missing: ["/Volumes/Work/invoice-tracker"] }] }),
  }),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /folders/ }));
  },
};

const many = Array.from({ length: 14 }, (_, i) => `${SAMPLE_ROOT}/${i === 3 ? "a-service-whose-name-runs-on-far-longer-than-the-row-can-hold" : `service-${String(i + 1).padStart(2, "0")}`}`);

/** Many repos, in a project whose name is long. */
export const ManyProjects: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, label: "Acme platform and every service it runs on", folders: many }], threads: [] }) }),
};

/** The folders opened from the foot: a row each, Fetch all over them. */
export const FoldersOpen: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, folders: [...SAMPLE_FOLDERS, ...many] }] }) }),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /folders$/ }));
  },
};

/** The Threads home, which is no project: the question and the box alone. */
export const NoProject: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, threadsHome: true, folders: [] }], threads: [] }) }),
};

/** The Mod Space, which asks for a mod. */
export const ModSpace: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, modSpace: true }] }) }),
};

/** A folder's deck open beside the hub: its row in the folders is the chosen one. */
export const DeckOpen: Story = {
  parameters: mocked({
    store: hubStore({
      status: { ...HUB_STATUS, capabilities: [...HUB_STATUS.capabilities, "work2"] },
      hubFolder: SAMPLE_FOLDERS[0]!,
    }),
  }),
  play: FoldersOpen.play,
};

/** The engine has no workspace open. */
export const NoWorkspace: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [], workspaceDir: null }) }),
};

/** The engine has not listed the agents yet, so the model chip is not drawn. */
export const NoAgentsListed: Story = {
  parameters: mocked({ store: hubStore({ providers: [] }) }),
};

