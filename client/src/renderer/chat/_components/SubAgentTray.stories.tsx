import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { EXPLORER, MIGRATOR, QUIET, REVIEWER, UNSTREAMED } from "../../../../.storybook/samples/subAgents.tsx";
import { SubAgentTray } from "./SubAgentTray.tsx";

/** Settled a moment ago, so the tray still holds it; it leaves a few seconds after the story loads. */
const justDone = (agent: ChatSubAgent): ChatSubAgent => ({ ...agent, endedAt: Date.now() - 500 });

/** The tray sits above the composer and opens upward over the chat. */
const meta = {
  title: "Chat/SubAgent/SubAgentTray",
  component: SubAgentTray,
  args: { agents: [EXPLORER, QUIET], onOpenAll: fn() },
  argTypes: { agents: { control: "object" } },
  decorators: [
    (Story) => (
      <div style={{ paddingTop: 360, maxWidth: 760 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SubAgentTray>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two at work, the same kind: their jobs tell them apart. */
export const Running: Story = {};

/** One at work beside two that just settled, which can be closed. */
export const Mixed: Story = { args: { agents: [EXPLORER, justDone(REVIEWER), justDone(MIGRATOR)] } };

/** Several kinds: each chip names its agent. */
export const NamedChips: Story = { args: { agents: [EXPLORER, UNSTREAMED, justDone(REVIEWER)] } };

/** A chip's click opens its output over the strip. */
export const Opened: Story = {
  play: async ({ canvasElement }) => userEvent.click(canvasElement.querySelector("[data-part=sub-agent-tray] button")!),
};

/** Everything settled a moment ago: the count says done, and the tray goes in a few seconds. */
export const AllDone: Story = { args: { agents: [justDone(REVIEWER), justDone(MIGRATOR)] } };

/** Nothing running and nothing recent: no tray. */
export const Empty: Story = { args: { agents: [REVIEWER, MIGRATOR] } };
