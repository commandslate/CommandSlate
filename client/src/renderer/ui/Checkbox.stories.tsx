import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Checkbox } from "./Checkbox.tsx";

const meta = {
  title: "UI/Checkbox",
  component: Checkbox,
  args: { checked: false, children: l10n.closeThreadDestroyHistory, onChange: fn(), "data-action": "destroy-history" },
  argTypes: {
    checked: { control: "boolean" },
    children: { control: "text" },
    "data-action": { control: "text" },
  },
  // The box holds its own tick, so a click shows; `onChange` still logs each one.
  render: function Render(args) {
    const [checked, setChecked] = useState(args.checked);
    return (
      <Checkbox
        {...args}
        checked={checked}
        onChange={(next) => {
          setChecked(next);
          args.onChange(next);
        }}
      />
    );
  },
} satisfies Meta<typeof Checkbox>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Unchecked: Story = {};

export const Checked: Story = { args: { checked: true } };

/** A click ticks it and reports the new value. */
export const Toggled: Story = {
  play: async ({ canvasElement, args }) => {
    const box = within(canvasElement).getByRole("checkbox");
    await userEvent.click(box);
    await expect(box).toHaveAttribute("aria-checked", "true");
    await expect(args.onChange).toHaveBeenCalledWith(true);
  },
};

/** Long words wrap beside the box. */
export const LongLabel: Story = {
  args: { children: l10n.voice.suppressNonSpeech },
  decorators: [
    (Story) => (
      <div style={{ width: 180 }}>
        <Story />
      </div>
    ),
  ],
};

/** Two together, as Settings > Voice sets them. */
export const Group: Story = {
  parameters: { controls: { disable: true } },
  render: function Render() {
    const [retry, setRetry] = useState(true);
    const [suppress, setSuppress] = useState(false);
    return (
      <div style={{ display: "grid", gap: 8 }}>
        <Checkbox checked={retry} onChange={setRetry} data-action="retry-decode">
          {l10n.voice.retryDecode}
        </Checkbox>
        <Checkbox checked={suppress} onChange={setSuppress} data-action="suppress-non-speech">
          {l10n.voice.suppressNonSpeech}
        </Checkbox>
      </div>
    );
  },
};
