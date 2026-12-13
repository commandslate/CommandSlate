import type { Meta, StoryObj } from "@storybook/react-vite";

import { AMBIENT, ANTIGRAVITY, CLAUDE, CODEX, SIGNED_OUT, view } from "../../../../.storybook/fixtures/accounts.ts";
import { clickFirst, clickInPage } from "../../../../.storybook/fixtures/play.ts";
import { mocked, SAMPLE_MACHINE, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SAMPLE_WORKSPACE, SETTINGS_STATUS, settingsColumn, statusWith, workspaceSettingsAsks } from "../../../../.storybook/mocks/settingsEngine.tsx";
import type { AccountsView } from "../../accounts/accounts.ts";
import { IntegrationsSection } from "./IntegrationsSection.tsx";

const HOUR = 3_600_000;

const harnesses = [
  { providerId: "claude", displayName: "Claude Code", binary: "claude", installed: true, state: "signedIn", homeEnvVar: "CLAUDE_CONFIG_DIR", homePath: "/Users/sample/.claude", credentialFilePresent: true },
  { providerId: "codex", displayName: "Codex", binary: "codex", installed: true, state: "notSignedIn", homeEnvVar: "CODEX_HOME", homePath: "/Users/sample/.codex", credentialFilePresent: false },
  { providerId: "grok", displayName: "Grok", binary: "grok", installed: false, state: "unknown", unknownReason: "notInstalled", credentialFilePresent: false },
  { providerId: "antigravity", displayName: "Google Antigravity", binary: "agy", installed: true, state: "signedIn", homePath: "/Users/sample/.gemini", credentialFilePresent: true },
];

const updates = (statuses: Record<string, unknown>[]) => ({ type: "cliUpdates" as const, enabled: true, waitsForClosedSessions: false, revision: 1, statuses });

const asks = {
  ...appSettingsAsks,
  ...workspaceSettingsAsks(),
  harnessAuth: () => ({ type: "harnessAuth" as const, harnesses }),
  cliUpdates: () =>
    updates([
      { providerId: "claude", phase: "upToDate", version: "2.4.1", checkedAtMs: Date.now() - HOUR },
      { providerId: "codex", phase: "waitingForIdle", version: "0.98.0", latest: "0.99.2", checkedAtMs: Date.now() - 2 * HOUR },
      { providerId: "grok", phase: "notInstalled" },
      { providerId: "antigravity", phase: "upToDate", version: "1.5.19", checkedAtMs: Date.now() - HOUR },
    ]),
};

/** The account hub as the engine answers it: Claude Code with three accounts, Codex signed out, Google Antigravity's one; Grok is not installed. */
const ACCOUNTS = view([CLAUDE, { ...CODEX, slots: [{ ...AMBIENT, label: undefined, probedLabel: undefined, state: "notSignedIn" }] }, ANTIGRAVITY]);

/** The engine answering every account read and action with [answer]. */
const hub = (answer: AccountsView) => {
  const reply: AskHandler<"harnessAccounts"> = () => ({ type: "harnessAccounts", ...answer });
  const acted: AskHandler<"harnessAccountAction"> = () => ({ type: "harnessAccounts", ...answer });
  return { harnessAccounts: reply, harnessAccountAction: acted };
};

const meta = {
  title: "Settings/IntegrationsSection",
  component: IntegrationsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: statusWith(...(SETTINGS_STATUS.capabilities ?? []), "hacct1"), machine: SAMPLE_MACHINE, workspaceDir: SAMPLE_WORKSPACE, settings: {} },
    bridge: { ask: { ...asks, ...hub(ACCOUNTS) } },
  }),
} satisfies Meta<typeof IntegrationsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each agent with its accounts: Claude Code on Work, with a signed-out one
 * that offers Sign in; Codex signed out with an update waiting; Grok not
 * installed; Google Antigravity's own sign-in, which has no second account.
 */
export const Default: Story = {};

/** Claude Code's signed-out account signing in: the page to open, Cancel, and the code field. */
export const SigningIn: Story = {
  parameters: mocked({ bridge: { ask: hub({ ...ACCOUNTS, signingIn: { providerId: "claude", slotId: SIGNED_OUT.id }, loginStatus: { phase: "awaitingBrowser", url: "https://claude.ai/oauth/authorize?code=true&client_id=sample&state=sample" } }) } }),
};

/** An added account's actions opened: sign in again, use only in this space, rename, remove. */
export const AccountActions: Story = { play: clickFirst('[data-provider="claude"] [data-slot="acct-1a2b3c4d"] [data-action="accounts-more"]') };

/** Remove chosen from an account's menu: the question before its folder and history go. */
export const RemoveAccount: Story = {
  play: async (context) => {
    await clickFirst('[data-provider="claude"] [data-slot="acct-1a2b3c4d"] [data-action="accounts-more"]')(context);
    await clickInPage('[data-action="accounts-remove"]')(context);
  },
};

/** An engine without the account hub: each agent's sign-in state as its status command reads it. */
export const NoAccountHub: Story = { parameters: mocked({ store: { status: SETTINGS_STATUS } }) };

/** Every harness is still being probed. */
export const Checking: Story = { parameters: mocked({ bridge: { ask: { harnessAuth: () => undefined } } }) };

/** Status commands that could not answer: no probe, an inconclusive one, and Node missing. */
export const Unknown: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        harnessAuth: () => ({
          type: "harnessAuth" as const,
          harnesses: [
            { ...harnesses[0], state: "unknown", unknownReason: "probeInconclusive" },
            { ...harnesses[1], state: "unknown", unknownReason: "nodeMissing" },
            { ...harnesses[2], installed: true, state: "unknown", unknownReason: "noProbe", credentialFilePresent: true },
            { ...harnesses[3], state: "notSignedIn", credentialFilePresent: false },
          ],
        }),
      },
    },
  }),
};

/** One CLI updating, one updated, one failed for want of permission. */
export const Updating: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        harnessAuth: () => ({ type: "harnessAuth" as const, harnesses: harnesses.map((h) => ({ ...h, installed: true, state: "signedIn" })) }),
        cliUpdates: () =>
          updates([
            { providerId: "claude", phase: "updating", version: "2.4.1", latest: "2.5.0", checkedAtMs: Date.now() },
            { providerId: "codex", phase: "updated", version: "0.99.2", checkedAtMs: Date.now() },
            {
              providerId: "grok",
              phase: "failed",
              version: "1.2.0",
              checkedAtMs: Date.now(),
              failure: { kind: "permission", detail: "EACCES: permission denied, mkdir '/usr/local/lib/node_modules'", command: "sudo npm install -g @xai/grok@latest" },
            },
            { providerId: "antigravity", phase: "updating", version: "1.5.19", latest: "1.6.0", checkedAtMs: Date.now() },
          ]),
      },
    },
  }),
};

/** No workspace open: the MCP rows are inert. */
export const NoWorkspace: Story = { parameters: mocked({ store: { workspaceDir: null } }) };
