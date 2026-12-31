import type { Meta, StoryObj } from "@storybook/react-vite";

import { VoiceLine } from "./VoiceLine.tsx";

const meta = { title: "Chat/VoiceLine", component: VoiceLine, args: { text: "Hello, I can hear you. Both bits of work are still going." } } satisfies Meta<typeof VoiceLine>;
export default meta;
type Story = StoryObj<typeof meta>;

/** One thing the voice said. */
export const Short: Story = {};

/** A longer reply wraps under itself, with the mark on its first line. */
export const Long: Story = {
  args: { text: "The settings tidy-up is finished, and the app is running on it. The setup choice now has two options, and each one sets the model and the voice together, so there is far less to pick through before your first call." },
};
