import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn, userEvent } from "storybook/test";

import { mocked, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import { forgetHubPicks, hubStore, SAMPLE_PROVIDERS } from "../../../.storybook/samples/hub.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { picked, type Tuning } from "./providers.ts";

const open = async ({ canvasElement }: { canvasElement: HTMLElement }) => userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action='model']")!);

const claude: Tuning = { provider: "claude", model: "opus", effort: "medium" };

const meta = {
  title: "Providers/ModelPicker",
  component: ModelPicker,
  args: { tuning: claude, onPick: fn(), access: false, oneAgent: false },
  argTypes: {
    tuning: { control: "object" },
    access: { control: "boolean" },
    oneAgent: { control: "boolean" },
  },
  // The menu opens up and to the right, so the chip sits low on the right.
  decorators: [(Story) => <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "flex-end", minHeight: 520 }}><Story /></div>],
  parameters: mocked({ store: hubStore() }),
  beforeEach: forgetHubPicks,
} satisfies Meta<typeof ModelPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The chip: the agent's mark, its model and reasoning level. */
export const Default: Story = {};

/** Codex with its Fast extra on. */
export const WithBoost: Story = { args: { tuning: { provider: "codex", model: "gpt-5.5", effort: "high", boost: "fast" } } };

/** Claude Code with Ultracode on. */
export const WithUltracode: Story = { args: { tuning: { ...claude, boost: "ultracode" } } };

/** No model picked: the chip names the agent. */
export const AgentOnly: Story = { args: { tuning: { provider: "claude" } } };

/** A model the engine no longer lists still shows, by its id. */
export const UnlistedModel: Story = { args: { tuning: { provider: "claude", model: "claude-legacy-2025", effort: "low" } } };

/** No pick yet, or an agent the engine does not know: nothing is drawn. */
export const NoTuning: Story = { args: { tuning: null } };

/** The panel open: reasoning, the model list, the rail of agent tabs on the right, and the extra on the foot. */
export const Open: Story = { play: open };

/** Trying a task on several models: the chip stacks their marks, and the open list numbers each attempt. */
export const TryingSeveral: Story = {
  args: { also: [{ provider: "codex", model: "gpt-5.5", effort: "high" }, { provider: "claude", model: "sonnet", effort: "medium" }], onAlso: fn() },
};

/** The same, open on the list, with the foot offering Just one. */
export const OpenTryingSeveral: Story = { ...TryingSeveral, play: open };

/** With `access`, the foot also holds the workspace's tool approval. */
export const OpenWithAccess: Story = { args: { access: true }, play: open };

/** Asking before tools, so Ask is lit. */
export const OpenAskingBeforeTools: Story = {
  args: { access: true },
  parameters: mocked({ store: hubStore({ approvalMode: "prompt" }) }),
  play: open,
};

/** A heavy reasoning level warns that it spends more of the limits. */
export const OpenHeavyEffort: Story = { args: { tuning: { ...claude, effort: "max" } }, play: open };

/** `oneAgent`: the pick's own agent alone, no other tabs. */
export const OpenOneAgent: Story = { args: { oneAgent: true }, play: open };

/** An engine that runs only one agent's chat (no `run2`): one tab. */
export const OpenEngineRunsOneAgent: Story = {
  parameters: mocked({ store: hubStore({ status: { ...SAMPLE_STATUS, capabilities: ["wset1"] } }) }),
  play: open,
};

/** An agent with no reasoning levels has no column for them. */
export const OpenNoReasoning: Story = {
  args: { tuning: { provider: "grok", model: "grok-code" } },
  parameters: mocked({ store: hubStore({ providers: SAMPLE_PROVIDERS.map((p) => ({ ...p, installed: true })) }) }),
  play: open,
};

/** Google Antigravity: its Gemini models and the levels `agy --effort` takes, on its own tab. */
export const OpenAntigravity: Story = {
  args: { tuning: { provider: "antigravity", model: "gemini-3-pro", effort: "medium" } },
  play: open,
};

/** A tab for an agent whose CLI is not on this machine: looked at, not picked. */
export const OpenNotInstalledTab: Story = {
  play: async (context) => {
    await open(context);
    const tab = document.querySelector<HTMLElement>("[data-tab='grok']");
    if (tab) await userEvent.click(tab);
  },
};

/** The favourites tab with none starred yet. */
export const OpenFavourites: Story = {
  play: async (context) => {
    await open(context);
    const tab = document.querySelector<HTMLElement>("[data-tab='favourites']");
    if (tab) await userEvent.click(tab);
  },
};

/** A search that matches nothing. */
export const OpenSearchNoMatch: Story = {
  play: async (context) => {
    await open(context);
    await userEvent.keyboard("nothing-matches");
  },
};

/** Picks that stick, as the idea box keeps them. */
export const Interactive: Story = {
  parameters: { controls: { disable: true } },
  render: function Render(args) {
    const [tuning, setTuning] = useState<Tuning>(claude);
    return <ModelPicker access tuning={tuning} onPick={(pick) => (setTuning(picked(tuning, pick, SAMPLE_PROVIDERS)), args.onPick(pick))} />;
  },
};
