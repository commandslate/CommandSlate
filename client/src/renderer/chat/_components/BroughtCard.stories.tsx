import type { Meta, StoryObj } from "@storybook/react-vite";

import { message } from "../../../../.storybook/fixtures/chat.ts";
import { FORK, PARENT, sideStore } from "../../../../.storybook/fixtures/side.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { ChatExtrasContext, NO_EXTRAS } from "../_lib/chatExtras.ts";
import { BroughtCard } from "./BroughtCard.tsx";

const SIDE_TEXT = ["> How long does the cache keep a session?", "", "The cache keeps a session for **15 minutes** (`SESSION_TTL_MS` in `src/session.ts`). A refresh resets the clock."].join("\n");

const FORK_SUMMARY = [
  "The sqlite cache works and survives a restart.",
  "",
  "- `src/cache/sqlite.ts` holds it, behind the same `SessionCache` interface as the map.",
  "- Reads are about 0.3 ms slower each; the tests use `:memory:`.",
  "",
  "It is committed on this fork's branch, not merged anywhere.",
].join("\n");

const LONG = Array.from({ length: 12 }, (_, i) => `> Question ${i + 1} about the cache?\n\nAnswer ${i + 1}: it depends on the TTL and on whether the session was refreshed.`).join("\n\n");

const fromSide = { kind: "side" as const, id: "sc-1", title: "How long does the cache keep a session?" };
const fromFork = { kind: "fork" as const, threadId: FORK.id, title: FORK.title! };

/**
 * What the operator brought into the conversation from beside it: a side
 * chat's answer, or a fork's summary merged back, with where it came from.
 */
const meta = {
  title: "Chat/BroughtCard",
  component: BroughtCard,
  decorators: [
    (Story) => (
      <ChatExtrasContext.Provider value={{ ...NO_EXTRAS, threadId: PARENT.id }}>
        <div style={{ maxWidth: 760 }}>{Story()}</div>
      </ChatExtrasContext.Provider>
    ),
  ],
  parameters: mocked({ store: sideStore() }),
  args: { message: message("relay", SIDE_TEXT, { brought: fromSide }), brought: fromSide },
} satisfies Meta<typeof BroughtCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One answer from a side chat, its question quoted over it. */
export const FromSideChat: Story = {};

/** A whole side chat: long, so it starts folded to its first line. The chevron at the far right opens it. */
export const WholeSideChat: Story = { args: { message: message("relay", LONG, { brought: fromSide }) } };

/** The merge-back card: the fork's summary, a link to the fork, and its branch to merge as a step apart. */
export const MergedBack: Story = { args: { message: message("relay", FORK_SUMMARY, { brought: fromFork }), brought: fromFork } };

/** The fork worked in no repo of its own, so there is no branch to offer. */
export const MergedBackNoBranch: Story = {
  args: { message: message("relay", FORK_SUMMARY, { brought: fromFork }), brought: fromFork },
  parameters: mocked({ store: sideStore({ threads: [PARENT, { ...FORK, worktrees: undefined }] }) }),
};

/** The fork has since been deleted: the summary stays, the link does not. */
export const ForkGone: Story = {
  args: { message: message("relay", FORK_SUMMARY, { brought: fromFork }), brought: fromFork },
  parameters: mocked({ store: sideStore({ threads: [PARENT] }) }),
};
