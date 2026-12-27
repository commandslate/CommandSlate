import type { Meta, StoryObj } from "@storybook/react-vite";

import { BINARY, COMMENT, LARGE, MODIFIED, RENAMED, THREAD } from "../_lib/samples.ts";
import { ReviewFile, type FileActions } from "./ReviewFile.tsx";

const nothing = () => {};
const on: FileActions = { toggle: nothing, view: nothing, load: nothing, start: nothing, edit: nothing, text: nothing, keep: nothing, cancel: nothing, remove: nothing, reply: nothing, sendReply: nothing };

/** One changed file of a review. */
const meta = {
  title: "PullRequests/ReviewFile",
  component: ReviewFile,
  args: { file: MODIFIED, host: "github", open: true, comments: [COMMENT], editing: new Set<string>(), threads: [THREAD], replies: [], viewer: "kit", canSubmit: true, posting: null, now: Date.now(), on },
} satisfies Meta<typeof ReviewFile>;

export default meta;
type Story = StoryObj<typeof meta>;
const bare = { comments: [], threads: [] };

export const Open: Story = {};
export const Viewed: Story = { args: { ...bare, open: false, file: { ...MODIFIED, viewed: "viewed" } } };
/** A push changed it after it was viewed. */
export const ChangedSince: Story = { args: { ...bare, file: { ...MODIFIED, viewed: "changed" } } };
export const Renamed: Story = { args: { ...bare, file: RENAMED } };
export const Binary: Story = { args: { ...bare, file: BINARY } };
/** Too large for the host to send: read with git on asking. */
export const Withheld: Story = { args: { ...bare, file: LARGE } };
export const LoadFailed: Story = { args: { ...bare, file: LARGE, loaded: { error: "The request's commits could not be fetched." } } };
