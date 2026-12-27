import type { Meta, StoryObj } from "@storybook/react-vite";

import { MODIFIED } from "../_lib/samples.ts";
import { rowsOf } from "../_lib/rows.ts";
import { ReviewLines } from "./ReviewLines.tsx";

/** A reviewed file's lines: hover one for its +, or drag down the numbers. */
const meta = {
  title: "PullRequests/ReviewLines",
  component: ReviewLines,
  args: { path: MODIFIED.path, rows: rowsOf(MODIFIED.path, MODIFIED.patch!), onStart: () => {}, under: new Map() },
} satisfies Meta<typeof ReviewLines>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithSomethingUnder: Story = { args: { under: new Map([[3, "What was said on this line."]]) } };
