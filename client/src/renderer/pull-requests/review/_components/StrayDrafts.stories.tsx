import type { Meta, StoryObj } from "@storybook/react-vite";

import { STRAY } from "../_lib/samples.ts";
import { StrayDrafts } from "./StrayDrafts.tsx";

const nothing = () => {};

/** Comments a push left without their lines. */
const meta = {
  title: "PullRequests/StrayDrafts",
  component: StrayDrafts,
  args: { comments: [STRAY], replies: [], disabled: false, onRemove: nothing, onToSummary: nothing, onRemoveReply: nothing },
} satisfies Meta<typeof StrayDrafts>;

export default meta;
type Story = StoryObj<typeof meta>;

export const One: Story = {};
export const WithReply: Story = { args: { replies: [{ discussion: "55", body: "Then the fallback can go." }] } };
