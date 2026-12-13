import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import { ABORTED, EXPLORER, MIGRATOR, QUIET, REVIEWER, UNSTREAMED } from "../../../../.storybook/samples/subAgents.tsx";
import { l10n } from "../../l10n.ts";
import { SubAgentDialog } from "./SubAgentDialog.tsx";

const ALL = [EXPLORER, REVIEWER, MIGRATOR, QUIET, UNSTREAMED, ABORTED];

const meta = {
  title: "Chat/SubAgent/SubAgentDialog",
  component: SubAgentDialog,
  args: { agents: ALL, onClose: fn() },
  argTypes: {
    agents: { control: "object" },
    initialId: { control: "select", options: [undefined, ...ALL.map((a) => a.id)] },
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SubAgentDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every agent the chat started, the first one's output beside the list. */
export const Default: Story = {};

/** Opened from a finished agent's card. */
export const OpenedOnFinished: Story = { args: { initialId: REVIEWER.id } };

export const OpenedOnFailed: Story = { args: { initialId: MIGRATOR.id } };

/** Nearly the whole window, for reading a long log. */
export const FullScreen: Story = {
  play: async () => userEvent.click(await within(document.body).findByRole("button", { name: l10n.subAgentsFullScreen })),
};

/** None running: no count in the title row. */
export const NoneRunning: Story = { args: { agents: [REVIEWER, MIGRATOR, ABORTED] } };

/** No agents yet. */
export const Empty: Story = { args: { agents: [] } };
