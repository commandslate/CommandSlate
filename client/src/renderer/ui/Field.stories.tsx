import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Field } from "./Field.tsx";

const meta = {
  title: "UI/Field",
  component: Field,
  args: { placeholder: l10n.searchPlaceholder, onChange: fn(), onBlur: fn(), onKeyDown: fn() },
  argTypes: {
    placeholder: { control: "text" },
    defaultValue: { control: "text" },
    disabled: { control: "boolean" },
    type: { control: "select", options: ["text", "email", "search", "password", "number"] },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 320 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Field>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Empty, showing its placeholder. */
export const Default: Story = {};

export const WithText: Story = { args: { defaultValue: "Sample thread" } };

export const Disabled: Story = { args: { defaultValue: "Sample thread", disabled: true } };

export const Email: Story = { args: { type: "email", placeholder: "Email for a reply (optional)" } };

/** Text longer than the field scrolls inside it. */
export const LongText: Story = { args: { defaultValue: "/Users/sample/Workspaces/acme/services/acme-api/src/handlers/very/deeply/nested/folder/index.ts" } };

/** Focused on mount, as a rename does. */
export const Focused: Story = { args: { autoFocus: true, defaultValue: "Sample thread" } };
