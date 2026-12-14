import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { deckFrame, explorerOf, THREAD_ID, threadStore, threadWork } from "../../../.storybook/samples/deck.tsx";
import { gitRead, PLAN_COMMIT_FIRST, shipPlan } from "../../../.storybook/samples/git.ts";
import { DASHBOARD, pluginAsks, pluginStore, OPEN_PRS, withPluginList } from "../../../.storybook/samples/plugins.tsx";
import { groupOf, lead, pluginSurface, show, type Layout } from "./_lib/layout.ts";
import { Deck } from "./Deck.tsx";

/** The engine answers for the surfaces the deck shows: Source Control's git and the Explorer's files. */
const bridge = { ask: { gitRead: gitRead(), shipPlan: shipPlan(PLAN_COMMIT_FIRST), threadWork: threadWork() } };

const withDeck = (deck: Layout, extra: Parameters<typeof threadStore>[0] = {}) =>
  mocked({
    store: threadStore({ deck, explorers: { [THREAD_ID]: explorerOf({ open: [{ repo: "acme-api", path: "src/server.ts" }], active: "acme-api/src/server.ts", tree: false }) }, ...extra }),
    bridge,
  });

const meta = {
  title: "Deck/Deck",
  component: Deck,
  decorators: [deckFrame(520, 640)],
  parameters: { layout: "centered" },
} satisfies Meta<typeof Deck>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One group, Source Control in front, with the deck's add, maximize and hide in its strip. */
export const OneGroup: Story = {
  parameters: withDeck({ kind: "group", id: "g1", tabs: ["git", "files", "turns"], active: "git" }),
};

/** The Explorer in front of the same group. */
export const ExplorerInFront: Story = {
  parameters: withDeck({ kind: "group", id: "g1", tabs: ["git", "files"], active: "files" }),
};

/** Two groups side by side; the right one is the corner and carries the deck's buttons. Both strips are on the top edge and drag the window (no `data-split`). */
export const SideBySide: Story = {
  decorators: [deckFrame(860, 640)],
  parameters: withDeck({
    kind: "split",
    across: true,
    children: [
      { kind: "group", id: "g1", tabs: ["files"], active: "files" },
      { kind: "group", id: "g2", tabs: ["git", "turns"], active: "git" },
    ],
  }),
};

/** Two groups stacked; the top one is the corner, and its strip drags the window. The lower strip is its own bar (`data-split`) and does not. */
export const Stacked: Story = {
  parameters: withDeck({
    kind: "split",
    across: false,
    children: [
      { kind: "group", id: "g1", tabs: ["git"], active: "git" },
      { kind: "group", id: "g2", tabs: ["files"], active: "files" },
    ],
  }),
};

/** The Browser beside a stack of Source Control over the Explorer: the Browser and Source Control strips run along the top and drag the window; the Explorer's, lower down, does not. */
export const StackBesideColumn: Story = {
  decorators: [deckFrame(860, 640)],
  parameters: withDeck({
    kind: "split",
    across: true,
    children: [
      { kind: "group", id: "g1", tabs: ["browser"], active: "browser" },
      {
        kind: "split",
        across: false,
        children: [
          { kind: "group", id: "g2", tabs: ["git"], active: "git" },
          { kind: "group", id: "g3", tabs: ["files"], active: "files" },
        ],
      },
    ],
  }),
};

/** Source Control over the Explorer and Turn diffs side by side: only Source Control's strip is on the top edge. */
export const ColumnsUnderGroup: Story = {
  decorators: [deckFrame(860, 640)],
  parameters: withDeck({
    kind: "split",
    across: false,
    children: [
      { kind: "group", id: "g1", tabs: ["git"], active: "git" },
      {
        kind: "split",
        across: true,
        children: [
          { kind: "group", id: "g2", tabs: ["files"], active: "files" },
          { kind: "group", id: "g3", tabs: ["turns"], active: "turns" },
        ],
      },
    ],
  }),
};

/**
 * An agent opened the Browser on a deck the operator had ordered Source
 * Control, Turn diffs, Explorer: the Browser's tab leads the strip, the
 * operator's order of the rest kept. Built by the same moves the store makes.
 */
export const AgentOpenedBrowserFirst: Story = {
  parameters: withDeck(lead(show(groupOf(["git", "turns", "files"], "git"), "browser"), "browser")),
  play: async ({ canvasElement }) => {
    await waitFor(() => {
      const tabs = [...canvasElement.querySelectorAll("[data-tab]")].map((t) => t.getAttribute("data-tab"));
      expect(tabs).toEqual(["browser", "git", "turns", "files"]);
    });
  },
};

/** Maximized: the corner's button reads Restore. */
export const Maximized: Story = {
  parameters: withDeck({ kind: "group", id: "g1", tabs: ["git", "files"], active: "git" }, { deckMax: true }),
};

/** Every surface open in a narrow deck: the tabs that do not fit fold behind the more button, and there is nothing left to add. */
export const FoldedTabs: Story = {
  decorators: [deckFrame(300, 520)],
  parameters: withDeck({ kind: "group", id: "g1", tabs: ["files", "git", "turns", "browser", "terminal"], active: "git" }),
};

/** A tab is being dragged: each group takes the drop over its body, and the deck's edges take one along the whole deck. Drag a tab over the deck to see where it lands. */
export const Dragging: Story = {
  decorators: [deckFrame(860, 640)],
  parameters: withDeck(
    {
      kind: "split",
      across: true,
      children: [
        { kind: "group", id: "g1", tabs: ["files"], active: "files" },
        { kind: "group", id: "g2", tabs: ["git"], active: "git" },
      ],
    },
    { deckDragging: "files" },
  ),
};

/** A user plugin's panel beside Source Control, as an agent's new plugin opens in its thread's deck. */
export const WithPluginPanel: Story = {
  decorators: [withPluginList, deckFrame(860, 640)],
  parameters: mocked({
    store: pluginStore({
      deck: {
        kind: "split",
        across: true,
        children: [
          { kind: "group", id: "g1", tabs: ["git"], active: "git" },
          { kind: "group", id: "g2", tabs: [pluginSurface(DASHBOARD.id), pluginSurface(OPEN_PRS.id)], active: pluginSurface(DASHBOARD.id) },
        ],
      },
    }),
    bridge: { ask: { ...bridge.ask, ...pluginAsks() } },
  }),
};

/** A deck with no surface draws nothing. */
export const NoSurface: Story = {
  parameters: withDeck(null),
};
