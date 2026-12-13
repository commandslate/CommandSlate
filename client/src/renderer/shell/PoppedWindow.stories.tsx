import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { BOARD, sampleThreadWork } from "../../../.storybook/mocks/sampleBoard.ts";
import type { Layout } from "../deck/_lib/layout.ts";
import { PoppedWindow } from "./PoppedWindow.tsx";

const DECK: Layout = { kind: "group", id: "g-story", tabs: ["files", "turns", "git"], active: "files" };

/**
 * A popped thread's window: the window's frame round the thread and its deck.
 * The app opens it from the URL's `popped` parameter, which the store reads as
 * it loads, so here it is the workspace window's store on the same thread. The
 * popped window hides the thread list; the seed keeps it "open" so the title
 * bar shows no button to bring it back, as the popped window does not.
 */
const meta = {
  title: "Shell/PoppedWindow",
  component: PoppedWindow,
  parameters: {
    layout: "fullscreen",
    ...mocked({ store: { ...BOARD, sidebarOpen: true, deck: DECK, deckHidden: false, deckMax: false }, bridge: { ask: { threadWork: sampleThreadWork } } }),
  },
  // The window names itself after the thread; the story puts the page's own title back.
  beforeEach: () => {
    const title = document.title;
    return () => {
      document.title = title;
    };
  },
  decorators: [
    (Story) => (
      <div style={{ height: 640, background: "var(--cs-frame)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PoppedWindow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The thread and its deck, filling the window inside its frame. */
export const WithDeck: Story = {};

/** The deck shut: the chat alone fills the window. */
export const ChatOnly: Story = { parameters: mocked({ store: { deckHidden: true } }) };

/** The deck maximised over the chat. */
export const DeckMaximized: Story = { parameters: mocked({ store: { deckMax: true } }) };
