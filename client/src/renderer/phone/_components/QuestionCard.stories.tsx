import type { Meta, StoryObj } from "@storybook/react-vite";

import { QuestionCard } from "./QuestionCard.tsx";

const asked = {
  requestId: "q",
  question: "Which chart library should this use?",
  multi: false,
  options: [{ label: "ECharts", description: "Already in the app" }, { label: "Plain SVG" }],
  allowFreeText: true,
  kind: "question",
  askedAt: 0,
  timeoutSeconds: 600,
};
const meta = { title: "Phone/QuestionCard", component: QuestionCard, args: { asked, away: false, onAnswer: async () => true } } satisfies Meta<typeof QuestionCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PickOne: Story = {};
export const PickAny: Story = { args: { asked: { ...asked, multi: true, allowFreeText: false } } };
