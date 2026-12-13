import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { MATE_REVIEWER, MATE_SCOPER, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import { TeammateIntro } from "./TeammateIntro.tsx";

/** A bot's empty chat: its face on a glow of its colour, its role, and the agent and model it runs on. */
const meta = {
  title: "Team/TeammateIntro",
  component: TeammateIntro,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore({ view: "team", teammateId: MATE_SCOPER.id }) }) },
  args: { mate: MATE_SCOPER },
} satisfies Meta<typeof TeammateIntro>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No model picked: the agent's default is named. */
export const Default: Story = {};

/** A picked model and reasoning level. */
export const Picked: Story = { args: { mate: { ...MATE_REVIEWER, model: "sonnet", effort: "high" } } };

export const Working: Story = { args: { mate: { ...MATE_SCOPER, state: "working", activity: "building" } } };
