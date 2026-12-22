import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";
import { userEvent, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { POINTS_PLUGIN } from "../../../../.storybook/samples/plugins.tsx";
import { l10n } from "../../l10n.ts";
import { putPlugins } from "../../plugins/_lib/plugins.ts";
import { SidebarSection } from "./SidebarSection.tsx";

const pagePlugin = (id: string, name: string, title: string, enabled: boolean) => ({
  ...POINTS_PLUGIN,
  manifest: { ...POINTS_PLUGIN.manifest, id, name, contributes: { pages: [{ id: "main", title }] } },
  enabled,
});

/** Two plugins with a page each, one of them off; gone after the story. */
const withPagePlugins: Decorator = (Story) => {
  putPlugins({ installed: [pagePlugin("issues", "Issues", "Issues", true), pagePlugin("ideas", "Research Ideas", "Ideas", false)], stalled: {} });
  useEffect(() => () => putPlugins({ installed: null }), []);
  return <Story />;
};

const meta = {
  title: "Settings/SidebarSection",
  component: SidebarSection,
  decorators: [settingsColumn, withPagePlugins],
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof SidebarSection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Every picker off its default: each has its dot and Reset, and a hand-made layout reads Custom. */
export const Changed: Story = {
  parameters: mocked({
    store: {
      settings: {
        sidebarRows: [],
        threadRows: { v: 2, density: "compact", lines: [{ start: ["title"], end: ["time"] }] },
        threadRowFill: "card",
        subThreadRows: { detail: "always", lines: [{ start: ["title"], end: ["agentState"] }] },
      },
    },
  }),
};

/** The thread rows' parts editor unfolded. */
export const Arranging: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getAllByRole("button", { name: l10n.prefs.threadRows.arrange })[0]!);
  },
};

export const BothThemes: Story = { globals: { theme: "side-by-side" } };
