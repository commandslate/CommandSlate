import type { Meta, StoryObj } from "@storybook/react-vite";

import { FORK, PARENT, sideStore } from "../../../../.storybook/fixtures/side.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { ForkMarker } from "./ForkMarker.tsx";

/** The line in a fork's conversation where its own turns begin. */
const meta = {
  title: "Chat/ForkMarker",
  component: ForkMarker,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  parameters: mocked({ store: sideStore({ threadId: FORK.id }) }),
  args: { from: { kind: "fork", threadId: PARENT.id, title: PARENT.title!, turnId: "u-3" } },
} satisfies Meta<typeof ForkMarker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The thread it came from is still there, so the line links to it. */
export const Default: Story = {};

/** That thread has been deleted: its title as it was, and no link. */
export const ParentGone: Story = { parameters: mocked({ store: sideStore({ threadId: FORK.id, threads: [FORK] }) }) };

export const LongTitle: Story = {
  args: { from: { kind: "fork", threadId: PARENT.id, title: "Move the session cache out of the request path and behind an interface the tests can replace", turnId: "u-3" } },
};
