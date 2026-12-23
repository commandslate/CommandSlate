import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { ROW_PRESETS } from "../../sidebar/rowLayout.ts";
import { ThreadRowsGroup } from "./ThreadRowsGroup.tsx";

/**
 * The preview follows every change: pick a layout to start from, drag a
 * part onto a side of a line, between lines or off the row, or focus one
 * and use the arrow keys.
 */
const meta = {
  title: "Settings/ThreadRowsGroup",
  component: ThreadRowsGroup,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof ThreadRowsGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing stored: one line, as the list has always drawn it. */
export const Default: Story = {};

export const TwoLines: Story = { parameters: mocked({ store: { settings: { threadRows: { lines: ROW_PRESETS.twoLines, density: "comfortable" } } } }) };

/** The most on two lines: the title with its figures, then the state, branch, model, ticket and PR under it. */
export const Detailed: Story = { parameters: mocked({ store: { settings: { threadRows: { lines: ROW_PRESETS.detailed, density: "comfortable" } } } }) };

/** Three lines: the title with its figures, the work under it, then the agent. */
export const DetailedExtended: Story = { parameters: mocked({ store: { settings: { threadRows: { lines: ROW_PRESETS.detailedExtended, density: "comfortable" } } } }) };

/** The operator's own: status under the title, figures at the end, rows packed tight. */
export const CustomCompact: Story = {
  parameters: mocked({
    store: {
      settings: {
        threadRows: {
          lines: [
            { start: ["title"], end: ["ci", "diff"] },
            { start: ["provider", "state"], end: ["time", "model"] },
          ],
          density: "compact",
        },
      },
    },
  }),
};

export const BothThemes: Story = { ...Detailed, globals: { theme: "side-by-side" } };
