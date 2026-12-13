import type { Meta, StoryObj } from "@storybook/react-vite";

import { CiGlyph } from "./CiGlyph.tsx";

const STATES = ["failed", "running", "pending", "passed", "skipped"] as const;

/** A check's state as a mark: a solid cross or tick when settled, a turning arc, a dashed ring or a slash when not. */
const meta = {
  title: "CI/CiGlyph",
  component: CiGlyph,
  args: { state: "failed" },
  argTypes: { state: { control: "inline-radio", options: STATES }, size: { control: { type: "range", min: 10, max: 32 } } },
} satisfies Meta<typeof CiGlyph>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Failed: Story = {};

export const Running: Story = { args: { state: "running" } };

export const Pending: Story = { args: { state: "pending" } };

export const Passed: Story = { args: { state: "passed" } };

export const Skipped: Story = { args: { state: "skipped" } };

/** Every state at the sizes the app draws them (12 in lists, 13-15 in cards) and large, in both themes. */
export const BothThemes: Story = {
  parameters: { layout: "fullscreen", controls: { disable: true } },
  globals: { theme: "side-by-side" },
  render: () => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 32px)", gap: 12, alignItems: "center", justifyItems: "center" }}>
      {[12, 14, 15, 28].flatMap((size) => STATES.map((s) => <CiGlyph key={`${size}-${s}`} state={s} size={size} />))}
    </div>
  ),
};
