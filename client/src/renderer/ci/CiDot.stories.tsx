import type { Meta, StoryObj } from "@storybook/react-vite";

import { CiDot } from "./CiDot.tsx";

/** A CI state as a dot: red failed, blue with a swelling ring while running, a hollow blue ring pending, green passed, grey skipped. */
const meta = {
  title: "CI/CiDot",
  component: CiDot,
  args: { state: "failed" },
  argTypes: { state: { control: "inline-radio", options: ["failed", "running", "pending", "passed", "skipped"] } },
} satisfies Meta<typeof CiDot>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Failed: Story = {};

export const Running: Story = { args: { state: "running" } };

export const Pending: Story = { args: { state: "pending" } };

export const Passed: Story = { args: { state: "passed" } };

export const Skipped: Story = { args: { state: "skipped" } };

/** Every state, at both sizes. */
export const BothThemes: Story = {
  parameters: { layout: "fullscreen", controls: { disable: true } },
  globals: { theme: "side-by-side" },
  render: () => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 16px)", gap: 8, alignItems: "center" }}>
      {(["failed", "running", "pending", "passed", "skipped"] as const).map((s) => (
        <CiDot key={s} state={s} />
      ))}
      {(["failed", "running", "pending", "passed", "skipped"] as const).map((s) => (
        <CiDot key={`small-${s}`} state={s} small />
      ))}
    </div>
  ),
};
