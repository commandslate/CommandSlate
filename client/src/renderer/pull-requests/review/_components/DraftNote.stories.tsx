import type { Meta, StoryObj } from "@storybook/react-vite";

import { COMMENT } from "../_lib/samples.ts";
import { DraftNote } from "./DraftNote.tsx";

const nothing = () => {};

/** A line comment of a review, kept until the review is submitted. */
const meta = {
  title: "PullRequests/DraftNote",
  component: DraftNote,
  args: { comment: COMMENT, editing: false, disabled: false, onEdit: nothing, onText: nothing, onKeep: nothing, onCancel: nothing, onRemove: nothing },
} satisfies Meta<typeof DraftNote>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Kept: Story = {};
export const Writing: Story = { args: { editing: true } };
/** Just opened: nothing to keep yet. */
export const Empty: Story = { args: { editing: true, comment: { ...COMMENT, body: "" } } };
