import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { DEFAULT_DIFF_LOOK, DIFF_PRESETS } from "../../ui/diffLook.ts";
import { ChatDiffsGroup } from "./ChatDiffsGroup.tsx";

/** The preview follows every change: pick a look to start from, then set each part. */
const meta = {
  title: "Settings/ChatDiffsGroup",
  component: ChatDiffsGroup,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof ChatDiffsGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing stored: signs, no numbers, as a chat has always drawn a diff. */
export const Default: Story = {};

export const Numbered: Story = { parameters: mocked({ store: { settings: { chatDiffs: { ...DEFAULT_DIFF_LOOK, ...DIFF_PRESETS.numbered } } } }) };

/** Numbers, bars, the code coloured and wrapped, the headers left out. */
export const Rich: Story = { parameters: mocked({ store: { settings: { chatDiffs: { ...DEFAULT_DIFF_LOOK, ...DIFF_PRESETS.rich } } } }) };

/** The operator's own: packed tight and short, so the preview scrolls. */
export const CustomCompact: Story = {
  parameters: mocked({ store: { settings: { chatDiffs: { numbers: true, marks: "signs", colors: true, wrap: false, headers: true, density: "compact", height: "short" } } } }),
};

export const BothThemes: Story = { ...Rich, globals: { theme: "side-by-side" } };
