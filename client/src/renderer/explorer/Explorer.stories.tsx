import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { deckFrame, explorerOf, THREAD_ID, threadStore, threadWork, type SampleFiles } from "../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT } from "../../../.storybook/samples/git.ts";
import type { ExplorerState, State } from "../store.ts";
import { Explorer } from "./Explorer.tsx";

const withExplorer = (explorer: ExplorerState, extra: Partial<State> = {}, files: SampleFiles = {}) =>
  mocked({ store: threadStore({ explorers: { [THREAD_ID]: explorer }, ...extra }), bridge: { ask: { threadWork: threadWork(files) } } });

const SERVER = { repo: "acme-api", path: "src/server.ts" };
const README = { repo: "acme-api", path: "README.md" };
const APP = { repo: "acme-web", path: "src/App.tsx" };

const meta = {
  title: "Explorer/Explorer",
  component: Explorer,
  decorators: [deckFrame(640, 560)],
  parameters: { layout: "centered" },
} satisfies Meta<typeof Explorer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing open: the tree has the whole surface, a row per repo. */
export const TreeOnly: Story = {
  parameters: withExplorer(explorerOf({ expanded: ["acme-api", "acme-api/src"] })),
};

/** A thread on one repo: its contents are the tree. */
export const OneRepo: Story = {
  parameters: withExplorer(explorerOf({ expanded: ["acme-api/src", "acme-api/src/limits"] }), { checkouts: [API_CHECKOUT] }),
};

/** Files open as tabs, the one in front beside the tree. */
export const FilesAndTree: Story = {
  parameters: withExplorer(explorerOf({ open: [README, SERVER, APP], active: "acme-api/src/server.ts", tree: true, expanded: ["acme-api", "acme-api/src"] })),
};

/** The tree hidden, so the file has the room. */
export const FileOnly: Story = {
  parameters: withExplorer(explorerOf({ open: [README, SERVER], active: "acme-api/src/server.ts", tree: false })),
};

/** A markdown file opens as its page. */
export const MarkdownPage: Story = {
  parameters: withExplorer(explorerOf({ open: [README, SERVER], active: "acme-api/README.md", tree: false })),
};

/** A folder a chat link pointed at, lit in the tree. */
export const RevealedFolder: Story = {
  parameters: withExplorer(explorerOf({ expanded: ["acme-api", "acme-api/src", "acme-api/src/limits"], revealed: "acme-api/src/limits" })),
};

/** The engine has not answered yet. */
export const Reading: Story = {
  parameters: withExplorer(explorerOf({ open: [SERVER], active: "acme-api/src/server.ts", tree: true, expanded: ["acme-api"] }), {}, { pending: true }),
};

/** A thread with no repos. */
export const NoRepos: Story = {
  parameters: withExplorer(explorerOf(), { checkouts: [] }),
};
