import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { deckStrip } from "../../../../.storybook/samples/deck.tsx";
import { TreeRow } from "./TreeRow.tsx";

const meta = {
  title: "Explorer/TreeRow",
  component: TreeRow,
  decorators: [deckStrip(300)],
  args: { name: "server.ts", depth: 0, onClick: fn() },
  argTypes: {
    name: { control: "text" },
    depth: { control: { type: "range", min: 0, max: 10 } },
    folder: { control: "inline-radio", options: [undefined, "open", "closed"] },
    detail: { control: "text", description: "The folder a search hit is in." },
    root: { control: "boolean" },
    selected: { control: "boolean" },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof TreeRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A file: its type's icon, in the room a chevron takes. */
export const File: Story = {};

export const FolderClosed: Story = { args: { name: "src", folder: "closed" } };

export const FolderOpen: Story = { args: { name: "src", folder: "open" } };

/** A repo's own row, in a thread on several. */
export const RepoRoot: Story = { args: { name: "acme-api", folder: "open", root: true } };

/** The file in front, or a folder a chat link pointed at. */
export const Selected: Story = { args: { selected: true } };

/** A search hit, with the folder it is in. */
export const SearchHit: Story = { args: { name: "bucket.ts", detail: "src/limits" } };

/** Deep in the tree. */
export const Deep: Story = { args: { name: "RateLimitBanner.tsx", depth: 6 } };

/** A long name gives way at the row's end. */
export const LongName: Story = { args: { name: "an-unusually-long-document-name-about-per-key-rate-limits.md", detail: "docs/architecture/decisions" } };

/** A folder opened a few levels, as the tree draws it. */
export const AsATree: Story = {
  parameters: { controls: { disable: true } },
  render: (args) => (
    <>
      <TreeRow name="acme-api" depth={0} root folder="open" onClick={args.onClick} />
      <TreeRow name="src" depth={1} folder="open" onClick={args.onClick} />
      <TreeRow name="limits" depth={2} folder="open" onClick={args.onClick} />
      <TreeRow name="bucket.ts" depth={3} selected onClick={args.onClick} />
      <TreeRow name="config.ts" depth={3} onClick={args.onClick} />
      <TreeRow name="server.ts" depth={2} onClick={args.onClick} />
      <TreeRow name="docs" depth={1} folder="closed" onClick={args.onClick} />
      <TreeRow name="package.json" depth={1} onClick={args.onClick} />
      <TreeRow name="README.md" depth={1} onClick={args.onClick} />
    </>
  ),
};
