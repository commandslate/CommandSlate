import type { Meta, StoryObj } from "@storybook/react-vite";

import { AT } from "../../../../.storybook/fixtures/chat.ts";
import { MessageActions } from "./MessageActions.tsx";

const meta = {
  title: "Chat/MessageActions",
  component: MessageActions,
  // A message around them: they are faint until it is hovered.
  decorators: [
    (Story) => (
      <div data-message="assistant" style={{ maxWidth: 760, padding: 8 }}>
        {Story()}
      </div>
    ),
  ],
  args: { id: "m-sample", text: "Done. Both tests pass.", at: AT, align: "left", listen: true },
  argTypes: { align: { control: "inline-radio", options: ["left", "right"] }, listen: { control: "boolean" }, at: { control: "date" } },
} satisfies Meta<typeof MessageActions>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Under an agent's reply: copy, read aloud, and the time. Hover the frame to see them at full strength. */
export const Assistant: Story = {};

/** Under the operator's message: copy and the time, against the right edge, with no read aloud. */
export const User: Story = { args: { align: "right", listen: false } };
