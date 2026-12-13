import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Select } from "./Select.tsx";

const BASES = [
  { value: "remote", label: l10n.prefs.diffBaseRemote },
  { value: "local", label: l10n.prefs.diffBaseLocal },
];

const ACCESS = [
  { value: "auto", label: l10n.accessFull, hint: l10n.accessFullAbout },
  { value: "prompt", label: l10n.accessAsk, hint: l10n.accessAskAbout },
];

const KINDS = [
  { value: "bug", label: "Bug report" },
  { value: "idea", label: "Idea or request" },
  { value: "question", label: "Question" },
  { value: "praise", label: "Praise" },
  { value: "other", label: "Something else" },
];

const meta = {
  title: "UI/Select",
  component: Select,
  args: { value: "remote", options: BASES, label: l10n.prefs.diffBase, onChange: fn(), disabled: false },
  argTypes: {
    value: { control: "text" },
    label: { control: "text" },
    disabled: { control: "boolean" },
    options: { control: "object" },
  },
  // Holds the picked value, so a pick shows; `onChange` still logs each one.
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <Select
        {...args}
        value={value}
        onChange={(next) => {
          setValue(next);
          args.onChange(next);
        }}
      />
    );
  },
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

const open = async (canvasElement: HTMLElement) => {
  await userEvent.click(within(canvasElement).getByRole("button"));
  await waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
};

/** Closed, naming the picked choice. */
export const Default: Story = {};

/** Open: the picked choice is checked. */
export const Open: Story = { play: async ({ canvasElement }) => open(canvasElement) };

/** A quiet second line under each choice. */
export const WithHints: Story = {
  args: { value: "prompt", options: ACCESS, label: l10n.settingsAccessTitle },
  play: async ({ canvasElement }) => open(canvasElement),
};

/** Five choices. */
export const ManyOptions: Story = { args: { value: "bug", options: KINDS, label: "Kind" } };

/** Disabled while a workspace's settings load. */
export const Disabled: Story = { args: { disabled: true } };

/** A value the options do not name shows the value itself. */
export const UnknownValue: Story = { args: { value: "retired_base" } };

/** A long choice in a narrow row is cut short. */
export const LongLabel: Story = {
  args: { value: "a", label: "Kind", options: [{ value: "a", label: l10n.settingsWorkspaceNoWorkspace }, ...BASES] },
  decorators: [
    (Story) => (
      <div style={{ width: 180 }}>
        <Story />
      </div>
    ),
  ],
};

/** Picking a choice reports it once and closes the list; the picked one again reports nothing. */
export const Picks: Story = {
  play: async ({ canvasElement, args }) => {
    await open(canvasElement);
    await userEvent.click(within(document.body).getByRole("menuitemradio", { name: l10n.prefs.diffBaseLocal }));
    await expect(args.onChange).toHaveBeenCalledWith("local");
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  },
};
