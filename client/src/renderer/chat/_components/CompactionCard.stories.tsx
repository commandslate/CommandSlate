import type { Meta, StoryObj } from "@storybook/react-vite";

import { message } from "../../../../.storybook/fixtures/chat.ts";
import { CompactionCard } from "./CompactionCard.tsx";

const meta = {
  title: "Chat/CompactionCard",
  component: CompactionCard,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { message: message("compaction", "", { id: "m-compact:compact", compacting: false }) },
} satisfies Meta<typeof CompactionCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The history was summarised. */
export const Done: Story = {};

/** The CLI is still summarising. */
export const Compacting: Story = { args: { message: message("compaction", "", { id: "m-running:compact", compacting: true }) } };
