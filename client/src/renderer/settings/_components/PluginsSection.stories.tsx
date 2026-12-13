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

/** Every built-in plugin on, each switch live. */
export const Default: Story = {};

/** The deploy plugins switched off. */
export const DeployPluginsOff: Story = { parameters: mocked({ store: { settings: { disabledDeployPlugins: ["cloudflare", "vercel"] } } }) };

/** A workspace open whose agents made panels: they list under the built-in plugins (Settings/UserPluginsGroup has each state). */
export const WithUserPlugins: Story = {
  decorators: [withPluginList],
  parameters: mocked({
    store: pluginStore({ status: { ...SETTINGS_STATUS, capabilities: [...(SETTINGS_STATUS.capabilities ?? []), "plugin1"] }, settings: {} }),
    bridge: { ask: { ...appSettingsAsks, ...pluginAsks(SAMPLE_PLUGINS.slice(0, 3), [BROKEN_SUMMARY]) } },
  }),
};
