import type { Meta, StoryObj } from "@storybook/react-vite";

import { message } from "../../../../.storybook/fixtures/chat.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { ThinkingStep } from "./ThinkingStep.tsx";

const THOUGHT = [
  "The refresh reads the cached token, so an expired one is handed straight back.",
  "",
  "readToken takes an options bag already; `fresh: true` skips the cache. If that comes back empty the session really is over, and the caller should hear it as its own error rather than a null it has to check.",
  "",
  "The login page can read a reason from the query string.",
].join("\n");

const openRow = clickFirst("button[aria-expanded]");

const meta = {
  title: "Chat/ThinkingStep",
  component: ThinkingStep,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { message: message("thinking", THOUGHT) },
} satisfies Meta<typeof ThinkingStep>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Closed: the thought's first line, so it can be skimmed. */
export const Closed: Story = {};

/** Opened by a click: the whole thought. */
export const Open: Story = { play: openRow };

/** A thought with no words (a redacted one) has nothing to open. */
export const Empty: Story = { args: { message: message("thinking", "") } };

/** A first line too long for the row cuts short. */
export const LongFirstLine: Story = {
  args: { message: message("thinking", "I need to check whether every caller of readToken is ready for it to throw, because the web client, the worker and the CLI each call it in a different way and only one of them catches.") },
};
