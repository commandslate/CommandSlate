import type { Meta, StoryObj } from "@storybook/react-vite";
import { action } from "storybook/actions";

import { REVIEW_RUN, WIDE_RUN } from "../../../../.storybook/samples/workflows.ts";
import { agentsIn } from "../_lib/runs.ts";
import { PhaseTile } from "./PhaseTile.tsx";

const meta = {
  title: "Workflows/PhaseTile",
  component: PhaseTile,
  args: { run: REVIEW_RUN, title: "Verify", keyName: "Verify", agents: agentsIn(REVIEW_RUN, "Verify"), open: false, onToggle: action("toggle"), onOpenAgent: action("openAgent") },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 400 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PhaseTile>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

export const Open: Story = { args: { open: true } };

/** More agents than fit a glance: the status filter shows. */
export const Many: Story = { args: { run: WIDE_RUN, title: "Audit", keyName: "Audit", agents: WIDE_RUN.agents, open: true } };
