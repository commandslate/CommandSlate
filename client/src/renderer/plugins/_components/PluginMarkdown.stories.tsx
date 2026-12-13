import type { Meta, StoryObj } from "@storybook/react-vite";

import { PluginMarkdown } from "./PluginMarkdown.tsx";

const NOTES = [
  "# Release 4.2",
  "## Blocking",
  "### Before the tag",
  "",
  "The sign-in test is **flaky** on *Safari*, and ~~the changelog~~ is done.",
  "",
  "- Changelog for `#409`",
  "- Safari sign-in test",
  "  - only on 17.x",
  "",
  "1. Freeze",
  "2. Tag",
  "",
  "> Ship on Friday unless the test still fails.",
  "",
  "```ts",
  "export const limit = { perMinute: 120 };",
  "```",
  "",
  "| Repo | Checks |",
  "| --- | --- |",
  "| acme-api | 48 / 48 |",
  "| acme-web | 61 / 63 |",
].join("\n");

/** A plugin Text's Markdown, inside the deck's width. */
const meta = {
  title: "Plugins/PluginMarkdown",
  component: PluginMarkdown,
  decorators: [
    (Story) => (
      <div style={{ width: 360, padding: "var(--cs-space-lg)", background: "var(--cs-bg)", border: "1px solid var(--cs-border)", borderRadius: "var(--cs-radius-xl)" }}>
        <Story />
      </div>
    ),
  ],
  args: { text: NOTES, caption: false },
  argTypes: { text: { control: "text" }, caption: { control: "boolean" } },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginMarkdown>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Headings, emphasis, strikethrough, lists, a quote, code and a table. */
export const Everything: Story = {};

/** A Text with the caption variant: smaller and quieter. */
export const Caption: Story = { args: { text: "Updated by the agent 2 minutes ago.", caption: true } };

/** A link is text, an image shows nothing, and HTML stays text. */
export const LinksImagesAndHtml: Story = {
  args: { text: "See [the runbook](https://example.com/runbook).\n\n![a chart](https://example.com/chart.png)\n\n<b>bold?</b> <script>alert(1)</script>" },
};

/** Plain words, no Markdown. */
export const Plain: Story = { args: { text: "Nothing to show yet." } };

/** A long unbroken token wraps rather than widening the deck. */
export const LongToken: Story = { args: { text: `Token: \`${"a1b2c3d4".repeat(12)}\`` } };
