import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { mocked, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import { ACME, ROOT, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import type { HostRepoSource } from "../../../engine/wire.ts";
import { CloneDialog } from "./CloneDialog.tsx";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const GITHUB: HostRepoSource = {
  host: "github",
  cli: "gh",
  preferSsh: false,
  repos: [
    { fullName: "acme/acme-mobile", description: "The iOS and Android app", private: true, httpsUrl: "https://github.com/acme/acme-mobile.git", sshUrl: "git@github.com:acme/acme-mobile.git", updatedAt: daysAgo(0.1) },
    { fullName: "acme/design-tokens", description: "Colours, type and spacing, as JSON", private: false, httpsUrl: "https://github.com/acme/design-tokens.git", sshUrl: "git@github.com:acme/design-tokens.git", updatedAt: daysAgo(4) },
    { fullName: "sample/dotfiles", private: false, httpsUrl: "https://github.com/sample/dotfiles.git", sshUrl: "git@github.com:sample/dotfiles.git", updatedAt: daysAgo(90) },
  ],
};
const GITLAB: HostRepoSource = {
  host: "gitlab",
  cli: "glab",
  preferSsh: true,
  repos: [
    {
      fullName: "acme/platform/infrastructure/terraform-modules",
      description: "Every Terraform module the platform team keeps, from networking to the on-call dashboards",
      private: true,
      httpsUrl: "https://gitlab.com/acme/platform/infrastructure/terraform-modules.git",
      sshUrl: "git@gitlab.com:acme/platform/infrastructure/terraform-modules.git",
      updatedAt: daysAgo(12),
    },
  ],
};

const sources =
  (...listed: HostRepoSource[]): AskHandler<"hostRepos"> =>
  () => ({ type: "hostRepos", sources: listed });

const branches: AskHandler<"remoteBranches"> = () => ({ type: "remoteBranches", branches: ["main", "develop", "release/3.1"], defaultBranch: "main" });

/**
 * Clones a repo into the workspace's root. The engine answers `hostRepos`
 * (the signed-in gh and glab) and `remoteBranches` (half a second after the
 * link stops changing); Clone asks `cloneRepo`, left pending.
 */
const meta = {
  title: "Workspaces/CloneDialog",
  component: CloneDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore(), bridge: { ask: { hostRepos: sources(GITHUB, GITLAB), remoteBranches: branches } } }) },
  args: { place: { workspaceDir: ACME.workspaceDir }, root: ROOT, onCloned: fn(), onClose: fn() },
  argTypes: { initialUrl: { control: "text" } },
} satisfies Meta<typeof CloneDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing pasted: the repos the signed-in CLIs can see. */
export const Default: Story = {};

/** A link pasted before it opened: its name and, after a pause, its branches. */
export const WithLink: Story = { args: { initialUrl: "https://github.com/acme/acme-mobile.git" } };

/** A repo picked from the list. */
export const PickedRepo: Story = {
  play: async () => {
    const repo = await new Promise<HTMLElement>((found) => {
      const look = () => {
        const row = document.querySelector<HTMLElement>("[data-repo='acme/design-tokens']");
        if (row) found(row);
        else requestAnimationFrame(look);
      };
      look();
    });
    await userEvent.click(repo);
  },
};

/** The CLIs have not answered. */
export const ReadingRepos: Story = { parameters: mocked({ bridge: { ask: { hostRepos: () => undefined } } }) };

/** No signed-in CLI: how to sign one in. */
export const NoCli: Story = { parameters: mocked({ bridge: { ask: { hostRepos: sources() } } }) };

/** One CLI failed, in its own words; the other's repos still list. */
export const SourceError: Story = {
  parameters: mocked({ bridge: { ask: { hostRepos: sources(GITHUB, { ...GITLAB, repos: [], error: "glab: token expired, run glab auth login" }) } } }),
};

/** Signed in, nothing to list. */
export const NoRepos: Story = { parameters: mocked({ bridge: { ask: { hostRepos: sources({ ...GITHUB, repos: [] }) } } }) };

/** The link's branches could not be read: the default branch it is. */
export const BranchesUnavailable: Story = {
  args: { initialUrl: "git@example.com:acme/private.git" },
  parameters: mocked({ bridge: { ask: { remoteBranches: () => ({ type: "remoteBranches", branches: [], error: "Permission denied (publickey)." }) } } }),
};

/** Cloning: the engine has not answered `cloneRepo`. */
export const Cloning: Story = {
  args: { initialUrl: "https://github.com/acme/acme-mobile.git" },
  play: async () => {
    await userEvent.click(document.querySelector<HTMLElement>("[data-action=clone]")!);
  },
};

export const Refused: Story = {
  args: { initialUrl: "https://github.com/acme/acme-mobile.git" },
  parameters: mocked({ bridge: { ask: { cloneRepo: () => ({ ok: false, reason: "A folder named acme-mobile is already in acme." }) } } }),
  play: async () => {
    await userEvent.click(document.querySelector<HTMLElement>("[data-action=clone]")!);
  },
};
