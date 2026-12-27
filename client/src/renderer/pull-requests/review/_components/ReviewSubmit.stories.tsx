import type { Meta, StoryObj } from "@storybook/react-vite";

import { REVIEW } from "../_lib/samples.ts";
import { ReviewSubmit } from "./ReviewSubmit.tsx";

const nothing = () => {};

/** The summary, the verdict and the button that posts the review. */
const meta = {
  title: "PullRequests/ReviewSubmit",
  component: ReviewSubmit,
  decorators: [(Story) => <div style={{ width: 280 }}>{Story()}</div>],
  args: { host: "github", viewer: "kit", verdicts: REVIEW.verdicts, summary: "Two small things, then good to go.", comments: 2, onSummary: nothing, onSubmit: nothing, submitting: false, held: null },
} satisfies Meta<typeof ReviewSubmit>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {};
export const Empty: Story = { args: { summary: "", comments: 0 } };
export const Submitting: Story = { args: { submitting: true } };
export const OwnRequest: Story = { args: { verdicts: [{ verdict: "comment" }, { verdict: "approve", blocked: "own" }, { verdict: "requestChanges", blocked: "own" }] } };
/** GitLab has no request for changes. */
export const GitLab: Story = { args: { host: "gitlab", verdicts: [{ verdict: "comment" }, { verdict: "approve" }] } };
