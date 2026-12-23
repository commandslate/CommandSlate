import type { Meta, StoryObj } from "@storybook/react-vite";

import { UpdateProgress } from "./UpdateArrow.tsx";

/** The update arrow's place at the foot of the space rail while an update downloads and goes in. */
const meta = {
  title: "Shell/UpdateProgress",
  component: UpdateProgress,
  decorators: [
    (Story) => (
      <div style={{ display: "flex", justifyContent: "center", paddingBlock: 16, width: 60 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof UpdateProgress>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Asked for, before the first progress report: the arc goes round. */
export const Starting: Story = { args: { download: { version: "1.8.0", phase: "downloading", fraction: null } } };

export const Downloading: Story = { args: { download: { version: "1.8.0", phase: "downloading", fraction: 0.42 } } };

export const AlmostDone: Story = { args: { download: { version: "1.8.0", phase: "downloading", fraction: 0.97 } } };

/** Downloaded; the app is swapping itself and restarts in a moment. */
export const Installing: Story = { args: { download: { version: "1.8.0", phase: "installing", fraction: 1 } } };
