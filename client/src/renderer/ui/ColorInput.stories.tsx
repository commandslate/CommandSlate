import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { ColorInput } from "./ColorInput.tsx";

const meta = {
  title: "UI/ColorInput",
  component: ColorInput,
  args: { value: "#7c9cff", label: "Accent", onChange: fn() },
  argTypes: {
    value: { control: "color" },
    label: { control: "text" },
    disabled: { control: "boolean" },
  },
  // Holds its own value, so a pick or typed hex shows; `onChange` still logs each one.
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <ColorInput
        {...args}
        value={value}
        onChange={(hex) => {
          setValue(hex);
          args.onChange(hex);
        }}
      />
    );
  },
} satisfies Meta<typeof ColorInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Disabled: Story = { args: { disabled: true } };

/** A value that is not hex shows as a struck chip until a colour is picked or typed. */
export const NotHexYet: Story = { args: { value: "", label: "Warmer accent" } };

/** Typing a whole hex hands it on once; a half-typed one does not. */
export const TypingHex: Story = {
  play: async ({ canvasElement, args }) => {
    const field = within(canvasElement).getByLabelText("Accent as hex");
    await userEvent.clear(field);
    await userEvent.type(field, "#e8a0");
    await expect(args.onChange).not.toHaveBeenCalled();
    await userEvent.type(field, "6b");
    await expect(args.onChange).toHaveBeenCalledWith("#e8a06b");
  },
};
