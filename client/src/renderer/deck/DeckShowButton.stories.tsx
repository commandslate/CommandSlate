import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { SESSIONS, THREAD_ID, threadStore } from "../../../.storybook/samples/deck.tsx";
import { DeckShowButton } from "./DeckShowButton.tsx";

const meta = {
  title: "Deck/DeckShowButton",
  component: DeckShowButton,
  parameters: { layout: "centered" },
} satisfies Meta<typeof DeckShowButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The deck is shut with its tabs kept: the title bar offers it back. A click opens it, and the button goes. */
export const DeckShut: Story = {
  parameters: mocked({ store: threadStore({ deck: { kind: "group", id: "g1", tabs: ["git", "files"], active: "git" }, deckHidden: true }) }),
};

/** The agent started a dev server and opened a page while the deck was shut: the badge counts both, and a click opens the deck on the page. */
export const AgentNews: Story = {
  parameters: mocked({
    store: threadStore({
      deck: { kind: "group", id: "g1", tabs: ["terminal", "browser"], active: "terminal" },
      deckHidden: true,
      sessions: SESSIONS,
      deckTerminals: { [THREAD_ID]: { ids: ["s-run-dev"], shells: {}, active: "s-run-dev", seq: 0 } },
      deckUnseen: { [THREAD_ID]: [{ surface: "terminal", sessionId: "s-run-dev" }, { surface: "browser", url: "http://localhost:8080/" }] },
    }),
  }),
};

/** No surface open yet: the button opens Source Control. */
export const NoDeck: Story = {
  parameters: mocked({ store: threadStore({ deck: null }) }),
};

/** The deck is open, so its own strip carries the hide and this draws nothing. */
export const DeckOpen: Story = {
  parameters: mocked({ store: threadStore({ deck: { kind: "group", id: "g1", tabs: ["git"], active: "git" }, deckHidden: false }) }),
};
