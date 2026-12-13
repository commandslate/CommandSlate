import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChevronDown, ChevronRight, GitFork, Pencil, Settings, UserPlus } from "lucide-react";
import { useState } from "react";
import { fn } from "storybook/test";

import { l10n } from "../l10n.ts";
import { IconButton } from "./IconButton.tsx";

const meta = {
  title: "UI/IconButton",
  component: IconButton,
  args: { title: l10n.settings, "aria-label": l10n.settings, onClick: fn(), children: <Settings size={14} /> },
  argTypes: {
    title: { control: "text" },
    disabled: { control: "boolean" },
    "aria-pressed": { control: "inline-radio", options: [undefined, true, false] },
    children: { control: false },
  },
} satisfies Meta<typeof IconButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** `aria-pressed` draws it switched on. */
export const Pressed: Story = { args: { "aria-pressed": true } };

export const Disabled: Story = { args: { title: l10n.newTeammate, "aria-label": l10n.newTeammate, disabled: true, children: <UserPlus size={14} /> } };

/** A toggle that keeps its pressed state. */
export const Toggle: Story = {
  render: function Render(args) {
    const [on, setOn] = useState(false);
    return (
      <IconButton
        {...args}
        aria-pressed={on}
        onClick={(e) => {
          setOn(!on);
          args.onClick?.(e);
        }}
      />
    );
  },
};

/** A fold button, its title following the state, as the sidebar's team header does. */
export const Fold: Story = {
  render: function Render(args) {
    const [folded, setFolded] = useState(false);
    const title = folded ? l10n.scExpand : l10n.scCollapse;
    return (
      <IconButton {...args} title={title} aria-label={title} aria-expanded={!folded} onClick={() => setFolded(!folded)}>
        {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
      </IconButton>
    );
  },
};

/** A row of them, as a header's tools sit. */
export const Row: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "flex", gap: 2 }}>
      <IconButton title={l10n.rename} aria-label={l10n.rename}>
        <Pencil size={14} />
      </IconButton>
      <IconButton title={l10n.worktreesButton} aria-label={l10n.worktreesButton}>
        <GitFork size={14} />
      </IconButton>
      <IconButton title={l10n.newTeammate} aria-label={l10n.newTeammate} disabled>
        <UserPlus size={14} />
      </IconButton>
      <IconButton title={l10n.settings} aria-label={l10n.settings} aria-pressed>
        <Settings size={14} />
      </IconButton>
    </div>
  ),
};
