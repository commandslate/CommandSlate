import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { hubStore } from "../../../../.storybook/samples/hub.tsx";
import { l10n } from "../../l10n.ts";
import { ModelSwitchMarker } from "./ModelSwitchMarker.tsx";

/**
 * The line under the first message that went to the agent on a new model or
 * reasoning level. Every agent's chat gets it: the engine names what the turn
 * went out on, in the agent's own ids, and the line words them.
 */
const meta = {
  title: "Chat/ModelSwitchMarker",
  component: ModelSwitchMarker,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  parameters: mocked({ store: hubStore() }),
  args: { switched: { provider: "claude", model: "sonnet", effort: "high" } },
  argTypes: { switched: { control: "object" } },
} satisfies Meta<typeof ModelSwitchMarker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Claude Code moved to another model and level: `/model` and `/effort` went in ahead of the turn. */
export const ClaudeCode: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(l10n.modelSwitch.both("Sonnet", l10n.efforts.high))).toBeVisible();
  },
};

/** Codex takes the pick with each turn. */
export const Codex: Story = { args: { switched: { provider: "codex", model: "gpt-5.5-mini", effort: "low" } } };

/** Grok starts each turn's process on the pick. */
export const Grok: Story = { args: { switched: { provider: "grok", model: "grok-code" } } };

/** Antigravity sets the pick on the session each turn opens. */
export const Antigravity: Story = { args: { switched: { provider: "antigravity", model: "gemini-3-flash", effort: "xhigh" } } };

/** Only the model changed. */
export const ModelOnly: Story = {
  args: { switched: { provider: "claude", model: "haiku" } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(l10n.modelSwitch.model("Haiku"))).toBeVisible();
  },
};

/** Only the reasoning level changed. */
export const EffortOnly: Story = {
  args: { switched: { provider: "claude", effort: "max" } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(l10n.modelSwitch.effort(l10n.efforts.max))).toBeVisible();
  },
};

/** A model the engine does not list reads as the id the CLI took. */
export const UnlistedModel: Story = { args: { switched: { provider: "claude", model: "fable" } } };
