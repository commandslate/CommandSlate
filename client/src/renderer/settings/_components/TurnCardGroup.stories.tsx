import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { CARD_PRESETS } from "../../chat/_lib/turnCard.ts";
import { TurnCardGroup } from "./TurnCardGroup.tsx";

/**
 * The preview follows every change: pick a layout to start from, drag a
 * part onto a side of a line, between lines or off the card, or focus one
 * and use the arrow keys.
 */
const meta = {
  title: "Settings/TurnCardGroup",
  component: TurnCardGroup,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof TurnCardGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing stored: the summary and both buttons over the repos. */
export const Default: Story = {};

export const OneLine: Story = { parameters: mocked({ store: { settings: { turnCard: { lines: CARD_PRESETS.oneLine, density: "comfortable" } } } }) };

export const Minimal: Story = { parameters: mocked({ store: { settings: { turnCard: { lines: CARD_PRESETS.minimal, density: "comfortable" } } } }) };

/** The operator's own: the bar beside the figures, the buttons on a line of their own, packed tight. */
export const CustomCompact: Story = {
  parameters: mocked({
    store: {
      settings: {
        turnCard: {
          lines: [
            { start: ["summary"], end: ["count", "bar"] },
            { start: ["repos"], end: [] },
            { start: [], end: ["turn", "changes"] },
          ],
          density: "compact",
        },
      },
    },
  }),
};

export const BothThemes: Story = { ...Default, globals: { theme: "side-by-side" } };
