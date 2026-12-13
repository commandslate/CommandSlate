import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent, userEvent, waitFor } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckFrame, explorerOf, threadStore, threadWork, type SampleFiles } from "../../../../.storybook/samples/deck.tsx";
import { FileTree } from "./FileTree.tsx";

const reads = (files: SampleFiles = {}) => mocked({ store: threadStore(), bridge: { ask: { threadWork: threadWork(files) } } });

/** Types [query] into the tree's search, as a person would. */
const search = (query: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const box = canvasElement.querySelector<HTMLInputElement>('[data-action="search-files"]');
  if (box) await userEvent.type(box, query);
};

/** The row for [path] once its folder has been read. */
const waitForRow = (canvasElement: HTMLElement, path: string) =>
  waitFor(() => {
    const row = canvasElement.querySelector<HTMLElement>(`[data-path="${path}"]`);
    if (!row) throw new Error(`no row for ${path}`);
    return row;
  });

const meta = {
  title: "Explorer/FileTree",
  component: FileTree,
  decorators: [deckFrame(300, 520)],
  args: { repos: ["acme-api", "acme-web"], explorer: explorerOf({ expanded: ["acme-api", "acme-api/src"] }) },
  argTypes: {
    repos: { control: "object", description: "The thread's repos by folder name; one is the tree itself." },
    explorer: { control: "object" },
  },
  // Opening a folder or a file writes the store's Explorer; the tree here follows its args.
  parameters: { layout: "centered", ...reads() },
} satisfies Meta<typeof FileTree>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Several repos, each a row of its own; acme-api open. */
export const SeveralRepos: Story = {};

/** One repo: its contents are the tree. */
export const OneRepo: Story = {
  args: { repos: ["acme-api"], explorer: explorerOf({ expanded: ["acme-api/src", "acme-api/src/limits", "acme-api/docs"], active: "acme-api/src/limits/bucket.ts" }) },
};

/** A right click on a file: open it, open it in an app, reveal it, copy its path. */
export const FileMenuOpen: Story = {
  args: OneRepo.args,
  play: async ({ canvasElement }) => {
    const row = await waitForRow(canvasElement, "acme-api/src/limits/bucket.ts");
    if (row) fireEvent.contextMenu(row, { clientX: row.getBoundingClientRect().left + 40, clientY: row.getBoundingClientRect().bottom });
  },
};

/** A right click on a folder: fold it, open it in an app or the file manager, copy its path. */
export const FolderMenuOpen: Story = {
  args: OneRepo.args,
  play: async ({ canvasElement }) => {
    const row = await waitForRow(canvasElement, "acme-api/src");
    if (row) fireEvent.contextMenu(row, { clientX: row.getBoundingClientRect().left + 40, clientY: row.getBoundingClientRect().bottom });
  },
};

/** Every repo shut. */
export const Collapsed: Story = { args: { explorer: explorerOf() } };

/** A search: the files whose path holds what was typed, each with its folder. */
export const Searching: Story = { play: search("limit") };

/** A search nothing matches. */
export const NoMatches: Story = { play: search("kubernetes") };

/** A folder the engine cut: the rest are said to be left out. */
export const Truncated: Story = {
  args: { repos: ["acme-api"], explorer: explorerOf({ expanded: ["acme-api/src"] }) },
  parameters: reads({ truncated: ["acme-api"] }),
};

/** A repo with nothing in it. */
export const EmptyRepo: Story = {
  args: { repos: ["acme-api"], explorer: explorerOf() },
  parameters: reads({ folders: { "acme-api": [] } }),
};

/** The engine could not read the repo. */
export const Unreadable: Story = {
  args: { repos: ["acme-api"], explorer: explorerOf() },
  parameters: reads({ folders: {} }),
};
