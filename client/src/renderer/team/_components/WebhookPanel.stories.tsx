import type { Meta, StoryObj } from "@storybook/react-vite";

import type { TeammateWebhookReply } from "../../../engine/wire.ts";
import { WebhookPanel, WebhookWarning } from "./WebhookPanel.tsx";

const HOOK: TeammateWebhookReply = {
  type: "teammateWebhook",
  automationId: "issues",
  state: "listening",
  address: "http://127.0.0.1:24817/hook/5f0c9e1d7ab24c3e9d118a6b40c2f7e3",
  deliveries: [
    { id: "h2", atMs: Date.now() - 60_000, outcome: "started", event: "issues" },
    { atMs: Date.now() - 600_000, outcome: "badSecret", times: 4 },
    { atMs: Date.now() - 3_600_000, outcome: "duplicate", event: "push" },
  ],
};
const SECRET = "cswh_Zm9yLXRoZS1zdG9yeS1vbmx5LW5vdC1hLXNlY3JldA";
const actions = (hook: TeammateWebhookReply) => ({ read: async () => hook, replace: async () => ({ ...hook, state: "listening" as const, secret: SECRET }) });

/** What starts a webhook automation, inside its dialog. */
const meta = {
  title: "Team/WebhookPanel",
  component: WebhookPanel,
  args: { automationId: "issues", actions: actions(HOOK) },
} satisfies Meta<typeof WebhookPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Listening: Story = {};

/** Just made: the secret shows this once. */
export const SecretMade: Story = { args: { made: { ...HOOK, deliveries: [], secret: SECRET }, actions: actions({ ...HOOK, deliveries: [] }) } };

export const PortTaken: Story = { args: { actions: actions({ ...HOOK, state: "portTaken", deliveries: [] }) } };

/** Above it, when the bot's tools run without asking. */
export const Warning: Story = { render: () => <WebhookWarning /> };
