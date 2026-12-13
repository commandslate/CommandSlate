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

/** The open workspace's hub: its name and root, the idea box, and a row per repo with its open threads. */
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

/** A workspace with no root folder reads as a project count. */
export const NoRoot: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, root: undefined }] }) }),
};

/** A workspace with no repos yet: no rows. */
export const NoProjects: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, folders: [] }], threads: [] }) }),
};

const many = Array.from({ length: 14 }, (_, i) => `${SAMPLE_ROOT}/${i === 3 ? "a-service-whose-name-runs-on-far-longer-than-the-row-can-hold" : `service-${String(i + 1).padStart(2, "0")}`}`);

/** Many repos, one with a name too long for its row. */
export const ManyProjects: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [{ ...SAMPLE_WORKSPACE, label: "Acme platform and every service it runs on", folders: many }], threads: [] }) }),
};

/**
 * A row's deck open beside the hub, the row's own New thread beside the
 * name. Narrow the canvas to see the rows go compact.
 */
export const DeckOpen: Story = {
  parameters: mocked({
    store: hubStore({
      status: { ...HUB_STATUS, capabilities: [...HUB_STATUS.capabilities, "work2"] },
      hubFolder: SAMPLE_FOLDERS[0]!,
    }),
  }),
};

/** The engine has no workspace open. */
export const NoWorkspace: Story = {
  parameters: mocked({ store: hubStore({ workspaces: [], workspaceDir: null }) }),
};

/** The engine has not listed the agents yet, so the model chip is not drawn. */
export const NoAgentsListed: Story = {
  parameters: mocked({ store: hubStore({ providers: [] }) }),
};

