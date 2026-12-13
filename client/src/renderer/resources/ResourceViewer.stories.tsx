import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import type { ResourcesReply } from "../../engine/wire.ts";
import { mocked } from "../../../.storybook/mocks/index.ts";
import { BOARD, RESOURCES } from "../../../.storybook/mocks/sampleBoard.ts";
import { groupCpu, groupMemory, type Snapshot } from "./resources.ts";
import { ResourceViewer } from "./ResourceViewer.tsx";

/** A reply's totals, as the segment's reader works them out. */
const snapOf = (reply: ResourcesReply): Snapshot => ({
  groups: reply.groups,
  cores: reply.cores,
  cpuPercent: reply.groups.reduce((n, g) => n + groupCpu(g), 0),
  memoryBytes: reply.groups.reduce((n, g) => n + groupMemory(g), 0),
  processCount: reply.groups.reduce((n, g) => n + g.processes.length, 0),
});

const meta = {
  title: "Resources/ResourceViewer",
  component: ResourceViewer,
  // The threads give an agent's group its thread's title.
  parameters: mocked({ store: BOARD }),
  args: { snap: snapOf(RESOURCES), close: fn() },
  argTypes: { snap: { control: "object" } },
  // The menu panel it opens in.
  decorators: [
    (Story) => (
      <div style={{ display: "inline-block", background: "var(--cs-surface-overlay)", border: "1px solid var(--cs-border-strong)", borderRadius: "var(--cs-radius-md)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ResourceViewer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The totals, then the app, the panes and agents, and the helpers, each with its share of the memory. */
export const Default: Story = {};

/** A group opened to its process tree, children indented under their parents. */
export const GroupOpen: Story = {
  play: async ({ canvasElement }) => {
    const group = canvasElement.querySelector<HTMLButtonElement>('[data-group="chat:t-rate"]');
    if (group) await userEvent.click(group);
  },
};

/** Before the second read: CPU needs two, so it says it is measuring. */
export const Measuring: Story = { args: { snap: null } };

/** The app alone, with nothing running under it. */
export const AppOnly: Story = { args: { snap: snapOf({ ...RESOURCES, groups: RESOURCES.groups.filter((g) => g.kind === "app") }) } };

/** A busy machine: several agents, the bars and figures at their widest. */
export const Busy: Story = {
  args: {
    snap: snapOf({
      ...RESOURCES,
      groups: [
        ...RESOURCES.groups,
        ...[1, 2, 3, 4].map((n) => ({
          id: `chat:t-${n}`,
          kind: "owned" as const,
          title: "codex",
          ownerKind: "agent" as const,
          processes: [{ pid: 700 + n, name: "codex", cpuPercent: 18 * n, memoryBytes: 420 * n * 1024 * 1024, depth: 0 }],
        })),
      ],
    }),
  },
};
