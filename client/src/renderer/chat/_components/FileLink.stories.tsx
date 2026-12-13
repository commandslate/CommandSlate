import type { Meta, StoryObj } from "@storybook/react-vite";

import { locate } from "../../../../.storybook/fixtures/chat.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { CHECKOUTS, THREAD, WORKSPACE } from "../../../../.storybook/fixtures/turns.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { FileLinks } from "../_lib/fileLinks.ts";
import { FileCode, FileLink } from "./FileLink.tsx";

/** A thread whose checkouts the sample paths are found in. */
const inThread = mocked({ store: { workspaceDir: WORKSPACE, threadId: THREAD, checkouts: CHECKOUTS }, bridge: { ask: { threadWork: locate } } });

const meta = {
  title: "Chat/FileLink",
  component: FileLink,
  decorators: [
    (Story) => (
      <FileLinks.Provider value={THREAD}>
        <p style={{ maxWidth: 760 }}>The change is in {Story()}, and nowhere else.</p>
      </FileLinks.Provider>
    ),
  ],
  args: { file: { path: "src/session.ts", line: 14 }, children: "session.ts" },
  argTypes: { children: { control: "text" } },
  parameters: inThread,
} satisfies Meta<typeof FileLink>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A markdown link to a file: its mark, and a click opens it in the Explorer at its line. */
export const Default: Story = {};

/** A folder gets the folder mark once the engine says it is one. */
export const Folder: Story = { args: { file: { path: "src" }, children: "the src folder" } };

/** A path no checkout holds: no mark, and a click says it is not there. */
export const NotFound: Story = {
  args: { file: { path: "docs/missing.md" }, children: "missing.md" },
  play: clickFirst("[data-file-link]"),
};

/** A link target shaped like a file that could not be read as one. */
export const Unreadable: Story = { args: { file: null, children: "C:" } };

/** Outside a thread's chat (an issue, a teammate) the link is plain text. */
export const OutsideAThread: Story = {
  decorators: [(Story) => <FileLinks.Provider value={null}>{Story()}</FileLinks.Provider>],
};

/** Inline code that names a file: a link once the thread is known to have it, plain code until then and where it does not. */
export const InlineCode: Story = {
  render: () => (
    <span>
      Read <FileCode file={{ path: "src/token.ts", line: 3 }}>src/token.ts:3</FileCode>, then <FileCode file={{ path: "src" }}>src/</FileCode>; <FileCode file={{ path: "docs/missing.md" }}>docs/missing.md</FileCode> is not
      there.
    </span>
  ),
};
