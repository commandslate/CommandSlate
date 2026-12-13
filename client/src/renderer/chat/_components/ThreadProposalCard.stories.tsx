import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { l10n } from "../../l10n.ts";
import { ThreadProposalCard } from "./ThreadProposalCard.tsx";

const proposal = {
  title: "Retry webhook deliveries with backoff",
  repo: "acme-api",
  branch: "feature/webhook-retries",
  brief:
    "Deliveries that time out are dropped today. Retry them up to five times with exponential backoff, record each attempt, and surface the last error on the webhook's page. Keep the existing signature check.",
};

/** A thread a teammate proposed, over the composer. */
const meta = {
  title: "Chat/ThreadProposalCard",
  component: ThreadProposalCard,
  args: { proposal, starting: false, onStart: fn(), onEdit: fn(), onDismiss: fn() },
} satisfies Meta<typeof ThreadProposalCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The reply has opened a thread block, with no title yet. */
export const Drafting: Story = { args: { proposal: null } };

/** The block's title is typed in full. */
export const DraftingTitled: Story = { args: { proposal: null, draftTitle: proposal.title } };

/** Waiting on the operator: Start thread, Edit first, Not now. */
export const Proposed: Story = {};

/** No repo or branch named: the workspace's only folder and the title's branch are used. */
export const NoRepoOrBranch: Story = { args: { proposal: { ...proposal, repo: undefined, branch: undefined } } };

/** Start thread was pressed, here or in another window. */
export const Starting: Story = { args: { starting: true } };

/** The start failed; it can be tried again. */
export const Failed: Story = { args: { error: l10n.proposal.threadCouldNotStart("acme-api has uncommitted changes on main") } };

/** It named a repo that is not one of the workspace's folders. */
export const UnknownRepo: Story = {
  args: { proposal: { ...proposal, repo: "acme-billing" }, error: l10n.proposal.threadNamesNoFolder("acme-billing", "acme-api, acme-web") },
};
