import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { PrivacySection } from "./PrivacySection.tsx";

const meta = {
  title: "Settings/PrivacySection",
  component: PrivacySection,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: { ...appSettingsAsks, stats: () => undefined } } }),
} satisfies Meta<typeof PrivacySection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Screen sharing, then Diagnostics, with the event log folded under Advanced at the bottom. */
export const Default: Story = {};

/** The event log on: changed, so the fold carries the dot. */
export const AllOn: Story = { parameters: mocked({ store: { settings: { eventLogEnabled: true } } }) };

/** Advanced opened: the event log's line says what it writes, and that nothing is sent. */
export const EventLogOpen: Story = {
  parameters: mocked({ store: { settings: { eventLogEnabled: true } } }),
  play: async ({ canvasElement }) => {
    // The fold's changed dot is part of its name, so the name only starts with Advanced.
    await userEvent.click(within(canvasElement).getByRole("button", { name: new RegExp(`^${l10n.settingsAdvanced}`) }));
  },
};

/** The engine refused the change: its reason shows under the page. */
export const SaveRefused: Story = {
  parameters: mocked({ store: { settings: { eventLogEnabled: true } }, bridge: { ask: { setSettings: () => ({ ok: false, reason: "settings.json is read-only." }) } } }),
  play: async (context) => {
    await EventLogOpen.play?.(context);
    await userEvent.click(within(context.canvasElement).getByRole("switch", { name: l10n.prefs.eventLogTitle }));
  },
};
