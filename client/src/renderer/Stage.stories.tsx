import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../.storybook/mocks/index.ts";
import { stageBridge, stageStore, type Scene } from "../../.storybook/samples/stage.ts";
import { App } from "./App.tsx";

/**
 * The whole window, staged for the website's stills (e2e/stills/staged.spec.ts):
 * one thread bringing six repos in line with a config guideline, its plan,
 * its six pull requests and their checks. No engine and no agent, so taking
 * them costs no tokens. Each story is one moment of the thread.
 */
const meta = {
  title: "Stills/Six repos",
  component: App,
  tags: ["!test"],
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

const scene = (name: Scene): Story => ({ parameters: mocked({ store: stageStore(name), bridge: stageBridge(name) }) });

/** Six PRs open: five green, web-app's e2e failing, and the agent reading its log. */
export const Checks: Story = scene("checks");

/** web-app fixed, three merged in order, gateway going in. */
export const Merging: Story = scene("merging");

/** All six merged and the checklist ticked off. */
export const Landed: Story = scene("landed");
