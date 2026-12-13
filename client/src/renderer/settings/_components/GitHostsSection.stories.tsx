import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { SETTINGS_STATUS, settingsColumn, statusWith } from "../../../../.storybook/mocks/settingsEngine.tsx";
import type { GitCli, GitHostCli } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { GitHostsSection } from "./GitHostsSection.tsx";

const GIT: GitCli = { state: "ready", version: "git version 2.52.0", name: "Sample Person", email: "sample@example.com" };
const NO_GIT: GitCli = { state: "missing" };

const MIXED: GitHostCli[] = [
  { id: "github", cli: "gh", state: "ready", version: "gh version 2.103.3 (2026-10-26)", account: "octocat on github.com" },
  { id: "gitlab", cli: "glab", state: "signedOut", version: "glab 1.125.0" },
  { id: "gitea", cli: "gt", state: "missing" },
];

const READY: GitHostCli[] = [
  MIXED[0]!,
  { id: "gitlab", cli: "glab", state: "ready", version: "glab 1.125.0", account: "sample on gitlab.com" },
  { id: "gitea", cli: "gt", state: "ready", version: "gt version 2.1.0", account: "sample on git.example.org" },
];

const MISSING = MIXED.map((host): GitHostCli => ({ ...host, state: "missing", version: null, account: null }));

const answer = (hosts: GitHostCli[], git: GitCli = GIT) => ({ gitHostClis: () => ({ type: "gitHostClis" as const, git, hosts }) });

const meta = {
  title: "Settings/GitHostsSection",
  component: GitHostsSection,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, settings: {} }, bridge: { ask: answer(MIXED) } }),
} satisfies Meta<typeof GitHostsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** macOS: Git ready, GitHub connected, GitLab signed out, Gitea not installed; each that is not ready lists its steps. */
export const Mixed: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(await page.findByText(l10n.gitHosts.git.commitsAs("Sample Person <sample@example.com>"))).toBeInTheDocument();
    await expect(page.getByText("brew install gitea-cli")).toBeInTheDocument();
    await expect(page.getByText("gt auth login")).toBeInTheDocument();
    await expect(page.queryByText(/azure|bitbucket/i)).toBeNull();
    await expect(page.getAllByRole("button", { name: l10n.gitHosts.checkNow })).toHaveLength(3);
  },
};

/** Everything ready: each card names its account and version, with no steps. */
export const AllConnected: Story = { parameters: mocked({ bridge: { ask: answer(READY) } }) };

/** macOS without Apple's command line tools: Git installs with them, then asks for a name and email. */
export const NoGit: Story = {
  parameters: mocked({ bridge: { ask: answer(READY, NO_GIT) } }),
  play: async ({ canvasElement }) => {
    const card = within((await within(canvasElement).findByText("xcode-select --install")).closest("article")!);
    await expect(card.getByText(l10n.gitHosts.git.installMac)).toBeInTheDocument();
    await expect(card.getByText(`git config --global user.email "${l10n.gitHosts.git.emailPlaceholder}"`)).toBeInTheDocument();
  },
};

/** Git installed with a name but no email: only the email is asked for. */
export const GitUnnamed: Story = {
  parameters: mocked({ bridge: { ask: answer(READY, { state: "unnamed", version: "git version 2.52.0", name: "Sample Person" }) } }),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(await page.findByText(l10n.gitHosts.git.state.unnamed)).toBeInTheDocument();
    await expect(page.queryByText(/user\.name/)).toBeNull();
    await expect(page.getByText(/user\.email/)).toBeInTheDocument();
  },
};

/** Linux: apt installs Git, Homebrew installs gt, GitHub and GitLab point to their guides. */
export const Linux: Story = {
  parameters: mocked({
    store: { machine: { ...SAMPLE_MACHINE, platform: "linux", home: "/home/sample" } },
    bridge: { ask: answer(MISSING, NO_GIT) },
  }),
};

/** Windows: winget installs Git, GitHub's and GitLab's CLI; Gitea's points to its guide. */
export const Windows: Story = {
  parameters: mocked({
    store: { machine: { ...SAMPLE_MACHINE, platform: "win32", home: "C:\\Users\\sample" } },
    bridge: { ask: answer(MISSING, NO_GIT) },
  }),
};

/** The first check has not answered: the cards hold their places. */
export const Checking: Story = { parameters: mocked({ bridge: { ask: { gitHostClis: () => undefined } } }) };

/** Check now reads again; after signing in to GitLab it shows connected. */
export const CheckAgain: Story = {
  parameters: mocked({
    bridge: {
      ask: (() => {
        let asked = 0;
        return { gitHostClis: () => ({ type: "gitHostClis" as const, git: GIT, hosts: asked++ === 0 ? MIXED : [MIXED[0]!, READY[1]!, MIXED[2]!] }) };
      })(),
    },
  }),
  play: async ({ canvasElement }) => {
    const card = await within(canvasElement).findByText(l10n.gitHosts.state.signedOut);
    await userEvent.click(within(card.closest("article")!).getByRole("button", { name: l10n.gitHosts.checkNow }));
    await expect(await within(canvasElement).findByText(l10n.gitHosts.signedInAs("sample on gitlab.com"))).toBeInTheDocument();
  },
};

/** The check failed outright. */
export const Failed: Story = { parameters: mocked({ bridge: { ask: { gitHostClis: () => ({ ok: false, reason: "The engine stopped answering." }) } } }) };

/** An engine before gtw1: nothing is checked and the page says to restart it. */
export const NotServed: Story = { parameters: mocked({ store: { status: statusWith("set1", "wset1") } }) };
