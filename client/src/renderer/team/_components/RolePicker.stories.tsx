import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";

import { TEAM_ROLES } from "../../../../.storybook/samples/sidebar.tsx";
import { RolePicker } from "./RolePicker.tsx";

const inForm: Decorator = (Story) => (
  <div style={{ width: 640 }}>
    <Story />
  </div>
);

/** What a new teammate starts from: one of the engine's roles, or a blank page. */
const meta = {
  title: "Team/RolePicker",
  component: RolePicker,
  decorators: [inForm],
  args: { roles: TEAM_ROLES, picked: "scoper", onPick: fn() },
  argTypes: { picked: { control: "select", options: [null, ...TEAM_ROLES.map((r) => r.key)] } },
} satisfies Meta<typeof RolePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** A blank page picked. */
export const Custom: Story = { args: { picked: null } };

/** The engine sent no roles: only the blank page. */
export const NoRoles: Story = { args: { roles: [], picked: null } };

/** A role this client has no words for reads as its key. */
export const UnknownRole: Story = { args: { roles: [...TEAM_ROLES, { ...TEAM_ROLES[0]!, key: "security-auditor", hue: 7 }], picked: "security-auditor" } };

/** Picks stick, as the form keeps them. */
export const Interactive: Story = {
  render: function Render(args) {
    const [picked, setPicked] = useState(args.picked);
    return <RolePicker roles={args.roles} picked={picked} onPick={(role) => (setPicked(role?.key ?? null), args.onPick(role))} />;
  },
};

export const BothThemes: Story = { ...Interactive, parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
