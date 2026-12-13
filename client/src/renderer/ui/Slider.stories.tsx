import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Slider } from "./Slider.tsx";

const meta = {
  title: "UI/Slider",
  component: Slider,
  args: { label: l10n.faceDials.eyeSize, value: 0.5, onChange: fn(), "data-dial": "eyeSize" },
  argTypes: {
    label: { control: "text" },
    value: { control: { type: "number", step: 0.01 } },
    min: { control: "number" },
    max: { control: "number" },
    step: { control: "number" },
    "data-dial": { control: "text" },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 320 }}>
        <Story />
      </div>
    ),
  ],
  // Holds the value, so the knob follows a drag; `onChange` still logs each move.
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <Slider
        {...args}
        value={value}
        onChange={(next) => {
          setValue(next);
          args.onChange(next);
        }}
      />
    );
  },
} satisfies Meta<typeof Slider>;

export default meta;
type Story = StoryObj<typeof meta>;

/** From 0 to 1 in hundredths, unless given its own range. */
export const Default: Story = {};

export const AtTheStart: Story = { args: { value: 0 } };

export const AtTheEnd: Story = { args: { value: 1 } };

/** Whole steps over its own range, labelled with its value, as Settings > Voice's thread count is. */
export const Stepped: Story = {
  args: { min: 1, max: 16, step: 1, value: 4, label: "4", "data-dial": "threads" },
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return <Slider {...args} label={String(value)} value={value} onChange={(next) => (setValue(Math.round(next)), args.onChange(next))} />;
  },
};

/** A range with nothing in it draws an empty track. */
export const EmptyRange: Story = { args: { min: 5, max: 5, value: 5 } };

/** The face builder's dials, one under another. */
export const Dials: Story = {
  parameters: { controls: { disable: true } },
  render: function Render() {
    const [face, setFace] = useState({ eyeSize: 0.5, eyeSpacing: 0.4, eyeHeight: 0.6, fidget: 0.2, reaction: 0.7 });
    return (
      <div style={{ display: "grid", gap: 10 }}>
        {(Object.keys(face) as (keyof typeof face)[]).map((name) => (
          <Slider key={name} label={l10n.faceDials[name]} value={face[name]} data-dial={name} onChange={(value) => setFace({ ...face, [name]: value })} />
        ))}
      </div>
    );
  },
};
