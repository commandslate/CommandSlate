import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { TERMINAL_FONT_SIZES } from "../../lib/settings.ts";
import { TerminalSection } from "./TerminalSection.tsx";

const meta = {
  title: "Settings/TerminalSection",
  component: TerminalSection,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof TerminalSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every setting at its default; the size steps, the selects and the switches move. */
export const Default: Story = {};

/** A bigger size, so Reset to default shows; ligatures on in the sample. */
export const Customised: Story = {
  parameters: mocked({
    store: { settings: { terminalFontSize: 16, terminalFontFamily: "JetBrains Mono", terminalLigatures: true, terminalCursorStyle: "bar", terminalCursorBlink: false } },
  }),
};

/** At the smallest size: the minus step is inert. */
export const SmallestSize: Story = { parameters: mocked({ store: { settings: { terminalFontSize: TERMINAL_FONT_SIZES.min } } }) };

/** At the largest size: the plus step is inert. */
export const LargestSize: Story = { parameters: mocked({ store: { settings: { terminalFontSize: TERMINAL_FONT_SIZES.max } } }) };

/** A hand-set family not in the list stays offered. */
export const HandSetFamily: Story = { parameters: mocked({ store: { settings: { terminalFontFamily: "Berkeley Mono" } } }) };

/** Runs stay open on exit. */
export const SwitchesOff: Story = { parameters: mocked({ store: { settings: { closeAgentRunsOnExit: false } } }) };
