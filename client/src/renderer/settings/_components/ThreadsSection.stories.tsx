import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { SAMPLE_PROVIDERS, SAMPLE_WORKSPACE, SETTINGS_STATUS, settingsColumn, workspaceSettingsAsks } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { ThreadsSection } from "./ThreadsSection.tsx";

/** Stand-ins for the engine's built-in prompts. */
const DEFAULTS = {
  thread_namer_prompt: "Name this thread in three to six words. Say what the work is, not how it went.",
  pr_text_prompt: "Write the pull request's title and body from the diff. Lead with why, then what changed.",
};

const meta = {
  title: "Settings/ThreadsSection",
  component: ThreadsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, workspaceDir: SAMPLE_WORKSPACE, providers: SAMPLE_PROVIDERS },
    bridge: { ask: workspaceSettingsAsks({}, DEFAULTS) },
  }),
} satisfies Meta<typeof ThreadsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The built-in prompts. */
export const Default: Story = {};

/** Own prompts. */
export const Customised: Story = {
  parameters: mocked({
    bridge: {
      ask: workspaceSettingsAsks(
        {
          thread_namer_prompt: "Name the thread after its ticket, then the change.",
          pr_text_prompt: "Title: the ticket and the change. Body: why, what, and how it was checked.",
        },
        DEFAULTS,
      ),
    },
  }),
};

/** The workspace's settings are still being read: every control is inert. */
export const WorkspaceLoading: Story = { parameters: mocked({ bridge: { ask: { workspaceSettings: () => undefined } } }) };

/** No workspace open. */
export const NoWorkspace: Story = { parameters: mocked({ store: { workspaceDir: null } }) };

/** A save the engine refused: a prompt of the operator's own shows its reason at the foot. */
export const SaveRefused: Story = {
  parameters: mocked({ bridge: { ask: { setWorkspaceSettings: () => ({ ok: false, reason: "The workspace's settings file is read-only." }) } } }),
  play: async ({ canvasElement }) => {
    const box = canvasElement.querySelector<HTMLTextAreaElement>('[data-setting="thread_namer_prompt"]')!;
    await waitFor(() => expect(box).toBeEnabled());
    await userEvent.clear(box);
    await userEvent.type(box, "Name the thread after its ticket.");
    await userEvent.tab();
  },
};
