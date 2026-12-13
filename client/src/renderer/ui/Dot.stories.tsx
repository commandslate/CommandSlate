import type { Meta, StoryObj } from "@storybook/react-vite";

import { Dot, type DotState } from "./Dot.tsx";

const STATES: DotState[] = ["idle", "working", "done", "error", "waiting"];

const meta = {
  title: "UI/Dot",
  component: Dot,
  argTypes: { state: { control: "inline-radio", options: [undefined, ...STATES] } },
} satisfies Meta<typeof Dot>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No state given: idle. */
export const Default: Story = {};

export const Working: Story = { args: { state: "working" } };

export const Done: Story = { args: { state: "done" } };

export const Errored: Story = { args: { state: "error" } };

export const Waiting: Story = { args: { state: "waiting" } };

/** Every state, named; the colours are the same wherever a dot is shown. */
export const AllStates: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "8px 10px", alignItems: "center", color: "var(--cs-text-secondary)" }}>
      {STATES.map((state) => (
        <div key={state} style={{ display: "contents" }}>
          <Dot state={state} />
          <span>{state}</span>
        </div>
      ))}
    </div>
  ),
};
