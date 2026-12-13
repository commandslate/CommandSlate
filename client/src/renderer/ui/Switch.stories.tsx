import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Switch } from "./Switch.tsx";

const meta = {
  title: "UI/Switch",
  component: Switch,
  args: { on: false, label: l10n.prefs.autoUpdate, onChange: fn(), disabled: false, "data-setting": "autoUpdateOnStart" },
  argTypes: {
    on: { control: "boolean" },
    label: { control: "text" },
    disabled: { control: "boolean" },
    "data-setting": { control: "text" },
  },
  // Holds its own state, so a click shows; `onChange` still logs each one.
  render: function Render(args) {
    const [on, setOn] = useState(args.on);
    return (
      <Switch
        {...args}
        on={on}
        onChange={(next) => {
          setOn(next);
          args.onChange(next);
        }}
      />
    );
  },
} satisfies Meta<typeof Switch>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Off: Story = {};

export const On: Story = { args: { on: true } };

export const DisabledOff: Story = { args: { disabled: true } };

export const DisabledOn: Story = { args: { on: true, disabled: true } };

/** A click flips it and reports the new value. */
export const Flipped: Story = {
  play: async ({ canvasElement, args }) => {
    const control = within(canvasElement).getByRole("switch", { name: args.label });
    await userEvent.click(control);
    await expect(control).toHaveAttribute("aria-checked", "true");
    await expect(args.onChange).toHaveBeenCalledWith(true);
  },
};

/** Settings rows, the switch at each row's far end. */
export const InRows: Story = {
  parameters: { controls: { disable: true } },
  render: function Render() {
    const [values, setValues] = useState({ terminalLigatures: true, terminalCursorBlink: false });
    const labels = { terminalLigatures: l10n.prefs.terminalLigatures, terminalCursorBlink: l10n.prefs.cursorBlink };
    return (
      <div style={{ display: "grid", gap: 10, width: 360 }}>
        {(Object.keys(values) as (keyof typeof values)[]).map((key) => (
          <div key={key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span>{labels[key]}</span>
            <Switch on={values[key]} label={labels[key]} data-setting={key} onChange={(on) => setValues({ ...values, [key]: on })} />
          </div>
        ))}
      </div>
    );
  },
};
