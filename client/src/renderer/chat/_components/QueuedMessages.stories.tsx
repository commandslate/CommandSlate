import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { QueuedMessages } from "./QueuedMessages.tsx";

const SCREENSHOT = "/Users/sample/Desktop/limits-dashboard.png";

const meta = {
  title: "Chat/QueuedMessages",
  component: QueuedMessages,
  args: {
    messages: [{ text: "Run the limiter tests in acme-web too", files: [] }],
    onRemove: fn(),
    onEdit: fn(),
    onMove: fn(),
    onSendNow: fn(),
    onSendAllNow: fn(),
    canSendNow: true,
  },
  argTypes: { messages: { control: "object" } },
  parameters: mocked({ store: { machine: SAMPLE_MACHINE, settings: {} } }),
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 720 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof QueuedMessages>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Enter queues (the default): the hint names the chord that sends the queue into the reply. */
export const One: Story = {};

const TWO = [
  { text: "Run the limiter tests in acme-web too", files: [] },
  { text: "And the mobile ones", files: [] },
];

/** Enter steers: the chord queues what is typed, so the hint says it sends the queue from an empty box. */
export const Steers: Story = { args: { steers: true, messages: TWO } };

/** A harness where sending now interrupts the current step: Send now's tooltip says so. */
export const Interrupts: Story = { args: { sendNowMode: "interrupt", messages: TWO } };

/** A harness that cannot take a message mid-reply: Send now stays in place, off, its tooltip the engine's reason. */
export const SendNowBlocked: Story = {
  args: { messages: TWO, canSendNow: false, sendNowMode: "none", sendNowBlocked: "Grok can not take a message mid-reply yet, so it waits for the reply to end." },
};

/** Off macOS the hint and the tooltips name Ctrl and Alt. */
export const Windows: Story = { args: { messages: TWO }, parameters: mocked({ store: { machine: { ...SAMPLE_MACHINE, platform: "win32", home: "C:\\Users\\sample" } } }) };

/** Both queue shortcuts rebound: the newest row's Edit and the oldest row's Send now name the new chords in their tooltips. */
export const ReboundShortcuts: Story = {
  args: { messages: TWO },
  parameters: mocked({ store: { settings: { keyBindings: { editLatestQueued: "meta+e", steerOldestQueued: "alt+enter" } } } }),
};

/** Oldest first; each goes when the turn before it ends. */
export const Several: Story = {
  args: {
    messages: [
      { text: "Run the limiter tests in acme-web too", files: [] },
      { text: "Here is what the dashboard shows now", files: [SCREENSHOT] },
      { text: "", files: [SCREENSHOT, "/Users/sample/Desktop/alerts.csv"] },
    ],
  },
};

/** A slash command and a custom prompt stay as sent: no edit and no Send now, only remove. */
export const Locked: Story = {
  args: {
    messages: [
      { text: "/compact", files: [] },
      { text: "/prompts:triage", files: [], payload: "Triage the open issues in acme-web" },
      { text: "Then summarise what changed", files: [] },
    ],
  },
};

/** A chat that cannot take a message mid-reply (Grok, Google Antigravity): no Send now. */
export const NoSendNow: Story = { args: { canSendNow: false, messages: TWO } };

/** A held message that refers to other threads: a mark says how many, beside its files. */
export const ReferringToThreads: Story = {
  args: {
    messages: [
      {
        text: "Key the limiter the way these did",
        files: [SCREENSHOT],
        threadRefs: [
          { threadId: "t-1", title: "Rate limit the public API" },
          { threadId: "t-3", title: "Share types between web and api" },
        ],
      },
    ],
  },
};

/** Files only: the line says how many. */
export const FilesOnly: Story = { args: { messages: [{ text: "", files: [SCREENSHOT, "/Users/sample/Desktop/alerts.csv"] }] } };

export const LongText: Story = {
  args: {
    messages: [
      {
        text: "Once that is done, move the limiter into its own package, keep the old header names for one release so the mobile app can switch, and write up the new limits in the API reference with an example of the 429 body",
        files: [SCREENSHOT],
      },
    ],
  },
};

/** Nothing queued: nothing drawn. */
export const Empty: Story = { args: { messages: [] } };
