import type { Meta, StoryObj } from "@storybook/react-vite";

import { message } from "../../../../.storybook/fixtures/chat.ts";
import { ErrorMessage } from "./ErrorMessage.tsx";

const meta = {
  title: "Chat/ErrorMessage",
  component: ErrorMessage,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { message: message("error", "API Error: 529 Overloaded. The service is busy; try again in a moment.", { fatal: true }) },
} satisfies Meta<typeof ErrorMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** The account reached its usage limit. */
export const UsageLimit: Story = { args: { message: message("error", "Claude usage limit reached. Your limit resets at 5pm.", { limit: true, fatal: true }) } };

/** A long CLI message wraps under its icon. */
export const Long: Story = {
  args: {
    message: message(
      "error",
      "Error: spawn claude ENOENT. The CLI was not found on PATH (/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/Users/sample/.local/bin). Install it, or set its path in Settings, then send the message again.",
    ),
  },
};
