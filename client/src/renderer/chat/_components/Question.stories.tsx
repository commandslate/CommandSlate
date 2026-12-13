import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";

import type { OperatorQuestion } from "../../../engine/wire.ts";
import { Question } from "./Question.tsx";

const asked = (fields: Partial<OperatorQuestion>): OperatorQuestion => ({
  requestId: "q-1",
  question: "Which bucket should a signed-in user fall back to when their account has no plan?",
  multi: false,
  options: [
    { label: "Anonymous", description: "60 requests a minute, the same as a visitor" },
    { label: "Free plan", description: "600 requests a minute" },
    { label: "Refuse the request" },
  ],
  allowFreeText: true,
  kind: "question",
  askedAt: Date.now() - 30_000,
  timeoutSeconds: 600,
  ...fields,
});

const meta = {
  title: "Chat/Question",
  component: Question,
  args: { asked: asked({}), onAnswer: fn(async () => {}) },
  argTypes: { asked: { control: "object" } },
} satisfies Meta<typeof Question>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Pick one, or type an answer of your own. */
export const PickOne: Story = {};

/** Any number of options may be ticked. */
export const PickAny: Story = {
  args: {
    asked: asked({
      requestId: "q-multi",
      question: "Which services should get the new limiter in this change?",
      multi: true,
      options: [{ label: "acme-api" }, { label: "acme-web", description: "Its server routes only" }, { label: "acme-mobile", description: "The sync endpoint" }, { label: "billing" }],
    }),
  },
};

/** Options only: no line for the operator's own words. */
export const OptionsOnly: Story = { args: { asked: asked({ requestId: "q-options", allowFreeText: false }) } };

/** No options: the agent wants words. */
export const FreeTextOnly: Story = {
  args: { asked: asked({ requestId: "q-free", question: "What should the 429 response body say to a signed-in user?", options: [] }) },
};

export const LongQuestion: Story = {
  args: {
    asked: asked({
      requestId: "q-long",
      question:
        "The limiter currently keys on the client IP, which puts everyone behind the office proxy in one bucket. I can key it on the account for signed-in requests and keep the IP for visitors, but that changes what the dashboard counts as a client, and the alerting thresholds were tuned on IP counts. Should I change the dashboard as well, or leave it on IPs and add a second chart?",
      options: [
        { label: "Change the dashboard too", description: "One meaning of client everywhere; the alert thresholds need re-tuning after a week of data" },
        { label: "Add a second chart", description: "The old chart stays as it is and the alerts keep working unchanged" },
      ],
    }),
  },
};

/** An option picked, so Submit is live. */
export const Picked: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector('[data-option="Free plan"]')!);
    await expect(canvasElement.querySelector('[data-action="submit"]')).toBeEnabled();
  },
};

/** Sent and waiting on the agent: every control holds. */
export const Answering: Story = {
  args: { onAnswer: fn(() => new Promise<void>(() => {})) },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(canvasElement.querySelector('[data-option="Anonymous"]')!);
    await userEvent.click(canvasElement.querySelector('[data-action="submit"]')!);
    await expect(args.onAnswer).toHaveBeenCalledWith("q-1", { selected: ["Anonymous"], freeText: undefined });
  },
};
