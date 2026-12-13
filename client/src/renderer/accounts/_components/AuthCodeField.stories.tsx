import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { userEvent, within } from "storybook/test";

import { AWAITING_BROWSER } from "../../../../.storybook/fixtures/accounts.ts";
import type { LoginStatus } from "../accounts.ts";
import { AuthCodeField } from "./AuthCodeField.tsx";

const meta = {
  title: "Accounts/AuthCodeField",
  component: AuthCodeField,
  args: { status: AWAITING_BROWSER, onSubmit: async () => true },
  decorators: [
    (Story) => (
      <div style={{ width: 340 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AuthCodeField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Dense: Story = { args: { dense: true } };

/** A paste that is not a whole code: it stays in the field, with why. */
export const BadPaste: Story = { args: { status: { ...AWAITING_BROWSER, codeError: { kind: "badPaste" } } } };

/** The CLI's own refusal of a code, in its words. */
export const CliRefused: Story = { args: { status: { ...AWAITING_BROWSER, codeError: { kind: "cli", text: "OAuth error: Invalid code" } } } };

/** A code sent: Checking until the sign-in answers; a new keystroke brings the button back. */
export const Checking: Story = {
  render: (args) => {
    const [status, setStatus] = useState<LoginStatus>(args.status);
    return (
      <AuthCodeField
        {...args}
        status={status}
        onSubmit={async () => {
          setStatus({ ...status, codeSubmitted: true });
          return true;
        }}
      />
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByRole("textbox"), "sample-code#sample-state");
    await userEvent.click(canvas.getByRole("button"));
  },
};
