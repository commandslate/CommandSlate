import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../.storybook/mocks/index.ts";
import { reviewBridge, reviewStore } from "../../.storybook/samples/review.ts";
import { App } from "./App.tsx";

/**
 * The whole window, staged for the review still (e2e/stills/staged.spec.ts):
 * a gateway pull request back from review, its comments read in the deck and
 * by the agent, which fixed them and waits to be told to push. Four spaces in
 * the list, three with their own icons.
 */
const meta = {
  title: "Stills/Review",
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

/** The review read and answered: the deck on the pull request's comments. */
export const Answered: Story = { parameters: mocked({ store: reviewStore(), bridge: reviewBridge() }) };
