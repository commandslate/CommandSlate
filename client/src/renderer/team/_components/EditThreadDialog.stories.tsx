import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { SAMPLE_FOLDERS } from "../../../../.storybook/samples/hub.tsx";
import { EditThreadDialog } from "./EditThreadDialog.tsx";

/** Edit first on a teammate's proposed thread: title, repo, branch and brief, then Create and start. */
const meta = {
  title: "Team/EditThreadDialog",
  component: EditThreadDialog,
  parameters: { layout: "fullscreen" },
  args: {
    proposal: {
      title: "Retry webhook deliveries with backoff",
      branch: "feature/webhook-retries",
      brief: "Deliveries that time out are dropped today. Retry them up to five times with exponential backoff.",
    },
    folders: SAMPLE_FOLDERS,
    folder: SAMPLE_FOLDERS[0] ?? null,
    onStart: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof EditThreadDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** No branch named: the thread's title gives it. */
export const NoBranch: Story = { args: { proposal: { title: "Tidy the settings forms", brief: "Move the last two screens to the new form library." } } };
