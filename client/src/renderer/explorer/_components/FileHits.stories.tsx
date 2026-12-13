import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore, threadWork } from "../../../../.storybook/samples/deck.tsx";
import { FileHits } from "./FileHits.tsx";

const meta = {
  title: "Explorer/FileHits",
  component: FileHits,
  decorators: [deckFrame(300, 420)],
  args: { repos: ["acme-api"], query: "limit", active: null, reads: 0, onMenu: fn() },
  argTypes: {
    repos: { control: "object" },
    query: { control: "text", description: "What was typed in the tree's search." },
    active: { control: "text", description: "The file in front, by repo and path." },
    reads: { control: { type: "number", min: 0 } },
  },
  parameters: { layout: "centered", ...mocked({ store: threadStore(), bridge: { ask: { threadWork: threadWork() } } }) },
} satisfies Meta<typeof FileHits>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One repo: each hit with the folder it is in. */
export const OneRepo: Story = {};

/** Several repos: the folder is led by the repo it is in. */
export const SeveralRepos: Story = { args: { repos: ["acme-api", "acme-web"], query: "a" } };

/** The file in front is lit. */
export const WithActive: Story = { args: { active: "acme-api/src/limits/bucket.ts" } };

/** Nothing matches. */
export const NoMatches: Story = { args: { query: "kubernetes" } };

/** More hits than the engine sends: the rest are said to be left out. */
export const Truncated: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        threadWork: (body) => ({
          type: "threadWork",
          read: body.read,
          result: { ok: true, paths: Array.from({ length: 12 }, (_, i) => `src/routes/v${i + 1}/limits.ts`), truncated: true },
        }),
      },
    },
  }),
};

/** Still searching: nothing yet. */
export const Searching: Story = { parameters: mocked({ bridge: { ask: { threadWork: threadWork({ pending: true }) } } }) };
