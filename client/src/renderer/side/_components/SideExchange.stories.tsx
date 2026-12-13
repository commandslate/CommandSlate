import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { CHAT_ANSWERING, CHAT_FILES, CHAT_STOPPED, CHAT_TTL } from "../../../../.storybook/fixtures/side.ts";
import { SideExchange } from "./SideExchange.tsx";

/** One question asked on the side and its answer. Hover it for copy and Bring. */
const meta = {
  title: "Side/SideExchange",
  component: SideExchange,
  decorators: [(Story) => <div style={{ maxWidth: 420 }}>{Story()}</div>],
  args: { exchange: CHAT_TTL.exchanges[1]!, onBring: fn(), onStop: fn() },
} satisfies Meta<typeof SideExchange>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Answered: Story = {};

/** Nothing said yet. */
export const Asked: Story = { args: { exchange: CHAT_ANSWERING.exchanges[0]! } };

/** The answer as it comes. */
export const Answering: Story = { args: { exchange: { ...CHAT_ANSWERING.exchanges[0]!, answer: "Three callers so far:\n\n- `refresh` in `src/session.ts`" } } };

/** Cut short: what it said stays, and can be brought in. */
export const Stopped: Story = { args: { exchange: CHAT_STOPPED.exchanges[0]! } };

export const Failed: Story = { args: { exchange: CHAT_STOPPED.exchanges[1]! } };

/** Asked with files: they show under the words. */
export const WithFiles: Story = { args: { exchange: CHAT_FILES.exchanges[0]! } };

/** Asked with `@` thread references (tref2): their chips show under the words. */
export const WithThreadRefs: Story = {
  args: {
    exchange: {
      ...CHAT_TTL.exchanges[1]!,
      threadRefs: [
        { threadId: "t-1", title: "Rate limit the public API" },
        { threadId: "t-3", title: "Share types between web and api" },
      ],
    },
  },
};

/** Files and no words. */
export const FilesOnly: Story = { args: { exchange: CHAT_FILES.exchanges[1]! } };
