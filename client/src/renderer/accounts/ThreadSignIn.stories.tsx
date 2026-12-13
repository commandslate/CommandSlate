import type { Meta, StoryObj } from "@storybook/react-vite";

import type { ChatMessage } from "../../engine/wire.ts";
import { AWAITING_BROWSER, CLAUDE, CODEX, engine, SIGNED_OUT, view, WORK } from "../../../.storybook/fixtures/accounts.ts";
import { clickFirst } from "../../../.storybook/fixtures/play.ts";
import { ThreadSignIn } from "./ThreadSignIn.tsx";

/** Claude Code with the thread on its signed-out account, which signs in from the terminal with its own home. */
const CLAUDE_OUT = {
  ...CLAUDE,
  threadSlotId: SIGNED_OUT.id,
  slots: CLAUDE.slots.map((s) =>
    s.id === SIGNED_OUT.id ? { ...s, loginCommand: "CLAUDE_CONFIG_DIR='/Users/sample/Library/Application Support/CommandSlate/harness-accounts/claude/acct-5e6f7a8b' claude auth login" } : s,
  ),
};

/** Codex with one account, the system one, signed out. */
const CODEX_OUT = { ...CODEX, slots: [{ ...CODEX.slots[0], state: "notSignedIn" as const, loginCommand: "codex login" }] };

const AUTH_FAILED: ChatMessage = { id: "m-2", seq: 2, kind: "error", text: "Not logged in · Please run /login", at: Date.now(), fatal: true, auth: true };

const meta = {
  title: "Accounts/ThreadSignIn",
  component: ThreadSignIn,
  // Over the composer, in the chat's column.
  decorators: [
    (Story) => (
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", minHeight: 360, paddingTop: 16 }}>
        {Story()}
        <div style={{ margin: "0 24px 16px", height: 72, border: "1px solid var(--cs-border)", borderRadius: 12 }} />
      </div>
    ),
  ],
  args: { threadId: "t-sample", provider: "claude", messages: [] },
  parameters: engine(view([CLAUDE_OUT, CODEX])),
} satisfies Meta<typeof ThreadSignIn>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The thread's account is signed out: Sign in, the terminal way, and Check again. */
export const SignedOut: Story = {};

/** Use a terminal: the line to run, with that account's home, and its copy button. */
export const Terminal: Story = { play: clickFirst('[data-action="thread-sign-in-terminal"]') };

/** The only account of its harness: no account name in the words. */
export const OnlyAccount: Story = { args: { provider: "codex" }, parameters: engine(view([CLAUDE, CODEX_OUT])) };

/** Signing in: the browser page, Cancel, and the field for a code the browser shows. */
export const SigningIn: Story = {
  parameters: engine(view([CLAUDE_OUT, CODEX], { signingIn: { providerId: "claude", slotId: SIGNED_OUT.id }, loginStatus: AWAITING_BROWSER })),
};

/** A sign-in that did not finish says so under the choices. */
export const Failed: Story = {
  parameters: engine(view([{ ...CLAUDE_OUT, notice: { kind: "signInFailed", error: true, failure: { kind: "exited", exitCode: 1 } } }, CODEX])),
};

/** Another harness is signing in: this one waits for it. */
export const OtherSignIn: Story = {
  parameters: engine(view([CLAUDE_OUT, CODEX], { signingIn: { providerId: "codex", slotId: "ambient" }, loginStatus: { phase: "waiting" } })),
};

/** The probe reads signed in, but the CLI turned the last message down as signed out (an expired sign-in). */
export const Expired: Story = {
  args: { messages: [AUTH_FAILED] },
  parameters: engine(view([{ ...CLAUDE, threadSlotId: WORK.id }, CODEX])),
};

/** Signed in: nothing over the composer. */
export const SignedIn: Story = { parameters: engine(view([{ ...CLAUDE, threadSlotId: WORK.id }, CODEX])) };
