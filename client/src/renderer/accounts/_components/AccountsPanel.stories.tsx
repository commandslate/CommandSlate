import type { Meta, StoryObj } from "@storybook/react-vite";

import { accountsOf, ALL, AMBIENT, ANTIGRAVITY, AWAITING_BROWSER, CLAUDE, CODEX, GROK, NAMED, SIGNED_OUT, SIGNING_IN, view, WORK } from "../../../../.storybook/fixtures/accounts.ts";
import { clickFirst, clickInPage } from "../../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { AccountsPanel } from "./AccountsPanel.tsx";

const WORKSPACE = { workspaceDir: "/Users/sample/Developer/Workspaces/acme" };

const meta = {
  title: "Accounts/AccountsPanel",
  component: AccountsPanel,
  args: { accounts: accountsOf(ALL) },
  parameters: mocked({ store: WORKSPACE }),
  decorators: [
    (Story) => (
      <div style={{ display: "inline-block", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AccountsPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each harness with its slots: Claude Code on its Work account, one slot signed out, a Codex slot whose probe timed out. */
export const Default: Story = {};

/** From the bottom bar: Manage in Settings at the foot opens the same accounts in Settings > Connections. */
export const FromBottomBar: Story = { args: { onManage: () => {} } };

/** Every account named, the system ones too: names only, never an email. */
export const Named: Story = { args: { accounts: accountsOf(NAMED) } };

/** Rename in any account's menu, Antigravity's system one too, turns its name into a field; Enter keeps it, Escape leaves it. */
export const Renaming: Story = {
  ...Named,
  play: async (context) => {
    await clickFirst('[data-provider="antigravity"] [data-slot="ambient"] [data-action="accounts-more"]')(context);
    await clickInPage('[data-action="accounts-rename"]')(context);
  },
};

/** A row's menu: rename, sign in again and remove. */
export const RowActions: Story = { play: clickFirst('[data-slot="acct-1a2b3c4d"] [data-action="accounts-more"]') };

/** The system account's menu: no remove, and a hint that it is the operator's own sign-in. */
export const SystemAccountActions: Story = { play: clickFirst('[data-slot="ambient"] [data-action="accounts-more"]') };

/** Remove asks first, under its row. */
export const ConfirmRemove: Story = {
  play: async (context) => {
    await clickFirst('[data-slot="acct-1a2b3c4d"] [data-action="accounts-more"]')(context);
    await clickInPage('[data-action="accounts-remove"]')(context);
  },
};

/** No workspace in front: nothing to pin to, so no Use only in this workspace. */
export const NoWorkspace: Story = { parameters: mocked({ store: { workspaceDir: null } }), play: RowActions.play };

/** A sign-in waiting on the browser: its page, Cancel and the code field. Every other row and Add are held. */
export const SigningIn: Story = { args: { accounts: accountsOf(SIGNING_IN) } };

/** A CLI that signs in with a device code shows the code in place of the browser hint. */
export const DeviceCode: Story = {
  args: {
    accounts: accountsOf({ ...SIGNING_IN, loginStatus: { phase: "deviceCode", text: "Enter code WXYZ-1234 at https://auth.openai.com/device", url: "https://auth.openai.com/device" } }),
  },
};

/** A sign-in that has not got as far as a page yet. */
export const SignInStarting: Story = { args: { accounts: accountsOf({ ...SIGNING_IN, loginStatus: { phase: "waiting" } }) } };

/** A pasted code the engine turned down. */
export const BadPaste: Story = { args: { accounts: accountsOf({ ...SIGNING_IN, loginStatus: { ...AWAITING_BROWSER, codeError: { kind: "badPaste" } } }) } };

const mismatched = { ...WORK, nickname: undefined, expected: { email: "sam@acme.dev" }, probedLabel: { email: "sam@other.dev" }, mismatched: true };

/** A slot now signed in as someone else than it was: a note naming both emails, and This is right in its actions. */
export const Mismatch: Story = {
  args: { accounts: accountsOf(view([{ ...CLAUDE, slots: [AMBIENT, mismatched] }])) },
  play: clickFirst('[data-slot="acct-1a2b3c4d"] [data-action="accounts-more"]'),
};

/** The same for a named account: the note names it, not the emails. */
export const MismatchNamed: Story = {
  ...Mismatch,
  args: { accounts: accountsOf(view([{ ...CLAUDE, slots: [AMBIENT, { ...mismatched, nickname: "Work" }] }])) },
};

const duplicate = { ...WORK, duplicateOf: "ambient", probedLabel: AMBIENT.probedLabel };

/** A slot signed in as the same account as another: a chip, and Merge into in place of Remove. */
export const Duplicate: Story = {
  args: { accounts: accountsOf(view([{ ...CLAUDE, slots: [AMBIENT, duplicate] }])) },
  play: clickFirst('[data-slot="acct-1a2b3c4d"] [data-action="accounts-more"]'),
};

/** A duplicate whose merge waits for its chats to stop. */
export const DuplicateMergesLater: Story = { args: { accounts: accountsOf(view([{ ...CLAUDE, slots: [AMBIENT, { ...duplicate, mergePostponed: true }] }])) } };

/** Running chats still on another account, with the restart that moves them. */
export const StaleChats: Story = { args: { accounts: accountsOf(view([{ ...CLAUDE, stale: ["Fix login", "Tidy README"] }])) } };

/** More than three: the rest are counted. */
export const ManyStaleChats: Story = { args: { accounts: accountsOf(view([{ ...CLAUDE, stale: ["Fix login", "Tidy README", "Ship 1.10", "Docs pass", "Perf"] }])) } };

/** The account in use is signed out, so the restart waits. */
export const StaleSignedOut: Story = { args: { accounts: accountsOf(view([{ ...CLAUDE, resolvedSlotId: SIGNED_OUT.id, stale: ["Fix login"] }])) } };

export const Restarting: Story = { args: { accounts: accountsOf(view([{ ...CLAUDE, stale: ["Fix login"], restarting: true }])) } };

/** Pinned to this workspace, and probing again. */
export const PinnedAndProbing: Story = { args: { accounts: accountsOf(view([{ ...CLAUDE, pinnedHere: true, probing: true }, CODEX])) } };

/** A failed action's notice, in the danger colour. */
export const ErrorNotice: Story = {
  args: {
    accounts: accountsOf(
      view([
        { ...CLAUDE, notice: { kind: "removeRefused", error: true, reason: { kind: "panesRunning", panes: [{ label: "Fix login", workspace: "acme" }] } } },
        { ...CODEX, notice: { kind: "signInFailed", error: true, failure: { kind: "exited", exitCode: 127, tail: "env: node: No such file or directory" } } },
        { ...GROK, notice: { kind: "cliMissing", error: true, binary: "grok" } },
        { ...ANTIGRAVITY, notice: { kind: "cliMissing", error: true, binary: "agy" } },
      ]),
    ),
  },
};

/** A notice that is news, not a failure. */
export const AddedNotice: Story = { args: { accounts: accountsOf(view([{ ...CLAUDE, notice: { kind: "added", slotId: WORK.id } }])) } };

/** A restart that left a chat mid-turn alone. */
export const RestartedNotice: Story = {
  args: { accounts: accountsOf(view([{ ...CLAUDE, notice: { kind: "restarted", error: false, count: 2, skipped: [{ kind: "midTurn", label: "Ship 1.10" }] } }])) },
};

/** No harness installed. */
export const NoHarness: Story = { args: { accounts: accountsOf(view([])) } };

/** The first read still running. */
export const Reading: Story = { args: { accounts: accountsOf(view([]), true) } };
