import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { threadStore } from "../../../../.storybook/samples/deck.tsx";
import { pluginAsks, pluginStore, OPEN_PRS, withPluginList } from "../../../../.storybook/samples/plugins.tsx";
import { pluginSurface, SURFACES } from "../_lib/layout.ts";
import { DeckTab } from "./DeckTab.tsx";

/** The strip a tab sits in: the deck's title-bar row. */
const inStrip: Decorator = (Story) => (
  <div style={{ display: "flex", alignItems: "center", gap: 2, height: 42, padding: "0 var(--cs-space-sm)", background: "var(--cs-bg)", border: "1px solid var(--cs-border)", borderRadius: "var(--cs-radius-lg)" }}>
    <Story />
  </div>
);

const meta = {
  title: "Deck/DeckTab",
  component: DeckTab,
  decorators: [inStrip],
  args: { surface: "git", active: true, tabs: ["git", "files"] },
  argTypes: {
    surface: { control: "select", options: SURFACES },
    active: { control: "boolean" },
    tabs: { control: "object", description: "The strip's tabs, which say which side a dragged tab lands on." },
  },
  // A click or close writes the store's deck; there is none to change here.
  parameters: { layout: "centered", ...mocked({ store: threadStore({ deck: { kind: "group", id: "g1", tabs: ["git", "files"], active: "git" } }) }) },
} satisfies Meta<typeof DeckTab>;

export default meta;
type Story = StoryObj<typeof meta>;

/** In front of its group. Point at it to show its close. */
export const Active: Story = {};

/** Behind the one in front. */
export const Behind: Story = { args: { active: false } };

export const Explorer: Story = { args: { surface: "files" } };

export const Terminal: Story = { args: { surface: "terminal", active: false } };

/** A user plugin's tab: the plugin's name and icon, from the workspace's plugin list. */
export const PluginTab: Story = {
  decorators: [withPluginList],
  args: { surface: pluginSurface(OPEN_PRS.id), tabs: ["git", pluginSurface(OPEN_PRS.id)] },
  parameters: mocked({ store: pluginStore({ deck: { kind: "group", id: "g1", tabs: ["git", pluginSurface(OPEN_PRS.id)], active: pluginSurface(OPEN_PRS.id) } }), bridge: { ask: pluginAsks() } }),
};

/** A plugin's tab before the list holds it: its id, with the default icon. */
export const PluginTabNotListed: Story = {
  args: { surface: pluginSurface("standup-notes"), tabs: ["git", pluginSurface("standup-notes")] },
  parameters: mocked({ store: pluginStore({ deck: { kind: "group", id: "g1", tabs: ["git", pluginSurface("standup-notes")], active: pluginSurface("standup-notes") } }) }),
};

/** Every surface's tab, the first in front, as one strip. */
export const EverySurface: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <>
      {SURFACES.map((surface, i) => (
        <DeckTab key={surface} surface={surface} active={i === 0} tabs={[...SURFACES]} />
      ))}
    </>
  ),
};
