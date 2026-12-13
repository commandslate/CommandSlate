import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { SUB_ROW_PRESETS } from "../../sidebar/rowLayout.ts";
import { SubThreadRowsGroup } from "./SubThreadRowsGroup.tsx";

/**
 * The threads under a coordinator or a bot. The second sample is the open
 * one, so More lines' On the open one shows its extra lines alone.
 */
const meta = {
  title: "Settings/SubThreadRowsGroup",
  component: SubThreadRowsGroup,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof SubThreadRowsGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing stored: a line each, the open one with its state and branch under it. */
export const Default: Story = {};

/** Figures at the end of every title, and the state, branch and PR on every row. */
export const DetailedAlways: Story = {
  parameters: mocked({ store: { settings: { subThreadRows: { lines: SUB_ROW_PRESETS.detailed, detail: "always" } } } }),
};

export const BothThemes: Story = { ...DetailedAlways, globals: { theme: "side-by-side" } };
