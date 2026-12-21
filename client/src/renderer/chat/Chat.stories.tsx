import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import { SAMPLE_FOLDERS, chatPanel, hubStore } from "../../../.storybook/samples/hub.tsx";
import { mocked } from "../../../.storybook/mocks/index.ts";
import { CARDS, CHANGES, CHECKOUTS, FINISHED_TURN, LIVE_TURN, REVIEW_TURN, TURNS } from "../../../.storybook/samples/chatTimeline.ts";
import { EXPLORER, QUIET, REVIEWER } from "../../../.storybook/samples/subAgents.tsx";
import { l10n } from "../l10n.ts";
import { catalog } from "./_lib/slash.ts";
import type { PendingSend } from "./_lib/pendingSends.ts";
import { WakeWord } from "./_components/WakeWord.tsx";
import { Chat } from "./Chat.tsx";

const meta = {
  title: "Chat/Chat",
  component: Chat,
  args: {
    chatKey: "story-chat",
    messages: [...FINISHED_TURN, ...REVIEW_TURN],
    working: false,
    more: false,
    empty: l10n.noMessages,
    placeholder: l10n.composerReplyHint,
    onSend: fn(async () => true),
    onStop: fn(),
    onUnqueue: fn(),
    onAddRepo: fn(),
    onGoal: fn(),
    attach: true,
    plus: { agents: true },
    turns: TURNS,
    turnCount: 2,
    subAgents: [REVIEWER],
    changes: CHANGES,
    repos: SAMPLE_FOLDERS.slice(1),
    commands: catalog("claude", [], ["slash1", "slash2", "btw1"]),
  },
  argTypes: {
    messages: { control: "object" },
    working: { control: "boolean" },
    more: { control: "boolean" },
    attach: { control: "boolean" },
    plus: { control: "object" },
    teammate: { control: "boolean" },
    approvals: { control: "object" },
    question: { control: "object" },
    repoRequest: { control: "object" },
    goal: { control: "object" },
    subAgents: { control: "object" },
    queued: { control: "object" },
    commands: { table: { disable: true } },
    argumentOptions: { table: { disable: true } },
    cards: { table: { disable: true } },
    foot: { table: { disable: true } },
  },
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: hubStore({ checkouts: CHECKOUTS }),
      bridge: { ask: { mcpServers: () => ({ type: "mcpServers", servers: [], catalog: [] }) } },
    }),
  },
  decorators: [chatPanel],
} satisfies Meta<typeof Chat>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A thread's chat between turns: the timeline, the usage line and the composer. */
export const BetweenTurns: Story = {};

/** On a turn: two sub-agents at work, their tray over the composer, Stop in place of Send. */
export const Working: Story = {
  args: { messages: [...FINISHED_TURN, ...LIVE_TURN], working: true, subAgents: [EXPLORER, QUIET], turnOutputTokens: 340 },
};

const SENT_AT = Date.UTC(2026, 10, 28, 9, 30);
const pendingSend = (state: PendingSend["state"], more: Partial<PendingSend> = {}): PendingSend => ({
  clientId: `story-${state}`,
  text: "Now add a test for the expired-session redirect",
  files: [],
  state,
  at: SENT_AT,
  ...more,
});

/** Send pressed on a sleeping chat: the bubble is there at once, with nothing under it while a fast wake would still be over. */
export const SendingToSleepingChat: Story = {
  args: { pending: [pendingSend("sending")], onRetry: fn(), onEdit: fn(), foot: <WakeWord /> },
};

/** The agent is starting: one quiet "Waking…" under the bubble, and the same word in the foot. */
export const Waking: Story = {
  args: { pending: [pendingSend("waking")], onRetry: fn(), onEdit: fn(), foot: <WakeWord wake={{ state: "waking", at: SENT_AT }} /> },
};

/** Two sends while it wakes: each waits its turn behind the one launch. */
export const WakingWithTwoSends: Story = {
  args: {
    pending: [pendingSend("waking"), pendingSend("waking", { clientId: "story-second", text: "And run the whole suite after", at: SENT_AT + 2_000 })],
    onRetry: fn(),
    onEdit: fn(),
    foot: <WakeWord wake={{ state: "waking", at: SENT_AT }} />,
  },
};

/** The launch failed: the message is kept, Not sent with the reason in plain words, Retry and Edit beside it. */
export const NotSent: Story = {
  args: {
    pending: [pendingSend("failed", { reason: l10n.wake.cliMissing, reasonKind: "cliMissing" })],
    onRetry: fn(),
    onEdit: fn(),
    foot: <WakeWord />,
  },
};

/** Asleep: quiet, and the chat says nothing of it; a wake that failed says why. */
export const Asleep: Story = { args: { foot: <WakeWord wake={{ state: "asleep", reason: "Claude Code is not installed on this machine.", at: SENT_AT }} /> } };

/** Messages queued while the turn runs. */
export const WithQueued: Story = {
  args: { ...Working.args, queued: [{ text: "Then do the same for billing", files: [] }] },
};

/** A tool use waits on the operator. */
export const AwaitingApproval: Story = {
  args: {
    ...Working.args,
    onAnswer: fn(async () => {}),
    approvals: [{ requestId: "rq-1", tool: "Bash", input: { command: "npm run migrate -- --dry-run", description: "Check the limits migration applies cleanly" }, canRemember: true }],
  },
};

/** The agent asked the operator a question. */
export const WithQuestion: Story = {
  args: {
    ...Working.args,
    onAnswerQuestion: fn(async () => {}),
    question: {
      requestId: "q-1",
      question: "Should the dashboard count accounts too, or stay on IPs?",
      multi: false,
      options: [{ label: "Count accounts", description: "One meaning of client everywhere" }, { label: "Stay on IPs" }],
      allowFreeText: true,
      kind: "question",
      askedAt: Date.now() - 20_000,
      timeoutSeconds: 600,
    },
  },
};

/** The agent asked for a repo on the thread. */
export const WithRepoRequest: Story = {
  args: {
    ...Working.args,
    onAnswerRepo: fn(async () => {}),
    repoRequest: {
      requestId: "rr-1",
      repo: SAMPLE_FOLDERS[1]!,
      linked: true,
      reason: "the sign-in page reads the limit headers",
      candidates: [{ path: SAMPLE_FOLDERS[2]!, linked: true }],
      askedAt: Date.now() - 15_000,
      timeoutSeconds: 600,
    },
  },
};

/** The thread's goal above the composer. */
export const WithGoal: Story = {
  args: { ...Working.args, goal: { objective: "Key the API rate limiter on the account for signed-in requests", status: "pursuing", elapsedMs: 754_000 } },
};

/** A command card in the timeline. */
export const WithCard: Story = { args: { cards: CARDS } };

/** A teammate's chat: its steps never fold, and it has no changes, + menu or repos. */
export const Teammate: Story = {
  args: { chatKey: "story-chat-teammate", teammate: true, plus: undefined, changes: undefined, repos: undefined, onAddRepo: undefined, subAgents: [] },
};

const WIDE_PICTURE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='2400' height='900'%3E%3Crect width='100%25' height='100%25' fill='%2335507a'/%3E%3C/svg%3E";

/** Settings > Chat > Full width chat: the words fill the panel, and a preview stands 8px off its edges. */
export const FullWidth: Story = {
  args: { messages: [...FINISHED_TURN, { ...FINISHED_TURN.at(-1)!, id: "shown-wide", seq: FINISHED_TURN.at(-1)!.seq + 1, kind: "tool", text: "", tool: "show_in_chat", shown: { title: "Wide mock-up", path: "/Users/sample/shown/wide.png" } }] },
  parameters: mocked({ store: { settings: { chatFullWidth: true } }, bridge: { methods: { readShown: async () => ({ kind: "url", url: WIDE_PICTURE }) } } }),
};

/** A new chat with nothing said yet. */
export const Empty: Story = { args: { chatKey: "story-chat-empty", messages: [], turns: [], turnCount: 0, subAgents: [], changes: [] } };

/** Find in chat, opened by its key: every match marked. */
export const Finding: Story = {
  play: async ({ canvasElement }) => {
    const mac = navigator.platform.toLowerCase().includes("mac");
    within(canvasElement).getByRole("textbox").focus();
    await userEvent.keyboard(mac ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}");
    const find = canvasElement.querySelector<HTMLInputElement>('[data-action="find"]');
    if (find) await userEvent.type(find, "limit");
  },
};

/** The Agents window, opened from the tray. */
export const AgentsWindow: Story = {
  args: Working.args,
  play: async ({ canvasElement }) => {
    const all = canvasElement.querySelector<HTMLButtonElement>('[data-action="sub-agents-view-all"]');
    if (all) await userEvent.click(all);
  },
};
