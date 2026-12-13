import type { Meta, StoryObj } from "@storybook/react-vite";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckFrame, explorerOf, THREAD_ID, threadStore, threadWork } from "../../../../.storybook/samples/deck.tsx";
import { gitRead, PLAN_OPEN_PR, shipPlan } from "../../../../.storybook/samples/git.ts";
import { pluginAsks, pluginStore, OPEN_PRS, withPluginList } from "../../../../.storybook/samples/plugins.tsx";
import { pluginSurface, type Group } from "../_lib/layout.ts";
import { DeckGroup } from "./DeckGroup.tsx";

const bridge = { ask: { gitRead: gitRead(), shipPlan: shipPlan(PLAN_OPEN_PR), threadWork: threadWork() } };

/** The group as the store's deck too, so the corner's add menu offers what is not open. */
const seeded = (group: Group, extra: Parameters<typeof threadStore>[0] = {}) =>
  mocked({ store: threadStore({ deck: group, explorers: { [THREAD_ID]: explorerOf({ expanded: ["acme-api/src"] }) }, ...extra }), bridge });

const GIT: Group = { kind: "group", id: "g1", tabs: ["git", "files", "turns"], active: "git" };

const meta = {
  title: "Deck/DeckGroup",
  component: DeckGroup,
  decorators: [deckFrame(480, 600)],
  args: { group: GIT, corner: true },
  argTypes: {
    corner: { control: "boolean", description: "The deck's top right group, whose strip carries add, maximize and hide." },
    group: { control: "object" },
  },
  parameters: { layout: "centered", ...seeded(GIT) },
} satisfies Meta<typeof DeckGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The corner group: its tabs, then add, maximize and hide. */
export const Corner: Story = {};

/** A group beside the corner: its tabs only. */
export const NotCorner: Story = { args: { corner: false } };

/** The Explorer in front, its tree open on acme-api. */
export const ExplorerInFront: Story = {
  args: { group: { ...GIT, active: "files" } },
  parameters: seeded({ ...GIT, active: "files" }),
};

/** The corner's add menu, open on the surfaces not in the deck. */
export const AddMenuOpen: Story = {
  play: clickFirst('[data-action="deck-add"]'),
};

/** Every surface open: nothing to add, so the add button goes. */
export const AllOpen: Story = {
  args: { group: { kind: "group", id: "g1", tabs: ["files", "git", "turns", "browser", "terminal"], active: "git" } },
  parameters: seeded({ kind: "group", id: "g1", tabs: ["files", "git", "turns", "browser", "terminal"], active: "git" }),
};

/** Too narrow for its tabs: the rest fold behind the more button, the one in front always out. */
export const Folded: Story = {
  decorators: [deckFrame(260, 480)],
  args: { group: { kind: "group", id: "g1", tabs: ["files", "git", "turns", "browser", "terminal"], active: "git" } },
  parameters: seeded({ kind: "group", id: "g1", tabs: ["files", "git", "turns", "browser", "terminal"], active: "git" }),
};

/** The folded tabs' menu, open. */
export const FoldedMenuOpen: Story = {
  ...Folded,
  // The more button shows once the strip has measured its tabs.
  play: clickFirst('[data-action="deck-more"]'),
};

/** Maximized: the corner's button reads Restore. */
export const Maximized: Story = { parameters: seeded(GIT, { deckMax: true }) };

/** A tab is being dragged: the body takes the drop, and shows where it lands once dragged over. */
export const Dragging: Story = { parameters: seeded(GIT, { deckDragging: "files" }) };

const WITH_PLUGIN: Group = { kind: "group", id: "g1", tabs: ["git", pluginSurface(OPEN_PRS.id)], active: pluginSurface(OPEN_PRS.id) };

/** A user plugin's panel in front: its tab wears the plugin's name and icon, and the body is the plugin drawn from the engine. */
export const PluginPanelInFront: Story = {
  decorators: [withPluginList],
  args: { group: WITH_PLUGIN },
  parameters: mocked({ store: pluginStore({ deck: WITH_PLUGIN }), bridge: { ask: { ...bridge.ask, ...pluginAsks() } } }),
};

/** The add menu on a thread offers the workspace's plugins that are on and not in the deck, after the built-in surfaces. */
export const AddMenuOffersPlugins: Story = {
  decorators: [withPluginList],
  parameters: mocked({ store: pluginStore({ deck: GIT }), bridge: { ask: { ...bridge.ask, ...pluginAsks() } } }),
  play: clickFirst('[data-action="deck-add"]'),
};
