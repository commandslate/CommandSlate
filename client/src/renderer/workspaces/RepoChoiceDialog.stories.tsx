import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { ACME, sidebarStore } from "../../../.storybook/samples/sidebar.tsx";
import { RepoChoiceDialog, type RepoChoice } from "./RepoChoiceDialog.tsx";

const root = ACME.root!;
const repos = ["api", "web", "docs", "mobile", "infra", "design-tokens"].map((name) => `${root}/${name}`);

const choice = (extra: Partial<RepoChoice> = {}): RepoChoice => ({
  title: "Repos in Acme",
  workspaceDir: ACME.workspaceDir,
  root,
  repos,
  ticked: ACME.folders,
  confirm: "Save",
  onConfirm: fn(async () => undefined),
  ...extra,
});

/**
 * Which of a root folder's repos a space shows. Opened by Choose repos (the
 * space's own ticked) and Change root folder (the repos named as the space's
 * ticked). Unticked repos stay on disk.
 */
const meta = {
  title: "Workspaces/RepoChoiceDialog",
  component: RepoChoiceDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore() }) },
  args: { choice: choice(), onClose: fn() },
} satisfies Meta<typeof RepoChoiceDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A space's repos: three of the six in its root ticked. */
export const Default: Story = {};

/** A folder the space had from before it had a root, kept as a choice. */
export const OtherFolders: Story = { args: { choice: choice({ outside: ["/Users/sample/Code/legacy-billing"], ticked: [...ACME.folders, "/Users/sample/Code/legacy-billing"] }) } };

/** A root with no repos left. */
export const Empty: Story = { args: { choice: choice({ repos: [], ticked: [] }) } };

/** Everything unticked: Save is off. */
export const NoneTicked: Story = {
  play: async () => {
    // Some are ticked, so the first click ticks them all and the second clears them.
    const all = document.querySelector<HTMLElement>("[data-action=tick-all-repos]")!;
    await userEvent.click(all);
    await userEvent.click(all);
  },
};
