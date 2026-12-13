import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { MATE_REVIEWER, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import { RemoveTeammate } from "./RemoveTeammate.tsx";

const confirm = async () => {
  await userEvent.click(document.querySelector<HTMLElement>("[data-action=confirm-remove-teammate]")!);
};

/** Asks before the open teammate leaves the team. Remove asks `removeTeammate`; unanswered, it stays busy. */
const meta = {
  title: "Team/RemoveTeammate",
  component: RemoveTeammate,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore({ view: "team", teammateId: MATE_REVIEWER.id }) }) },
  args: { name: MATE_REVIEWER.name, onClose: fn() },
} satisfies Meta<typeof RemoveTeammate>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const LongName: Story = { args: { name: "Release notes and changelog keeper for the platform team" } };

/** Confirmed, the engine not answered yet. */
export const Busy: Story = { play: confirm };

export const Refused: Story = {
  parameters: mocked({ bridge: { ask: { removeTeammate: () => ({ ok: false, reason: "team.json is read-only." }) } } }),
  play: confirm,
};
