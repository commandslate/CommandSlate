import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import type { TeammateWebhookReply } from "../../../engine/wire.ts";
import { AutomationDialog } from "./AutomationDialog.tsx";

/** Makes or changes a bot's automation, from its Home's Planned lane: name, what it does, and when. */
const meta = {
  title: "Team/AutomationDialog",
  component: AutomationDialog,
  parameters: { layout: "fullscreen" },
  args: { onSave: fn(async () => "id"), onClose: fn() },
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

const HOOK: TeammateWebhookReply = { type: "teammateWebhook", automationId: "issues", state: "listening", address: "http://127.0.0.1:24817/hook/5f0c9e1d7ab24c3e9d118a6b40c2f7e3", deliveries: [{ id: "h1", atMs: Date.now(), outcome: "started", event: "issues" }] };
const webhooks = { read: async () => HOOK, replace: async () => ({ ...HOOK, secret: "cswh_Zm9yLXRoZS1zdG9yeS1vbmx5LW5vdC1hLXNlY3JldA" }) };

/** Started by an HTTP POST, on a bot whose tools run without asking. */
export const EditWebhook: Story = {
  args: { automation: { id: "issues", name: "Triage issues", prompt: "Label the issue and say what it needs.", when: { on: "webhook" } }, webhooks, unasked: true, onDelete: fn(async () => {}) },
};

/** The engine refused the save; the dialog stays open and says why. */
export const Refused: Story = {
  args: { automation: { id: "x", name: "Refused", prompt: "p", when: { every: "daily", at: "09:00" } }, onSave: fn(async () => Promise.reject(new Error("team.json is read-only."))) },
};
