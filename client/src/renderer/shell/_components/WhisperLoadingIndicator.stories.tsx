import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";

import { emitBridgeEvent } from "../../../../.storybook/mocks/index.ts";
import { WhisperLoadingIndicator } from "./WhisperLoadingIndicator.tsx";

/**
 * The indicator, told [count] warm whisper servers are loading, as the main
 * process tells it. Its effect subscribes before this one sends: a child's
 * effects run first.
 */
function Loading(props: { count: number }) {
  useEffect(() => emitBridgeEvent({ type: "whisperLoading", count: props.count }), [props.count]);
  return <WhisperLoadingIndicator />;
}

const meta = {
  title: "Shell/WhisperLoadingIndicator",
  component: Loading,
  args: { count: 1 },
  argTypes: { count: { control: { type: "number", min: 0, max: 4, step: 1 } } },
  decorators: [
    (Story) => (
      <div style={{ display: "flex", alignItems: "center", height: 26, fontSize: "var(--cs-text-small)", color: "var(--cs-text-secondary)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Loading>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One server loading its model: a spinner and the words, the full name in the tooltip. */
export const Loading_: Story = { name: "Loading" };

/** Two at once read the same. */
export const Several: Story = { args: { count: 2 } };

/** None loading: hidden. */
export const Hidden: Story = { args: { count: 0 } };
