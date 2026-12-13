import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { deckFrame, explorerOf, threadStore, threadWork, type SampleFiles } from "../../../../.storybook/samples/deck.tsx";
import { FolderRows } from "./FolderRows.tsx";

const reads = (files: SampleFiles = {}) => mocked({ store: threadStore(), bridge: { ask: { threadWork: threadWork(files) } } });

const meta = {
  title: "Explorer/FolderRows",
  component: FolderRows,
  decorators: [deckFrame(300, 460)],
  args: { repo: "acme-api", path: "", depth: 0, explorer: explorerOf(), reads: 0, onMenu: fn() },
  argTypes: {
    repo: { control: "select", options: ["acme-api", "acme-web"] },
    path: { control: "text", description: "The folder inside the checkout; empty is its top." },
    depth: { control: { type: "number", min: 0, max: 8 } },
    explorer: { control: "object" },
    reads: { control: { type: "number", min: 0 }, description: "Goes up on a refresh, so every open folder is read again." },
  },
  parameters: { layout: "centered", ...reads() },
} satisfies Meta<typeof FolderRows>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A repo's top: folders first as git lists them, with .git left out. */
export const Top: Story = {};

/** Open folders read their own rows, one level in each. */
export const Nested: Story = {
  args: { explorer: explorerOf({ expanded: ["acme-api/src", "acme-api/src/limits", "acme-api/docs"], active: "acme-api/src/limits/bucket.ts" }) },
};

/** A folder one level in, as a repo row's children are drawn. */
export const InsideARepoRow: Story = { args: { repo: "acme-web", depth: 1, explorer: explorerOf({ expanded: ["acme-web/src"] }) } };

/** A folder the engine cut. */
export const Truncated: Story = { parameters: reads({ truncated: ["acme-api"] }) };

/** An empty repo. */
export const Empty: Story = { parameters: reads({ folders: { "acme-api": [] } }) };

/** A folder the engine could not read. */
export const Unreadable: Story = { parameters: reads({ folders: {} }) };

/** Still being read: nothing yet. */
export const Reading: Story = { parameters: reads({ pending: true }) };
