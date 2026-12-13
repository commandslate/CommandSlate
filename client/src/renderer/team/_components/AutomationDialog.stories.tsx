import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { AutomationDialog } from "./AutomationDialog.tsx";

/** Makes or changes a bot's automation, from its Home's Planned lane: name, what it does, and when. */
const meta = {
  title: "Team/AutomationDialog",
  component: AutomationDialog,
  parameters: { layout: "fullscreen" },
  args: { onSave: fn(async () => {}), onClose: fn() },
} satisfies Meta<typeof AutomationDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A new one: weekdays at 09:00 until changed. */
export const New: Story = {};

export const EditSchedule: Story = {
  args: {
    automation: { id: "triage", name: "Morning triage", prompt: "Triage new issues and start threads for the clear ones.", when: { every: "weekly", day: "fri", at: "17:00" } },
    onDelete: fn(async () => {}),
  },
};

export const EditCron: Story = {
  args: { automation: { id: "ci", name: "Nightly sweep", prompt: "Look for flaky tests.", when: { cron: "30 2 * * *" } }, onDelete: fn(async () => {}) },
};

export const EditEvent: Story = {
  args: { automation: { id: "spec", name: "Spec watch", prompt: "Re-read the spec and flag what changed.", when: { on: "file.changed", path: "SPEC.md" } }, onDelete: fn(async () => {}) },
};

/** The engine refused the save; the dialog stays open and says why. */
export const Refused: Story = {
  args: { automation: { id: "x", name: "Refused", prompt: "p", when: { every: "daily", at: "09:00" } }, onSave: fn(async () => Promise.reject(new Error("team.json is read-only."))) },
};
