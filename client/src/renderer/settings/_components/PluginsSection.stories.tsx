import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { BROKEN_SUMMARY, pluginAsks, pluginStore, SAMPLE_PLUGINS, withPluginList } from "../../../../.storybook/samples/plugins.tsx";
import { PluginsSection } from "./PluginsSection.tsx";

const meta = {
  title: "Settings/PluginsSection",
  component: PluginsSection,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof PluginsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No workspace open: nothing installed, no panels. */
export const Default: Story = {};

/** A workspace open whose agents made panels (Settings/UserPluginsGroup has each state). */
export const WithUserPlugins: Story = {
  decorators: [withPluginList],
  parameters: mocked({
    store: pluginStore({ status: { ...SETTINGS_STATUS, capabilities: [...(SETTINGS_STATUS.capabilities ?? []), "plugin1"] }, settings: {} }),
    bridge: { ask: { ...appSettingsAsks, ...pluginAsks(SAMPLE_PLUGINS.slice(0, 3), [BROKEN_SUMMARY]) } },
  }),
};
