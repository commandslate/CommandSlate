import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import { mocked, type AskHandler } from "../../../.storybook/mocks/index.ts";
import { API, BOARD, CHECKOUTS, DOCS, sampleThreadWork, WEB } from "../../../.storybook/mocks/sampleBoard.ts";
import { l10n } from "../l10n.ts";
import { SearchModal } from "./SearchModal.tsx";

/** Types [query] into the box, as a person would. */
const typing = (query: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.type(within(canvasElement).getByPlaceholderText(l10n.searchPlaceholder), query);
};

const main = (folder: string) => ({ folder, path: folder, worktree: false, branch: "main" });

/** The sample repos, with every line search saying there were more than came back. */
const capped: AskHandler<"threadWork"> = async (body) => {
  const answer = await sampleThreadWork(body);
  if (body.read !== "grep" || !answer || !("result" in answer)) return answer;
  return { ...answer, result: { ...answer.result, truncated: true } };
};

const meta = {
  title: "Search/SearchModal",
  component: SearchModal,
  parameters: {
    layout: "fullscreen",
    ...mocked({ store: BOARD, bridge: { ask: { threadWork: sampleThreadWork } } }),
  },
  args: { onClose: fn() },
  decorators: [
    (Story) => (
      <div style={{ height: 560 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SearchModal>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A thread open, nothing opened lately: the hint. */
export const Hint: Story = {};

/** The files the thread brought to the front lately, before anything is typed. */
export const Recent: Story = {
  parameters: mocked({
    store: {
      recentFiles: {
        "t-rate": [
          { repo: "acme-api", path: "src/middleware/rate_limit.rs" },
          { repo: "acme-api", path: "src/routes/mod.rs", line: 31 },
          { repo: "acme-api", path: "Cargo.toml" },
        ],
      },
    },
  }),
};

/** Files by name and, from three characters, the lines holding what was typed. Arrows move, Enter opens. */
export const Results: Story = { play: typing("rate") };

/** Two characters: files by name only. */
export const ShortQuery: Story = { play: typing("ma") };

/** Several repos: each file and line is led by its repo. */
export const SeveralRepos: Story = {
  parameters: mocked({ store: { checkouts: [CHECKOUTS[0]!, main(WEB), main(DOCS)] } }),
  play: typing("rate"),
};

/** Nothing matches. */
export const NoMatches: Story = { play: typing("zebra") };

/** More lines matched than came back: a note says the list is cut. */
export const Capped: Story = { parameters: mocked({ bridge: { ask: { threadWork: capped } } }), play: typing("rate") };

/** The engine has not answered yet: the list stays empty rather than saying nothing matched. */
export const Searching: Story = { parameters: mocked({ bridge: { ask: { threadWork: () => undefined } } }), play: typing("rate") };

/** No thread open: there is nothing to search, and the box is off. */
export const NoThread: Story = { parameters: mocked({ store: { threadId: null, checkouts: [] } }) };

/** A thread whose only repo could not be read. */
export const UnreadableRepo: Story = {
  parameters: mocked({ store: { checkouts: [{ folder: API, path: API, worktree: false, error: "not a git repository" }] } }),
  play: typing("rate"),
};
