import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import type { PullRequestReview } from "../../../engine/wire.ts";
import { REVIEW, STRAY } from "./_lib/samples.ts";
import { ReviewDialog } from "./ReviewDialog.tsx";

/** A review the engine answers with; its draft changes are taken and nothing is posted. */
const answering = (review: PullRequestReview) =>
  mocked({
    bridge: {
      ask: {
        pullRequestReview: () => ({ type: "pullRequestReview", review }),
        pullRequestDraft: () => ({ type: "pullRequestDraft", draft: review.draft }),
        pullRequestViewed: () => ({ type: "pullRequestDraft", draft: review.draft }),
        submitPullRequestReview: () => ({ type: "pullRequestSent", outcome: "moved", draft: review.draft }),
      },
    },
  });

/** A pull request read, commented on and reviewed in the app. */
const meta = {
  title: "PullRequests/ReviewDialog",
  component: ReviewDialog,
  args: { scopeKey: "t:t-1", scope: { threadId: "t-1" }, repo: "acme-api", number: 412, reference: "#412", title: REVIEW.title, now: Date.now(), onClose: () => {} },
  parameters: { layout: "fullscreen", ...answering(REVIEW) },
} satisfies Meta<typeof ReviewDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
/** A push took a commented line away: the comment is kept and shown. */
export const AfterAPush: Story = { parameters: answering({ ...REVIEW, draft: { ...REVIEW.draft, comments: [...REVIEW.draft.comments, STRAY] } }) };
/** The host never answered the last submit. */
export const NotKnown: Story = { parameters: answering({ ...REVIEW, draft: { ...REVIEW.draft, sending: true } }) };
/** The thread is on another computer. */
export const Elsewhere: Story = { parameters: answering({ ...REVIEW, canSubmit: false }) };
