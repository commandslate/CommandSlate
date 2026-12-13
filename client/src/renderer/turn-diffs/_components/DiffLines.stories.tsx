import type { Meta, StoryObj } from "@storybook/react-vite";

import { ADDED, DELETED, fileOf, LONG_LINE, MODIFIED, WEB } from "../../../../.storybook/fixtures/turns.ts";
import { DiffLines } from "./DiffLines.tsx";

const meta = {
  title: "TurnDiffs/DiffLines",
  component: DiffLines,
  decorators: [(Story) => <div style={{ maxWidth: 820 }}>{Story()}</div>],
  args: { file: fileOf(MODIFIED), split: false, wrap: true },
  argTypes: { split: { control: "boolean" }, wrap: { control: "boolean" }, file: { control: false } },
} satisfies Meta<typeof DiffLines>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One column: numbers, the change glyph, highlighted code, the rewritten part of a line on a stronger wash, and a rule over skipped lines. */
export const Unified: Story = {};

/** Side by side: each removal beside what replaced it, a blank where one side is longer. */
export const SideBySide: Story = { args: { split: true } };

/** A new file: additions only. */
export const NewFile: Story = { args: { file: fileOf(ADDED) } };

export const DeletedFile: Story = { args: { file: fileOf(DELETED) } };

/** A TSX file, highlighted as one. */
export const Tsx: Story = { args: { file: fileOf(WEB) } };

/** A long line, wrapped. */
export const Wrapped: Story = { args: { file: fileOf(LONG_LINE), wrap: true } };

/** The same line unwrapped: it scrolls sideways. */
export const NotWrapped: Story = { args: { file: fileOf(LONG_LINE), wrap: false } };

/** Side by side always wraps, since each half is too narrow to scroll. */
export const SideBySideLongLine: Story = { args: { file: fileOf(LONG_LINE), split: true, wrap: false } };
