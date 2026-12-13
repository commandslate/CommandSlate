import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, waitFor } from "storybook/test";

import { mocked, SAMPLE_MACHINE, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import { rootFoldersReply, WORKSPACES_ROOT, workspacesRootReply } from "../../../.storybook/samples/hub.tsx";
import { NewSpaceDialog } from "./NewSpaceDialog.tsx";

const meta = {
  title: "Workspaces/NewSpaceDialog",
  component: NewSpaceDialog,
  args: { onClose: fn() },
  parameters: mocked({
    store: { machine: SAMPLE_MACHINE, status: { ...SAMPLE_STATUS, capabilities: ["wsicon1", "pname1"] } },
    bridge: {
      ask: {
        workspacesRoot: () => workspacesRootReply(),
        rootFolders: (body) => rootFoldersReply(body.root ?? WORKSPACES_ROOT),
        nameProject: () => ({ type: "projectNames", names: ["PixelForge", "Credit Studio", "Lumen", "Frame Jar"] }),
      },
    },
  }),
} satisfies Meta<typeof NewSpaceDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const found = <T extends Element>(selector: string) => waitFor(() => document.querySelector<T>(selector) ?? Promise.reject(new Error(`no ${selector} yet`)));

/** New project from the sidebar: step 1, what to build, or code already here, or nothing yet. */
export const Name: Story = {};

/** What to build sent: its name, with the quick model's suggestions, the first filled in. */
export const Naming: Story = {
  play: async () => {
    await userEvent.type(await found<HTMLTextAreaElement>("[data-action='idea']"), "a credits-based AI image and video app{Enter}");
    await waitFor(() => (document.querySelector<HTMLInputElement>("[data-field='project-name']")?.value === "PixelForge" ? undefined : Promise.reject(new Error("no names yet"))));
  },
};

/** From code already here: named Acme, whose folder is there already, so its repos are found. */
export const Repos: Story = {
  play: async () => {
    await userEvent.click(await found("[data-action='space-from-folders']"));
    await userEvent.type(await found<HTMLInputElement>("[data-field='project-name']"), "Acme{Enter}");
  },
};
