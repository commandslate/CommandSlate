import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent, userEvent, waitFor } from "storybook/test";

import { mocked, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore } from "../../../.storybook/samples/deck.tsx";
import { CHECKS_FAILING, CHECKS_RUNNING } from "../../../.storybook/samples/sidebar.tsx";
import type { PullRequestComment } from "../../engine/wire.ts";
import type { PullRequest, PullRequestsRepo } from "./_lib/requests.ts";
import { PullRequests } from "./PullRequests.tsx";

const API = "/Users/sample/.cs/wt/acme-api-c1";
const WEB = "/Users/sample/.cs/wt/acme-web-c1";
const HOUR = 3_600_000;

const pr = (number: number, title: string, more: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title,
  url: `https://github.com/acme/acme-api/pull/${number}`,
  state: "open",
  draft: false,
  saysMergeRequest: false,
  author: "sam",
  branch: "feature/rate-limit",
  into: "main",
  updatedAt: Date.now() - 3 * HOUR,
  checks: [],
  ...more,
});

const FAILING = pr(412, "Rate limit the public API per key", { checks: CHECKS_FAILING, checksState: "failed", review: "changesRequested" });
const LANDED = pr(398, "Add the token bucket", { state: "merged", updatedAt: Date.now() - 80 * HOUR });

const THREAD: PullRequestsRepo[] = [
  { repo: "acme-api", dir: API, branch: "feature/rate-limit", host: "github", note: "none", requests: [FAILING, LANDED] },
  { repo: "acme-web", dir: WEB, branch: "feature/rate-limit", note: "unpushed", requests: [] },
];

const PROJECT: PullRequestsRepo[] = [
  {
    repo: "acme-api",
    dir: "/Users/sample/Developer/Workspaces/acme/acme-api",
    host: "github",
    note: "none",
    requests: [
      FAILING,
      pr(415, "Bump the runtime to Node 24", { author: "kit", branch: "chore/node-24", checks: CHECKS_RUNNING, checksState: "running", updatedAt: Date.now() - 20 * 60_000 }),
      pr(409, "Cache the limits config", { author: "ada", branch: "feature/limits-cache", draft: true, updatedAt: Date.now() - 30 * HOUR }),
      pr(401, "Structured request logs", { author: "kit", branch: "feature/logs", checks: [CHECKS_FAILING[0]!, CHECKS_FAILING[2]!], checksState: "passed", review: "approved", updatedAt: Date.now() - 50 * HOUR }),
    ],
  },
];

const LOG = ["  ✓ refills a drained bucket (4 ms)", "  ✕ rejects the 101st request in a window (31 ms)", "", "    expect(received).toBe(expected)", "    Expected: 429", "    Received: 200", "", "      at test/bucket.test.ts:48:27", "Tests: 1 failed, 37 passed, 38 total", "Error: Process completed with exit code 1."].join("\n");

/** A review's back-and-forth: a request for changes on a line, a reply, then an approval. */
const COMMENTS: PullRequestComment[] = [
  { author: "ada", at: new Date(Date.now() - 3 * HOUR).toISOString(), kind: "review", verdict: "changes_requested", body: "The window should slide, not reset on the minute: a burst at :59 and :00 gets twice the limit." },
  { author: "ada", at: new Date(Date.now() - 3 * HOUR).toISOString(), kind: "line", path: "src/limits/bucket.ts", line: 48, body: "This resets the count. Keep the last refill time instead?" },
  { author: "kit", at: new Date(Date.now() - 2 * HOUR).toISOString(), kind: "comment", body: "Moved to a sliding window in the last commit.\nThe 101st request now gets a 429." },
  { author: "ada", at: new Date(Date.now() - 40 * 60_000).toISOString(), kind: "review", verdict: "approved", body: "" },
];

const withRequests = (repos: PullRequestsRepo[], store = threadStore()) =>
  mocked({
    store: { ...store, status: { ...SAMPLE_STATUS, capabilities: ["ci1", "pr1", "prr1", "prw1", "work2"] } },
    bridge: {
      ask: {
        pullRequests: () => ({ type: "pullRequests", repos }),
        pullRequestLog: () => ({ type: "pullRequestLog", text: LOG }),
        pullRequestComments: () => ({ type: "pullRequestComments", comments: COMMENTS }),
        ciFailures: ({ threadId }) => ({ type: "ciFailures", threadId, count: 1, text: "A CI check is failing on this thread's branch." }),
        chatTurn: () => ({ type: "ok" }),
      },
    },
  });

/**
 * The deck's Pull requests: on a thread, the PRs/MRs from its branches in
 * each repo, the open one opened on its checks; on the Projects hub, the
 * project's open ones as a list. A job's Log reads the end of its log in
 * place; on a thread a failure's Send hands it to the agent to fix.
 */
const meta = {
  title: "Deck/PullRequests",
  component: PullRequests,
  decorators: [deckFrame(440, 600)],
  parameters: { layout: "centered", ...withRequests(THREAD) },
} satisfies Meta<typeof PullRequests>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A thread's: its open PR failing a check, the one that landed before, and a repo not pushed yet. */
export const OnThread: Story = {};

/** The bell on: the engine wakes the thread when its requests change. */
export const Watched: Story = {
  parameters: withRequests(THREAD, threadStore({ threads: threadStore().threads!.map((t) => ({ ...t, prWatch: "2026-12-10T10:00:00Z" })) })),
};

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

/** A right click on a request: show its checks, open it on the host, copy its link or branch, send its failures. */
export const RequestMenu: Story = {
  play: async ({ canvasElement }) => {
    const row = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLElement>("[data-pr] button[aria-expanded]");
      if (!found) throw new Error("no request yet");
      return found;
    });
    fireEvent.contextMenu(row, { clientX: row.getBoundingClientRect().left + 60, clientY: row.getBoundingClientRect().bottom });
  },
};

/** The failed job's log read in place. */
export const LogShown: Story = { play: clickWhenRead('[data-counted-failure] [data-action="pr-job-log"]') };

/** A hub project's open PRs: failing, running, a draft, and one approved. */
export const OnProject: Story = {
  parameters: withRequests(PROJECT, threadStore({ view: "projects", threadId: null, hubFolder: "/Users/sample/Developer/Workspaces/acme/acme-api" })),
};

/** Nothing open on the project. */
export const NoneOpen: Story = {
  parameters: withRequests([{ ...PROJECT[0]!, requests: [] }], threadStore({ view: "projects", threadId: null, hubFolder: "/Users/sample/Developer/Workspaces/acme/acme-api" })),
};

/** The host's CLI is missing on one repo and signed out on another: each says which, how to fix it, and Check again. */
export const CliMissing: Story = {
  parameters: withRequests([
    { ...THREAD[0]!, note: "noCli", requests: [] },
    { ...THREAD[1]!, host: "gitlab", note: "signedOut", requests: [] },
  ]),
};

/** On a thread with two failing jobs: each row has its own Send, and Send all failures sits at the top under the meter. */
export const TwoFailing: Story = {
  parameters: withRequests([{ ...THREAD[0]!, requests: [{ ...FAILING, checks: [...CHECKS_FAILING, { ...CHECKS_FAILING[1]!, name: "test (macos)" }] }, LANDED] }, THREAD[1]!]),
};

/** A hub project's failing requests: Fix in thread on each failure, Fix all in thread at the top. */
export const OnProjectFixAll: Story = {
  parameters: withRequests(
    [{ ...PROJECT[0]!, requests: [FAILING, pr(416, "Retry webhooks with backoff", { author: "ada", branch: "feature/webhook-retry", checks: CHECKS_FAILING, checksState: "failed", updatedAt: Date.now() - 2 * HOUR })] }],
    threadStore({ view: "projects", threadId: null, hubFolder: "/Users/sample/Developer/Workspaces/acme/acme-api" }),
  ),
};

/** A merged GitLab MR into staging, showing the nested checks running on staging. */
export const MergedIntoStaging: Story = {
  parameters: withRequests([
    {
      repo: "api-comms-service",
      dir: API,
      branch: "feature/csv-broadcast-sender",
      host: "gitlab",
      note: "none",
      requests: [
        pr(166, "Add CSV list template, rich paragraph editor, and host broadcast UI at /broadcasts/", {
          url: "https://gitlab.com/acme/api-comms-service/-/merge_requests/166",
          state: "merged",
          saysMergeRequest: true,
          author: "sam",
          branch: "feature/csv-broadcast-sender",
          into: "staging",
          updatedAt: Date.now() - 11 * 60_000,
          targetChecks: CHECKS_RUNNING,
          targetChecksState: "running",
        }),
      ],
    },
  ]),
};

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
