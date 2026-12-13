import type { Meta, StoryObj } from "@storybook/react-vite";

import { ColorSwatch } from "./ColorSwatch.tsx";

const meta = {
  title: "UI/ColorSwatch",
  component: ColorSwatch,
  args: { color: "#5b8def", label: "Accent" },
  argTypes: {
    color: { control: "color" },
    background: { control: "color" },
    label: { control: "text" },
    size: { control: "inline-radio", options: ["small", "medium", "large"] },
  },
} satisfies Meta<typeof ColorSwatch>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** A colour that reads as text on its background: the badge passes. */
export const PassesAA: Story = { args: { color: "#1f2937", label: "Text", background: "#f8fafc" } };

/** Too faint to read as text on its background: the badge fails. */
export const FailsAA: Story = { args: { color: "#94a3b8", label: "Muted text", background: "#f1f5f9" } };

/** `#rgb` shows as `#rrggbb`. */
export const ShortHex: Story = { args: { color: "#f80", label: undefined } };

/** Anything but hex is not drawn as a colour. */
export const NotAColour: Story = { args: { color: "tomato", label: "Danger" } };

/** A palette in a row, as a theme plugin shows one; the colours used as text are measured on the background. */
export const Palette: Story = {
  render: () => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
      {[
        ["Background", "#0f1115", false],
        ["Surface", "#181b22", false],
        ["Text", "#e6e8ee", true],
        ["Muted", "#6b7280", true],
        ["Accent", "#7c9cff", true],
      ].map(([label, color, text]) => (
        <ColorSwatch key={String(label)} label={String(label)} color={String(color)} background={text ? "#0f1115" : undefined} />
      ))}
    </div>
  ),
};

export const Sizes: Story = {
  render: (args) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <ColorSwatch {...args} size="small" />
      <ColorSwatch {...args} size="medium" />
      <ColorSwatch {...args} size="large" />
    </div>
  ),
};
