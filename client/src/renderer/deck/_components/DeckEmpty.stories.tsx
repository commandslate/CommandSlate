import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore } from "../../../../.storybook/samples/deck.tsx";
import { DeckEmpty } from "./DeckEmpty.tsx";

const meta = {
  title: "Deck/DeckEmpty",
  component: DeckEmpty,
  parameters: { layout: "centered" },
} satisfies Meta<typeof DeckEmpty>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A thread's deck with every tab closed, at a docked deck's height: a row per tab it can open. */
export const Docked: Story = {
  decorators: [deckFrame(420, 760)],
  parameters: mocked({ store: threadStore({ deck: null }) }),
};

/** In a short window the rows keep a click's height and the list scrolls. */
export const Short: Story = {
  decorators: [deckFrame(420, 360)],
  parameters: mocked({ store: threadStore({ deck: null }) }),
};
