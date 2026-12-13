import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { FileHitRow } from "./FileHitRow.tsx";

const meta = {
  title: "Search/FileHitRow",
  component: FileHitRow,
  args: { repo: "acme-api", path: "src/middleware/rate_limit.rs", showRepo: false, selected: false, onPick: fn(), onHover: fn() },
  argTypes: {
    repo: { control: "text" },
    path: { control: "text" },
    showRepo: { control: "boolean" },
    selected: { control: "boolean" },
  },
  decorators: [
    (Story) => (
      <div role="listbox" style={{ width: 560, background: "var(--cs-surface)", padding: 6 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FileHitRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The file's name, then the folder it is in. */
export const Default: Story = {};

/** The row the arrow keys are on. */
export const Selected: Story = { args: { selected: true } };

/** With several repos searched, the folder is led by the repo. */
export const WithRepo: Story = { args: { showRepo: true } };

/** A file at a checkout's top has no folder to show. */
export const TopLevel: Story = { args: { path: "Cargo.toml" } };

/** The same, with the repo: the detail is the repo alone. */
export const TopLevelWithRepo: Story = { args: { path: "Cargo.toml", showRepo: true } };

/** A long name and a deep folder truncate inside the row. */
export const LongPath: Story = {
  args: { showRepo: true, path: "packages/gateway/src/middleware/limits/per_key/token_bucket_with_sliding_window_and_burst_allowance.rs" },
};

/** Different kinds of file, each with its own mark. */
export const Kinds: Story = {
  parameters: { controls: { disable: true } },
  render: (args) => (
    <>
      {["src/pages/settings.tsx", "src/lib/api.ts", "package.json", "guides/rate-limits.md", "styles/tokens.scss", "docs/diagram.svg"].map((path, i) => (
        <FileHitRow key={path} {...args} path={path} selected={i === 0} />
      ))}
    </>
  ),
};
