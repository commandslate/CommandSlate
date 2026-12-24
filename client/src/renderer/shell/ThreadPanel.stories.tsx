import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";


import { mocked } from "../../../.storybook/mocks/index.ts";
import { API, BOARD, READY, sampleThreadWork } from "../../../.storybook/mocks/sampleBoard.ts";
import { gitRead } from "../../../.storybook/samples/git.ts";
import type { Layout } from "../deck/_lib/layout.ts";
import { ThreadPanel } from "./ThreadPanel.tsx";

/** The deck with the Explorer in front and Turn diffs and Source Control behind it. */
const DECK: Layout = { kind: "group", id: "g-story", tabs: ["files", "turns", "git"], active: "files" };

/**
 * The thread and its deck in one panel. The Explorer lists the sample repo;
 * the deck's other reads and the chat's slower ones stay unanswered.
 */
const meta = {
  title: "Shell/ThreadPanel",
  component: ThreadPanel,
  parameters: { layout: "fullscreen", ...mocked({ store: { ...BOARD, deck: DECK, deckHidden: false, deckMax: false }, bridge: { ask: { threadWork: sampleThreadWork } } }) },
  decorators: [
    (Story) => (
      <div style={{ display: "flex", height: 640 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ThreadPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The chat, the splitter, and the deck at its saved width. */
export const WithDeck: Story = {};

/** The deck at a width of its own. */
export const WideDeck: Story = { parameters: mocked({ store: { sizes: { sidebar: 296, dock: 720, terminal: 300, terminalList: 200, runTools: 300 } } }) };

/** Two groups stacked beside the chat: one card, rounded at its right corners alone. */
export const StackedDeck: Story = {
  parameters: mocked({
    store: {
      deck: {
        kind: "split",
        across: false,
        children: [
          { kind: "group", id: "g1", tabs: ["files"], active: "files" },
          { kind: "group", id: "g2", tabs: ["browser"], active: "browser" },
        ],
      },
    },
  }),
};

/** The deck maximised: it takes the chat's room as well. */
export const DeckMaximized: Story = { parameters: mocked({ store: { deckMax: true } }) };

/** The deck shut with its tabs kept: the chat alone, and the title bar offers it back. */
export const DeckHidden: Story = { parameters: mocked({ store: { deckHidden: true } }) };

/** A deck with nothing in it. */
export const NoDeck: Story = { parameters: mocked({ store: { deck: null } }) };

/**
 * The Projects hub with acme-api clicked in its folders: its deck opens beside the hub on
 * the project's main checkout, Explorer and Source Control only.
 */
export const OnTheHub: Story = {
  parameters: mocked({
    store: { view: "projects", deck: null, status: { ...READY, capabilities: [...(READY.capabilities ?? []), "work2"] } },
    bridge: {
      ask: {
        threadWork: sampleThreadWork,
        threadGit: ({ folder }) => ({ type: "threadGit", threadId: "", folder, checkouts: [{ folder: folder ?? API, path: folder ?? API, worktree: false, branch: "main", upstream: true, ahead: 0, behind: 0, changed: 0 }] }),
        gitRead: gitRead(),
      },
    },
  }),
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>("[data-action=hub-folders]")?.click();
    await waitFor(() => expect(document.querySelector('[data-project="acme-api"]')).not.toBeNull());
    document.querySelector<HTMLButtonElement>('[data-project="acme-api"]')!.click();
  },
};
