import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { TextArea } from "./TextArea.tsx";

const meta = {
  title: "UI/TextArea",
  component: TextArea,
  args: { placeholder: "What happened?", "aria-label": "Message", onChange: fn(), onBlur: fn() },
  argTypes: {
    placeholder: { control: "text" },
    defaultValue: { control: "text" },
    rows: { control: { type: "number", min: 1 } },
    disabled: { control: "boolean" },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 420 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TextArea>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Three rows unless given its own. */
export const Default: Story = {};

export const WithText: Story = { args: { defaultValue: "The sample list does not refresh after a rename.\nIt shows the old name until the window is reopened." } };

/** A prompt editor's height. */
export const Tall: Story = { args: { rows: 10, defaultValue: "You are a careful reviewer.\n\nRead the diff, then list what could break." } };

export const Disabled: Story = { args: { defaultValue: "Sample notes", disabled: true } };

/** More text than rows: it scrolls. */
export const Overflowing: Story = {
  args: { defaultValue: Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the sample notes.`).join("\n") },
};
