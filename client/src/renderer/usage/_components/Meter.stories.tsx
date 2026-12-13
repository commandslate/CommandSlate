import type { Meta, StoryObj } from "@storybook/react-vite";

import { l10n } from "../../l10n.ts";
import { Meter } from "./Meter.tsx";

const meta = {
  title: "Usage/Meter",
  component: Meter,
  decorators: [(Story) => <div style={{ width: 280 }}>{Story()}</div>],
  args: { label: "Session", value: "42%", percent: 42, caption: l10n.usageResets(l10n.usageTodayAt("16:05")) },
  argTypes: { percent: { control: { type: "range", min: 0, max: 120, step: 1 } }, label: { control: "text" }, value: { control: "text" }, caption: { control: "text" } },
} satisfies Meta<typeof Meter>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Under 60%: calm. */
export const Calm: Story = {};

/** From 60%: a warning. */
export const Near: Story = { args: { label: "Week (all models)", value: "71%", percent: 71, caption: l10n.usageResets("Dec 2, 9am") } };

/** From 85%: full. */
export const Full: Story = { args: { label: "Week (Opus)", value: "88.5%", percent: 88.5 } };

/** Past the limit: the bar stops at its end, the figure does not. */
export const OverTheLimit: Story = { args: { value: "104%", percent: 104 } };

/** No figure: a hollow bar and why, never a zero. */
export const NoFigure: Story = { args: { label: l10n.usageNoData, value: "–", percent: undefined, caption: l10n.usageUnknown.codexNoSessions() } };

/** No reset time known. */
export const NoCaption: Story = { args: { caption: undefined } };
