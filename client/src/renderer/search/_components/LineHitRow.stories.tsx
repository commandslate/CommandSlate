import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import type { LineFound } from "../_lib/search.ts";
import { LineHitRow } from "./LineHitRow.tsx";

/** A line with the match found where `query` first appears, as the engine bounds it. */
const hit = (text: string, query: string, line = 48): LineFound => {
  const start = text.indexOf(query);
  return { repo: "acme-api", path: "src/middleware/rate_limit.rs", line, text, start, end: start + query.length };
};

const meta = {
  title: "Search/LineHitRow",
  component: LineHitRow,
  args: { hit: hit('    let limit = env::var("RATE_LIMIT_PER_MINUTE").unwrap_or("100".into());', "RATE_LIMIT"), selected: false, onPick: fn(), onHover: fn() },
  argTypes: { selected: { control: "boolean" }, hit: { control: "object" } },
  decorators: [
    (Story) => (
      <div role="listbox" style={{ width: 560, background: "var(--cs-surface)", padding: 6 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof LineHitRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The line's number, then the line with the match lit. */
export const Default: Story = {};

export const Selected: Story = { args: { selected: true } };

/** The match at the line's start. */
export const AtStart: Story = { args: { hit: hit("RateLimit::from_env()", "RateLimit", 31) } };

/** A line much wider than the row truncates after the match. */
export const LongLine: Story = {
  args: {
    hit: hit(
      "        tracing::warn!(key = %api_key, remaining = bucket.remaining(), retry_after = bucket.retry_after().as_secs(), \"rate limit reached for this key; answering 429\");",
      "rate limit",
      1204,
    ),
  },
};

/** A file's lines one under another, numbered up to four digits. */
export const Several: Story = {
  parameters: { controls: { disable: true } },
  render: (args) => (
    <>
      <LineHitRow {...args} hit={hit("pub struct RateLimit { per_minute: u32, buckets: DashMap<ApiKey, Bucket> }", "RateLimit", 12)} selected />
      <LineHitRow {...args} hit={hit("impl RateLimit {", "RateLimit", 20)} />
      <LineHitRow {...args} hit={hit("    pub fn from_env() -> RateLimit {", "RateLimit", 47)} />
      <LineHitRow {...args} hit={hit("// RateLimit is cloned per worker; the buckets are shared.", "RateLimit", 1002)} />
    </>
  ),
};
