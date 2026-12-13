import type { Meta, StoryObj } from "@storybook/react-vite";

import type { Change } from "../_lib/patch.ts";
import { ChangeLetter } from "./ChangeLetter.tsx";

const CHANGES: Change[] = ["added", "modified", "renamed", "deleted"];

const meta = {
  title: "TurnDiffs/ChangeLetter",
  component: ChangeLetter,
  args: { change: "modified" },
  argTypes: { change: { control: "inline-radio", options: CHANGES } },
} satisfies Meta<typeof ChangeLetter>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Modified: Story = {};
export const Added: Story = { args: { change: "added" } };
export const Renamed: Story = { args: { change: "renamed" } };
export const Deleted: Story = { args: { change: "deleted" } };

/** Each letter, with its word on hover; try a colour-vision mode in the toolbar, as the letter must read without colour. */
export const All: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "flex", gap: 12 }}>
      {CHANGES.map((change) => (
        <ChangeLetter key={change} change={change} />
      ))}
    </div>
  ),
};
