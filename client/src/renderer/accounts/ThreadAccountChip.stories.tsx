import type { Meta, StoryObj } from "@storybook/react-vite";

import { CLAUDE, CODEX, engine, NAMED, view, WORK } from "../../../.storybook/fixtures/accounts.ts";
import { clickFirst } from "../../../.storybook/fixtures/play.ts";
import { ThreadAccountChip } from "./ThreadAccountChip.tsx";

const meta = {
  title: "Accounts/ThreadAccountChip",
  component: ThreadAccountChip,
  // The thread bar's caption line, under a title.
  decorators: [
    (Story) => (
      <div style={{ padding: "8px 16px", borderBottom: "1px solid var(--cs-border)", minHeight: 360 }}>
        <div style={{ fontWeight: 700 }}>Fix the flaky upload test</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--cs-text-tiny)", color: "var(--cs-text-secondary)" }}>
          Claude Code
          {Story()}
        </div>
      </div>
    ),
  ],
  args: { threadId: "t-sample", provider: "claude", idle: true },
  parameters: engine(view([{ ...CLAUDE, threadSlotId: WORK.id }, CODEX])),
} satisfies Meta<typeof ThreadAccountChip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The thread's account by its short name, as the harness has more than one. */
export const Default: Story = {};

/** The menu: each login once, the thread's own ticked, then Add and Manage. */
export const Open: Story = { play: clickFirst('[data-action="thread-account"]') };

const IN_AN_HOUR = Date.now() + 3_600_000;

/** This thread's chat ran out of usage: amber, with a dot. */
export const Limited: Story = { args: { chatLimit: { status: "reached", resetsAt: IN_AN_HOUR, resetLabel: "resets 4:12 PM" } } };

/** The chat's limit card settled (it carried on): the chip is plain again. */
export const LimitSettled: Story = { args: { chatLimit: { status: "reached", resetsAt: IN_AN_HOUR, resetLabel: "resets 4:12 PM", phase: "resumed" } } };

/**
 * Another chat on the thread's account ran out: every thread on it is amber,
 * and the menu says until when.
 */
export const AccountOut: Story = {
  parameters: engine(view([{ ...CLAUDE, threadSlotId: WORK.id, slots: CLAUDE.slots.map((s) => (s.id === WORK.id ? { ...s, limit: { status: "reached", resetsAt: IN_AN_HOUR, resetLabel: "resets 4:12 PM" } } : s)) }])),
  play: Open.play,
};

/** One account only: the glyph and chevron, no name. */
export const SingleAccount: Story = { args: { provider: "codex" }, parameters: engine(view([{ ...CODEX, slots: CODEX.slots.slice(0, 1) }])) };

/** Every account named: the menu shows names, never an email. */
export const Named: Story = { parameters: engine(view([{ ...NAMED.providers[0]!, threadSlotId: WORK.id }])), play: Open.play };
