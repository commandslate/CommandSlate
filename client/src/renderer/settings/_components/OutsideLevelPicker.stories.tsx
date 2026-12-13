import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { l10n } from "../../l10n.ts";
import { OutsideLevelPicker } from "./OutsideLevelPicker.tsx";

const meta = {
  title: "Settings/OutsideLevelPicker",
  component: OutsideLevelPicker,
  args: { level: "read", name: "outside-level-story", label: l10n.outside.approvalLevels, onChange: fn() },
  render: function Render(args) {
    const [level, setLevel] = useState(args.level);
    return (
      <div style={{ padding: 16, maxWidth: 420 }}>
        <OutsideLevelPicker
          {...args}
          level={level}
          onChange={(next) => {
            args.onChange(next);
            setLevel(next);
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof OutsideLevelPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Read only first and chosen, as a new agent starts. */
export const ReadOnly: Story = {};

/** Picking a level reports it. */
export const PickFull: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const full = canvas.getByRole("radio", { name: new RegExp(l10n.outside.levelFullAccess) });
    await userEvent.click(full);
    await expect(full).toBeChecked();
    await expect(args.onChange).toHaveBeenCalledWith("full");
  },
};

/** Ask each time chosen. */
export const AskEachTime: Story = { args: { level: "ask" } };
