import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { CHAT_ANSWERING, CHAT_BROUGHT, CHAT_FILES, CHAT_STOPPED, CHAT_TTL, composedStore, PARENT, withSideChats } from "../../../.storybook/fixtures/side.ts";
import { mocked, type AskHandler } from "../../../.storybook/mocks/index.ts";
import type { SideChat } from "../../engine/wire.ts";
import { NEW_CHAT } from "./_lib/sideChats.ts";
import { ThreadView } from "../thread/ThreadView.tsx";
import { SideChats } from "./SideChats.tsx";

/** The engine's list, as the panel rereads it when it opens. */
const listed =
  (chats: SideChat[]): AskHandler<"sideChats"> =>
  (body) => ({ type: "sideChats", workspaceDir: body.workspaceDir, threadId: body.threadId, chats });

const panel = (chats: SideChat[], shown?: string, more: Parameters<typeof withSideChats>[2] = {}) =>
  mocked({ store: withSideChats(chats, shown, { ...composedStore(), ...more }), bridge: { ask: { sideChats: listed(chats) } } });

/**
 * The Side Chats panel in a thread's deck: questions asked of the thread's
 * conversation that never join it, kept with the thread until deleted.
 */
const meta = {
  title: "Side/SideChats",
  component: SideChats,
  // The panel fills a deck surface, so it needs one to fill.
  decorators: [
    (Story) => (
      <div style={{ height: 640, maxWidth: 460, display: "flex", flexDirection: "column", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        {Story()}
      </div>
    ),
  ],
  parameters: panel([CHAT_BROUGHT, CHAT_TTL]),
} satisfies Meta<typeof SideChats>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two exchanges in the newest side chat; Bring into thread offers the last answer or all of it. */
export const Default: Story = {};

/** One already brought into the thread: the tick beside its title says so. */
export const Brought: Story = { parameters: panel([CHAT_BROUGHT, CHAT_TTL], CHAT_BROUGHT.id) };

/** The answer as it is written, by notice; the box offers Stop and the next question waits. */
export const Answering: Story = {
  parameters: panel([CHAT_TTL, CHAT_ANSWERING], undefined, {
    sideAnswers: { "side-a-1": { state: "running", answer: "Three callers so far:\n\n- `refresh` in `src/session.ts`\n- `rotate` in `src/token.ts`" } },
  }),
};

/** The question is filed and nothing has come back yet. */
export const Asked: Story = { parameters: panel([CHAT_ANSWERING]) };

/** A stopped answer keeps what it said and can still be brought in; a failed one says why. */
export const StoppedAndFailed: Story = { parameters: panel([CHAT_STOPPED]) };

/** A new side chat, not asked yet, with the thread's others a pick away. */
export const NewChat: Story = { parameters: panel([CHAT_TTL], NEW_CHAT) };

/** A thread with no side chat yet. */
export const Empty: Story = { parameters: panel([]) };

/** Questions asked with files show them, as a turn in the thread does. */
export const WithFiles: Story = { parameters: panel([CHAT_TTL, CHAT_FILES]) };

/** A `/` lists the commands the chat's CLI runs. The window's own stay in the thread's box. */
export const SlashCommands: Story = {
  parameters: panel([CHAT_TTL]),
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("textbox"), "/");
  },
};

/** A `$` lists the thread's skills. */
export const Skills: Story = {
  parameters: panel([CHAT_TTL]),
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("textbox"), "$");
  },
};

/** One of the window's own commands is not asked, and the box says why under it. */
export const OwnCommandRefused: Story = {
  parameters: panel([CHAT_TTL]),
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("textbox"), "/clear{Enter}");
  },
};

/** An engine that takes a question in words only: the box has no paperclip, and lists no commands or skills. */
export const WordsOnlyEngine: Story = { parameters: mocked({ store: withSideChats([CHAT_TTL]), bridge: { ask: { sideChats: listed([CHAT_TTL]) } } }) };

/** The engine refuses a question on a thread that has not spoken: type one and press Enter. */
export const NoConversationYet: Story = {
  parameters: mocked({
    store: withSideChats([], undefined, composedStore()),
    bridge: { ask: { sideChats: listed([]), askSideChat: () => ({ ok: false, reason: "This thread has no Claude session yet.", code: "chatUnavailable" }) } },
  }),
};

/** A thread on another provider: the tab was left open from a Claude thread. */
export const AnotherProvider: Story = { parameters: mocked({ store: withSideChats([], undefined, { threads: [{ ...PARENT, provider: "codex" }] }) }) };

/** Beside its thread, as the deck shows it: the two boxes end on one line, though only the thread's has a strip under it. */
export const BesideThread: Story = {
  parameters: panel([CHAT_TTL]),
  render: () => (
    <div style={{ position: "fixed", inset: 0, display: "flex" }}>
      <div style={{ flex: 3, minWidth: 0, display: "flex" }}>
        <ThreadView />
      </div>
      <div style={{ flex: 2, minWidth: 0, display: "flex", borderLeft: "1px solid var(--cs-border)" }}>
        <SideChats />
      </div>
    </div>
  ),
};
