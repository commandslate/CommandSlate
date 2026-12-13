import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { KeyboardSection } from "./KeyboardSection.tsx";

const meta = {
  title: "Settings/KeyboardSection",
  component: KeyboardSection,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof KeyboardSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every shortcut at its macOS default; click a chord and press a new one to rebind it. */
export const Default: Story = {};

/** The same table off macOS, where the primary key is Ctrl. */
export const Windows: Story = { parameters: mocked({ store: { machine: { ...SAMPLE_MACHINE, platform: "win32", home: "C:\\Users\\sample" } } }) };

/** Two rebound: each shows its reset and the default it replaced; Reset all is live. */
export const Rebound: Story = { parameters: mocked({ store: { settings: { keyBindings: { commandPalette: "meta+shift+p", commit: "meta+shift+enter" } } } }) };

/** Two actions on one chord: both rows warn and name the other. */
export const Conflict: Story = { parameters: mocked({ store: { settings: { keyBindings: { showProjects: "meta+k" } } } }) };

/** Recording a chord: the row waits for the next full combination. */
export const Recording: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getAllByRole("button", { name: new RegExp(l10n.keys.actions.commandPalette) })[0]!);
  },
};

/** A key pressed without a modifier is refused in the row. */
export const NeedsModifier: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getAllByRole("button", { name: new RegExp(l10n.keys.actions.commandPalette) })[0]!);
    await userEvent.keyboard("j");
  },
};
