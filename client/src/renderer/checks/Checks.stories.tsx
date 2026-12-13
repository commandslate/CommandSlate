import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { mocked, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore } from "../../../.storybook/samples/deck.tsx";
import { CHECKS_FAILING, CHECKS_RUNNING, PR_OPEN } from "../../../.storybook/samples/sidebar.tsx";
import type { ThreadChecksRepo } from "../ci/ci.ts";
import { Checks } from "./Checks.tsx";

const API = "/Users/sample/.cs/wt/acme-api-c1";
const WEB = "/Users/sample/.cs/wt/acme-web-c1";

const FAILING: ThreadChecksRepo = { repo: "acme-api", branch: "feature/rate-limit", dir: API, note: "none", checks: CHECKS_FAILING, state: "failed", host: "github", mergeRequest: PR_OPEN };
const UNPUSHED: ThreadChecksRepo = { repo: "acme-web", branch: "feature/rate-limit", dir: WEB, note: "unpushed", checks: [] };

const LOG = ["  ✓ refills a drained bucket (4 ms)", "  ✕ rejects the 101st request in a window (31 ms)", "", "    Expected: 429", "    Received: 200", "", "      at test/bucket.test.ts:48:27", "Tests: 1 failed, 37 passed, 38 total", "Error: Process completed with exit code 1."].join("\n");

const FAILURE_TEXT ="A CI check is failing on this thread's branch. Look at it and fix what broke.\n\n## acme-api: test (ubuntu)\n…";

const withChecks = (repos: ThreadChecksRepo[], state?: ThreadChecksRepo["state"]) =>
  mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["ci1", "run1"] } }),
    bridge: {
      ask: {
        threadChecks: ({ threadId }) => ({ type: "threadChecks", threadId, repos, ...(state ? { state } : {}) }),
        ciFailures: ({ threadId }) => ({ type: "ciFailures", threadId, count: 1, text: FAILURE_TEXT }),
        chatTurn: () => ({ type: "ok" }),
      },
    },
  });

/**
 * The open thread's CI, a panel of the deck: a roll-up of how the checks
 * stand, a segmented bar and legend of how many are in each state, then each
 * repo as a card with its checks in a group per state (the quiet ones folded
 * in a failing run) and its PR/MR, or why it shows none, read again every
 * half minute. A failure's Send (or Send all
 * failures) asks the engine for the failed jobs' log tails and sends them as
 * the operator's next turn.
 */
const meta = {
  title: "Deck/Checks",
  component: Checks,
  decorators: [deckFrame(420, 520)],
  parameters: { layout: "centered", ...withChecks([FAILING, UNPUSHED], "failed") },
} satisfies Meta<typeof Checks>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One repo's PR failing a check, the other not pushed yet. */
export const Failing: Story = {};

/** Waits for the panel's first read, then clicks [selector]. */
const clickWhenRead = (selector: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const target = await new Promise<HTMLElement>((resolve) => {
    const look = () => {
      const found = canvasElement.querySelector<HTMLElement>(selector);
      if (found) resolve(found);
      else setTimeout(look, 50);
    };
    look();
  });
  await userEvent.click(target);
};

/** Sent: the one failure, under its row, went to the agent as the next turn. */
export const FailureSent: Story = { play: clickWhenRead("[data-action=send-ci-failure]") };

/** Two failures: each has its own Send, and Send all failures sits in the head. */
export const TwoFailing: Story = {
  parameters: withChecks(
    [{ ...FAILING, checks: [...CHECKS_FAILING, { ...CHECKS_FAILING[1]!, name: "test (macos)" }] }, UNPUSHED],
    "failed",
  ),
};

/** Sent all: both failures went together. */
export const AllFailuresSent: Story = { ...TwoFailing, play: clickWhenRead("[data-action=send-ci-failures]") };

/** The failed job's log read in place, under its row (pr1). */
export const LogShown: Story = {
  parameters: mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["ci1", "pr1", "run1"] } }),
    bridge: {
      ask: {
        threadChecks: ({ threadId }) => ({ type: "threadChecks", threadId, repos: [FAILING, UNPUSHED], state: "failed" }),
        pullRequestLog: () => ({ type: "pullRequestLog", text: LOG }),
      },
    },
  }),
  play: clickWhenRead('[data-counted-failure] [data-action="pr-job-log"]'),
};

/** Still running: no send button, the roll-up and the running check turn. */
export const Running: Story = {
  parameters: withChecks([{ repo: "acme-api", branch: "feature/rate-limit", dir: API, note: "none", checks: CHECKS_RUNNING, state: "running", host: "github" }], "running"),
};

/** Why each repo shows none. */
export const Notes: Story = {
  parameters: withChecks([
    { repo: "acme-api", branch: "feature/x", dir: API, note: "signedOut", checks: [], host: "github" },
    { repo: "acme-web", branch: "feature/x", dir: WEB, note: "noPipeline", checks: [], host: "gitlab", mergeRequest: { repo: "acme-web", merged: true, saysMergeRequest: true, number: 57, url: "https://gitlab.com/acme/acme-web/-/merge_requests/57" } },
    { repo: "infra", branch: "feature/x", dir: "/Users/sample/.cs/wt/infra-c1", note: "unsupported", checks: [] },
    { repo: "docs", branch: "feature/x", dir: "/Users/sample/.cs/wt/docs-c1", note: "noCli", checks: [], host: "github" },
  ]),
};

/** The host's CLI is missing on one repo and signed out on another: each says which, how to fix it, and Check again. */
export const CliMissing: Story = {
  parameters: withChecks([
    { repo: "acme-api", branch: "feature/rate-limit", dir: API, note: "noCli", checks: [], host: "github" },
    { repo: "acme-web", branch: "feature/rate-limit", dir: WEB, note: "noCli", checks: [], host: "gitlab" },
    { repo: "infra", branch: "feature/rate-limit", dir: "/Users/sample/.cs/wt/infra-c1", note: "signedOut", checks: [], host: "gitlab" },
  ]),
};

/** On the Projects hub: a project's failure has no agent to go to, so it has Fix in thread, which starts one on it. */
export const OnProject: Story = {
  parameters: mocked({
    store: threadStore({ view: "projects", threadId: null, hubFolder: "/Users/sample/code/acme-api", status: { ...SAMPLE_STATUS, capabilities: ["ci1", "ci2", "run1"] } }),
    bridge: {
      ask: {
        threadChecks: () => ({ type: "threadChecks", repos: [{ ...FAILING, branch: "main", dir: "/Users/sample/code/acme-api", mergeRequest: undefined }], state: "failed" }),
      },
    },
  }),
  play: async ({ canvasElement }) => {
    const fix = await waitFor(() => within(canvasElement).getByRole("button", { name: /Fix in thread/ }));
    await expect(fix).toBeEnabled();
    await expect(canvasElement.querySelector("[data-action=send-ci-failure]")).toBeNull();
  },
};

/** On the Projects hub with two failures: Fix all in thread, in the head, starts one thread briefed with both. */
export const OnProjectTwoFailing: Story = {
  parameters: mocked({
    store: threadStore({ view: "projects", threadId: null, hubFolder: "/Users/sample/code/acme-api", status: { ...SAMPLE_STATUS, capabilities: ["ci1", "ci2", "run1"] } }),
    bridge: {
      ask: {
        threadChecks: () => ({
          type: "threadChecks",
          repos: [{ ...FAILING, branch: "main", dir: "/Users/sample/code/acme-api", mergeRequest: undefined, checks: [...CHECKS_FAILING, { ...CHECKS_FAILING[1]!, name: "test (macos)" }] }],
          state: "failed",
        }),
      },
    },
  }),
  play: async ({ canvasElement }) => {
    const all = await waitFor(() => within(canvasElement).getByRole("button", { name: /Fix all in thread/ }));
    await expect(all).toBeEnabled();
    await expect(canvasElement.querySelector("[data-action=send-ci-failures]")).toBeNull();
  },
};

/** A repo at a time (ci3): the kept readings show at once, the never-read repo says it is reading, then fills in. */
export const ReadARepoAtATime: Story = {
  parameters: mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["ci1", "ci3", "run1"] } }),
    bridge: {
      ask: {
        threadChecks: async ({ threadId, kept, repo }) => {
          if (kept) return { type: "threadChecks", threadId, repos: [{ ...FAILING, unread: true, note: "none", checks: [], state: undefined }, UNPUSHED] };
          await new Promise((done) => setTimeout(done, 1200));
          return { type: "threadChecks", threadId, repos: [FAILING, UNPUSHED].filter((r) => r.repo === repo), state: "failed" };
        },
      },
    },
  }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-ci-note="reading"]')).not.toBeNull());
    await waitFor(() => expect(canvasElement.querySelector('[data-ci-check][data-counted-failure]')).not.toBeNull(), { timeout: 4000 });
    await expect(canvasElement.querySelector('[data-ci-note="reading"]')).toBeNull();
  },
};

const PASSED: ThreadChecksRepo = {
  ...FAILING,
  state: "passed",
  checks: CHECKS_FAILING.map((c) => (c.state === "failed" ? { ...c, state: "passed" as const, allowedToFail: undefined } : c)),
};

/** Every check passed: the head says so in green, and every group is open. */
export const AllPassed: Story = { parameters: withChecks([PASSED], "passed") };

/** Several repos, each its own card, in every state at once. */
export const ManyRepos: Story = {
  parameters: withChecks(
    [
      FAILING,
      { repo: "acme-web", branch: "feature/rate-limit", dir: WEB, note: "none", checks: CHECKS_RUNNING, state: "running", host: "github" },
      { ...PASSED, repo: "infra", dir: "/Users/sample/.cs/wt/infra-c1", mergeRequest: { repo: "infra", merged: true, saysMergeRequest: true, number: 57, url: "https://gitlab.com/acme/infra/-/merge_requests/57" } },
      { ...PASSED, repo: "acme-api", branch: "refs/tags/v2.4.0", mergeRequest: undefined },
    ],
    "failed",
  ),
};

/** A shut group opens from its head: a failing run's passed jobs, folded until asked for. */
export const OpenAGroup: Story = {
  play: async ({ canvasElement }) => {
    await clickWhenRead('[data-ci-group="passed"] [data-action="ci-group"]')({ canvasElement });
    await waitFor(() => expect(canvasElement.querySelector('[data-ci-check="lint"]')).not.toBeNull());
  },
};

/** The first read: the panel's shape shimmers until the engine answers. */
export const Loading: Story = {
  parameters: mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["ci1", "run1"] } }),
    bridge: { ask: { threadChecks: () => new Promise(() => {}) } },
  }),
};

/** The read failed outright: why, and Read again. */
export const Unreadable: Story = {
  parameters: mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["ci1", "run1"] } }),
    bridge: {
      ask: {
        threadChecks: () => {
          throw new Error("gh: HTTP 502: Bad Gateway");
        },
      },
    },
  }),
};

/** A thread with no repos yet. */
export const NoRepos: Story = { parameters: withChecks([]) };

/** An engine that does not read CI: the panel says so. */
export const NotRead: Story = {
  parameters: mocked({ store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["run1"] } }) }),
};

/** Not on a thread: checks are a thread's. */
export const NoThread: Story = {
  parameters: mocked({ store: threadStore({ view: "projects", threadId: null }) }),
};

export const BothThemes: Story ={ parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };

/** A stage bar picks its job: the passed jobs' fold opens for it, and the row comes into view lit. */
export const PickAStage: Story = {
  ...TwoFailing,
  play: async ({ canvasElement }) => {
    const bar = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLButtonElement>('[data-ci-stage="lint"]');
      if (!found) throw new Error("no stage bar yet");
      return found;
    });
    await userEvent.click(bar);
    await waitFor(() => expect(canvasElement.querySelector('[data-ci-check="lint"][data-lit]')).not.toBeNull());
  },
};
