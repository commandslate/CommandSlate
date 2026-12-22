import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../.storybook/mocks/index.ts";
import { reviewBridge, reviewStore } from "../../.storybook/samples/review.ts";
import { listed } from "../../.storybook/samples/sidebar.tsx";
import { App } from "./App.tsx";
import { l10n } from "./l10n.ts";

const meta = {
  title: "Stills/New Thread",
  component: App,
  tags: ["!test"],
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div style={{ position: "fixed", inset: 0 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof App>;

export default meta;

const board = reviewStore();
const id = "new-thread";

/** The full window before the first message, using the local date and time. */
export const Greeting: StoryObj<typeof meta> = {
  parameters: mocked({
    bridge: reviewBridge(),
    store: {
      ...board,
      ...listed([
        { id, group: "recent", working: false, waitingOnYou: false, questions: 0, hasChanges: false, merged: false, inReview: false, status: { kind: "worked", millis: 0 } },
        ...(board.threadList ?? []),
      ]),
      threads: [{ id, title: l10n.emptyThread.title, provisionalTitle: true, provider: "claude" }, ...(board.threads ?? [])],
      threadId: id,
      chat: { threadId: id, provider: "claude", live: true, working: false, more: false, messages: [] },
      checkouts: [],
      deck: null,
      deckHidden: true,
    },
  }),
};
