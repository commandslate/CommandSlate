import type { Meta, StoryObj } from "@storybook/react-vite";

import { FINISHED_RUN } from "../../../../.storybook/samples/workflows.ts";
import { ResultView } from "./ResultView.tsx";

const meta = {
  title: "Workflows/ResultView",
  component: ResultView,
  args: { value: FINISHED_RUN.resultValue },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 420 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ResultView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Findings as cards, scores as bars, counts as tiles. */
export const Findings: Story = {};

export const YesNo: Story = { args: { value: true } };

/** A record with verdicts and fields of its own. */
export const Verdict: Story = { args: { value: { isReal: false, reason: "The import is used by the type check.", confidence: 0.8, checkedBy: "verify:import" } } };

export const Words: Story = { args: { value: ["auth", "billing", "gateway", 3] } };

export const Bullets: Story = { args: { value: ["The limiter reads the request's own clock.", "The retry header is read in the wrong unit."] } };

export const Markdown: Story = { args: { value: "## Summary\n\n- **2** real findings\n- `bucket.ts` needs a shared clock" } };

/** JSON text is decoded, never printed. */
export const JsonText: Story = { args: { value: JSON.stringify({ title: "Decoded", summary: "This arrived as JSON text." }) } };

export const Nothing: Story = { args: { value: {} } };
