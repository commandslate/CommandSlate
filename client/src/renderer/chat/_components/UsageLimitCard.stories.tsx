import type { Meta, StoryObj } from "@storybook/react-vite";

import { CLAUDE, CODEX, GROK, NAMED, READY, view, WORK } from "../../../../.storybook/fixtures/accounts.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import type { AccountsView } from "../../accounts/accounts.ts";
import type { Chat } from "../../store.ts";
import { ChatExtrasContext, NO_EXTRAS } from "../_lib/chatExtras.ts";
import { UsageLimitCard } from "./UsageLimitCard.tsx";

const THREAD = "t-sample";
const IN_AN_HOUR = Date.now() + 3_600_000;
const TOMORROW = Date.now() + 26 * 3_600_000;

const chat = (provider: string, working = false): Chat => ({ threadId: THREAD, provider, live: true, working, more: false, messages: [] });

/** The engine for the card: the thread's accounts, and its wait for the reset. */
function engine(provider: string, accounts: AccountsView, working = false) {
  const reply: AskHandler<"harnessAccounts"> = () => ({ type: "harnessAccounts", ...accounts });
  const acted: AskHandler<"harnessAccountAction"> = () => ({ type: "harnessAccounts", ...accounts });
  const resume: AskHandler<"resumeAtUsageReset"> = () => ({ type: "ok" });
  return mocked({
    store: { status: READY, workspaceDir: "/Users/sample/Developer/Workspaces/acme", chat: chat(provider, working) },
    bridge: { ask: { harnessAccounts: reply, harnessAccountAction: acted, resumeAtUsageReset: resume } },
  });
}

const meta = {
  title: "Chat/UsageLimitCard",
  component: UsageLimitCard,
  decorators: [
    (Story) => (
      <ChatExtrasContext.Provider value={{ ...NO_EXTRAS, threadId: THREAD }}>
        <div style={{ maxWidth: 760, minHeight: 320, paddingTop: 200 }}>{Story()}</div>
      </ChatExtrasContext.Provider>
    ),
  ],
  args: { limit: { status: "reached", resetsAt: IN_AN_HOUR, resetLabel: "resets 4:12 PM", window: "five_hour", phase: "open" } },
  parameters: engine("claude", view([{ ...CLAUDE, threadSlotId: WORK.id }, CODEX])),
} satisfies Meta<typeof UsageLimitCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The account ran out: when it resets, and the two ways on. */
export const Open: Story = {};

/** Choose account: the thread's accounts, as on the thread bar's chip. */
export const ChooseAccount: Story = { play: clickFirst('[data-action="usage-limit-choose-account"]') };

/** Resets another day: the day goes with the time. */
export const ResetsTomorrow: Story = { args: { limit: { status: "reached", resetsAt: TOMORROW, phase: "open" } } };

/** The CLI gave no reset time: the turn can only go again now. */
export const NoResetTime: Story = { args: { limit: { status: "reached", message: "You've hit your usage limit", phase: "open" } } };

/** The reset passed and nobody wrote since: Resume now. */
export const ResetPassed: Story = { args: { limit: { status: "reached", resetsAt: Date.now() - 60_000, phase: "open" } } };

/** Resume when ready was asked: the engine waits for the reset and its grace. */
export const Waiting: Story = { args: { limit: { status: "reached", resetsAt: IN_AN_HOUR, phase: "waiting", resumeAt: IN_AN_HOUR + 20_000 } } };

/** Waiting while a turn runs: Resume now waits for it. */
export const WaitingMidTurn: Story = {
  args: Waiting.args,
  parameters: engine("claude", view([{ ...CLAUDE, threadSlotId: WORK.id }, CODEX]), true),
};

/** It carried on once it reset: one quiet line. */
export const Resumed: Story = { args: { limit: { status: "reached", resetsAt: IN_AN_HOUR, phase: "resumed" } } };

/** It moved to another account and carried on there, named. */
export const Switched: Story = { args: { limit: { status: "reached", resetsAt: IN_AN_HOUR, phase: "switched" } } };

/** Moved, on a harness with no accounts here: no name to give. */
export const SwitchedUnnamed: Story = {
  args: Switched.args,
  parameters: engine("claude", view([])),
};

/** A Codex thread: the same card. */
export const Codex: Story = { parameters: engine("codex", view([CLAUDE, CODEX])) };

/** A Grok thread with one login: Choose account offers Add account. */
export const Grok: Story = { parameters: engine("grok", view([GROK])) };

/** Every account named: the card names the account, never its email. */
export const Named: Story = {
  parameters: mocked({ ...engine("claude", view([{ ...NAMED.providers[0]!, threadSlotId: WORK.id }])), store: { status: READY, workspaceDir: "/w", chat: chat("claude") } }),
};
