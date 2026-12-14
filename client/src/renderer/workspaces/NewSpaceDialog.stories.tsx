import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";

import type { HostRepo } from "../../engine/wire.ts";
import { mocked, SAMPLE_MACHINE, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import { rootFoldersReply, WORKSPACES_ROOT, workspacesRootReply } from "../../../.storybook/samples/hub.tsx";
import { NewSpaceDialog } from "./NewSpaceDialog.tsx";

const repo = (fullName: string, updatedAt: string): HostRepo => ({
  fullName,
  private: false,
  httpsUrl: `https://github.com/${fullName}`,
  sshUrl: `git@github.com:${fullName}.git`,
  updatedAt,
});

const meta = {
  title: "Workspaces/NewSpaceDialog",
  component: NewSpaceDialog,
  args: { onClose: fn() },
  parameters: mocked({
    store: { machine: SAMPLE_MACHINE, status: { ...SAMPLE_STATUS, capabilities: ["wsicon1", "pname1"] } },
    bridge: {
      ask: {
        workspacesRoot: () => workspacesRootReply(),
        rootFolders: (body) => rootFoldersReply(body.root ?? WORKSPACES_ROOT),
        nameProject: () => ({ type: "projectNames", names: ["PixelForge", "Credit Studio", "Lumen"] }),
        hostRepos: () => ({
          type: "hostRepos",
          sources: [
            {
              host: "github",
              cli: "gh",
              preferSsh: false,
              repos: [repo("acme/rate-limiter", "2026-12-12T10:00:00Z"), repo("acme/billing", "2026-12-10T10:00:00Z"), repo("kieran/dotfiles", "2026-11-02T10:00:00Z")],
            },
          ],
        }),
        createFolder: (body) => ({ type: "folder", path: `${"root" in body ? body.root : WORKSPACES_ROOT}/${body.name}` }),
        // cloneRepo is left unanswered, so a clone stays under way in its row.
      },
    },
  }),
} satisfies Meta<typeof NewSpaceDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const found = <T extends Element>(selector: string) => waitFor(() => document.querySelector<T>(selector) ?? Promise.reject(new Error(`no ${selector} yet`)));
/** The confirm screen, once the name is filled in as [name]. */
const named = (name: string) =>
  waitFor(() => {
    const field = document.querySelector<HTMLInputElement>("[role=dialog] [data-field='project-name']");
    return field?.value === name ? field : Promise.reject(new Error(`not named ${name} yet`));
  });

/** New project, from the sidebar: what are we building? The composer, then Open folder, Clone repo and Start blank. */
export const Start: Story = {};

/** Clone repo: the cards make way for a link field, with the operator's own repos under it. */
export const CloneLink: Story = {
  play: async () => {
    await userEvent.click(await found("[data-action='space-from-link']"));
    await found("[data-action='pick-host-repo']");
  },
};

const PICKS_ACME = mocked({ bridge: { methods: { pickFolders: async () => [`${WORKSPACES_ROOT}/acme`] } } });

/** Open folder on a folder of repos: named Acme from the folder, it stays where it is, its repos listed with switches, all on. */
export const FolderConfirm: Story = {
  parameters: PICKS_ACME,
  play: async () => {
    await userEvent.click(await found("[data-action='space-from-folders']"));
    await named("Acme");
    await found("[data-space-repos] [data-repo='acme-api']");
    await expect(document.querySelector("[data-action='space-create']")?.textContent).toBe("Create Acme");
  },
};

/** Clone repo with a link: named after the repo, cloning at once in its row while the confirm screen shows. */
export const CloneConfirm: Story = {
  play: async () => {
    await userEvent.click(await found("[data-action='space-from-link']"));
    await userEvent.type(await found<HTMLInputElement>("[data-field='clone-link']"), "https://github.com/acme/rate-limiter{Enter}");
    await named("Rate Limiter");
    await found("[data-cloning='rate-limiter']");
  },
};

/** A repo with a generic name ("web") is named after its owner. */
export const CloneGenericName: Story = {
  play: async () => {
    await userEvent.click(await found("[data-action='space-from-link']"));
    await userEvent.type(await found<HTMLInputElement>("[data-field='clone-link']"), "git@github.com:pixel-forge/web.git{Enter}");
    await named("Pixel Forge");
  },
};

/** Described and sent: the quick model's first name filled in, and what it builds. */
export const IdeaConfirm: Story = {
  play: async () => {
    await userEvent.type(await found<HTMLTextAreaElement>("[data-action='idea']"), "a credits-based AI image and video app{Enter}");
    await named("PixelForge");
  },
};

/** Start blank: "Untitled project", nothing to fill in. */
export const BlankConfirm: Story = {
  play: async () => {
    await userEvent.click(await found("[data-action='space-empty']"));
    await named("Untitled project");
  },
};
