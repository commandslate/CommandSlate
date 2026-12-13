import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { ThemePair } from "./ThemePair.tsx";

/** At a theme card's width in Settings. */
const asCard: Decorator = (Story) => (
  <div style={{ width: 150 }}>
    <Story />
  </div>
);

/**
 * One built-in theme in Settings > Appearance: its light side on the left and
 * its dark side on the right, each in its own colours. Click a half to wear
 * that side.
 */
const meta = {
  title: "Settings/ThemePair",
  component: ThemePair,
  decorators: [asCard],
  args: { tile: "netrunner", label: "Netrunner", light: "netrunner-light", dark: "netrunner", picked: null, onPick: fn() },
  argTypes: { picked: { control: "inline-radio", options: [null, "light", "dark"] } },
} satisfies Meta<typeof ThemePair>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Neither side worn. */
export const Default: Story = {};

export const LightWorn: Story = { args: { picked: "light" } };

export const DarkWorn: Story = { args: { picked: "dark" } };

/** Default's sides are Light and Carbon. */
export const DefaultTheme: Story = { args: { tile: "default", label: "Default", light: "light", dark: "carbon", picked: "dark" } };
