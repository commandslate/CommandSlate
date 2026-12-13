import type { Meta, StoryObj } from "@storybook/react-vite";

import { message } from "../../../../.storybook/fixtures/chat.ts";
import { RelayMessage } from "./RelayMessage.tsx";

const meta = {
  title: "Chat/RelayMessage",
  component: RelayMessage,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { message: message("relay", "The API side is merged. Pick up the login page change from acme-web's main.") },
} satisfies Meta<typeof RelayMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** From another agent. */
export const Default: Story = {};

/** From the phone: short. */
export const Short: Story = { args: { message: message("relay", "Ship it") } };

export const Long: Story = {
  args: {
    message: message(
      "relay",
      "Before you go on: the staging database was reset this morning, so any session you saw in the logs before 09:00 is gone. Re-run the refresh test against a new account, and leave the old cookie reader alone until the web side has stopped calling it.",
    ),
  },
};
