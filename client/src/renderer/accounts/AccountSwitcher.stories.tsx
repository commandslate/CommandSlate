import type { Meta, StoryObj } from "@storybook/react-vite";

import { ALL, ANTIGRAVITY, CODEX, engine, GROK, NAMED, READY, SIGNING_IN, view } from "../../../.storybook/fixtures/accounts.ts";
import { clickFirst, clickInPage } from "../../../.storybook/fixtures/play.ts";
import { mocked, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import { PROVIDERS as STORE_PROVIDERS } from "../../../.storybook/samples/sidebar.tsx";
import { AccountSwitcher } from "./AccountSwitcher.tsx";

const SPACE = "/Users/sample/Developer/Workspaces/acme";

const meta = {
  title: "Accounts/AccountSwitcher",
  component: AccountSwitcher,
  // A strip of the bottom bar, low in the frame so the panel opens upward as it does there.
  decorators: [
    (Story) => (
      <div style={{ paddingTop: 560 }}>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 4, height: 26, alignItems: "center", padding: "0 8px", borderTop: "1px solid var(--cs-border)", background: "var(--cs-frame)" }}>{Story()}</div>
      </div>
    ),
  ],
  parameters: engine(ALL),
} satisfies Meta<typeof AccountSwitcher>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The account Claude Code starts new panes on; the tooltip names every harness's. */
export const Default: Story = {};

/** A click opens the switcher, read again as it opens. */
export const Open: Story = { play: clickFirst('[data-action="account-switcher"]') };

/** Every account named, the system ones too: the bar and the panel show names, never an email. */
export const Named: Story = { parameters: engine(NAMED) };

/** Named and open: a click on a name renames it in place. */
export const NamedOpen: Story = { ...Named, play: Open.play };

/** A system account's Rename: its name turns into a field. */
export const Renaming: Story = {
  ...Named,
  play: async (context) => {
    await Open.play?.(context);
    await clickInPage('[data-provider="claude"] [data-slot="ambient"] [data-action="accounts-more"]')(context);
    await clickInPage('[data-action="accounts-rename"]')(context);
  },
};

/** A sign-in running: a spinner in place of the icon. */
export const SigningIn: Story = { parameters: engine(SIGNING_IN) };

/** The space starts new work on Codex: Codex leads, with its logo and account. */
export const SpaceDefaultCodex: Story = {
  parameters: mocked({
    store: {
      status: { ...READY, capabilities: [...READY.capabilities, "wset1"] },
      workspaceDir: SPACE,
      providers: STORE_PROVIDERS,
      spaceDefaults: { [SPACE]: { agent: "codex", model: null, effort: null } },
    },
    bridge: { ask: { harnessAccounts: () => ({ type: "harnessAccounts", ...ALL }) } },
  }),
};

/** The space names Grok, which is not installed: Claude Code leads as it does with nothing set. */
export const SpaceDefaultNotInstalled: Story = {
  parameters: mocked({
    store: { status: READY, workspaceDir: SPACE, providers: STORE_PROVIDERS, spaceDefaults: { [SPACE]: { agent: "grok", model: null, effort: null } } },
    bridge: { ask: { harnessAccounts: () => ({ type: "harnessAccounts", ...ALL }) } },
  }),
};

/** No Claude Code: the first harness leads. */
export const NoClaude: Story = { parameters: engine(view([CODEX, GROK, ANTIGRAVITY])) };

/** No harness installed: a plain Accounts segment. */
export const NoHarness: Story = { parameters: engine(view([])), play: Open.play };

/** An engine without hacct1: nothing shows. */
export const EngineWithoutAccounts: Story = { parameters: mocked({ store: { status: SAMPLE_STATUS } }) };
