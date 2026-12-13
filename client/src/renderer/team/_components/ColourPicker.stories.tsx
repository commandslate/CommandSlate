import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";

import { ColourPicker } from "./ColourPicker.tsx";

/** The eight teammate colours; the picked one is boxed. */
const meta = {
  title: "Team/ColourPicker",
  component: ColourPicker,
  args: { hue: 0, onPick: fn() },
  argTypes: { hue: { control: { type: "range", min: 0, max: 7, step: 1 } } },
} satisfies Meta<typeof ColourPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The first colour picked; set `hue` in Controls to move it. */
export const Default: Story = {};

export const LastColour: Story = { args: { hue: 7 } };

/** It keeps what is clicked, as the teammate form does. */
export const Interactive: Story = {
  render: function Render(args) {
    const [hue, setHue] = useState(args.hue);
    return <ColourPicker hue={hue} onPick={(next) => (setHue(next), args.onPick(next))} />;
  },
};

export const BothThemes: Story = { ...Interactive, parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
