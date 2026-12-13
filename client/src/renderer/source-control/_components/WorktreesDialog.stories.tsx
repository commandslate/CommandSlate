import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

// The dialog is drawn on <body>, outside the story's root, so its clicks look in the whole page.
import { clickInPage as clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { statusWith } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { threadStore } from "../../../../.storybook/samples/deck.tsx";
import { ROOT, WORKTREE_ROWS } from "../../../../.storybook/samples/git.ts";
import type { AskHandler } from "../../../../.storybook/mocks/bridge.ts";
import type { ArchivedWorktree, WorktreeRow, WorktreeRunning } from "../../../engine/wire.ts";
import { WorktreesDialog } from "./WorktreesDialog.tsx";

const listing = (rows: WorktreeRow[]) =>
  mocked({
    store: threadStore(),
    bridge: { ask: { worktrees: ({ workspaceDir }) => ({ type: "worktrees", workspaceDir, worktrees: rows }), deleteWorktree: () => ({ type: "ok" }) } },
  });

const meta = {
  title: "Source Control/WorktreesDialog",
  component: WorktreesDialog,
  args: { onClose: fn() },
  parameters: { layout: "fullscreen", ...listing(WORKTREE_ROWS) },
} satisfies Meta<typeof WorktreesDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every checkout of the workspace's repos, each with what keeps it; only a leftover one can be deleted. */
export const Default: Story = {};

const HELD_ROWS: WorktreeRow[] = [
  ...WORKTREE_ROWS,
  // Clean to git, but an edited .env and a local database live only here: the confirmation names them.
  {
    repo: WORKTREE_ROWS[0]!.repo,
    path: `${WORKTREE_ROWS[0]!.repo}-worktrees/acme-api-t0e1f2`,
    primary: false,
    missing: false,
    locked: false,
    branch: "feat/billing-sandbox",
    upstream: true,
    merged: true,
    live: false,
    atRisk: { count: 2, paths: [".env", "data/dev.sqlite"], complete: true },
  },
  // Locked by someone else, with their reason: never deleted until they unlock it.
  {
    repo: WORKTREE_ROWS[0]!.repo,
    path: `${WORKTREE_ROWS[0]!.repo}-worktrees/acme-api-usb`,
    primary: false,
    missing: false,
    locked: true,
    lockReason: "on the USB drive",
    branch: "release/2.4",
    upstream: true,
    live: false,
    kept: "locked",
  },
  // Still being cut for a thread: held until its setup finishes.
  { repo: WORKTREE_ROWS[0]!.repo, path: `${WORKTREE_ROWS[0]!.repo}-worktrees/acme-api-t3a9c1`, primary: false, missing: false, locked: true, preparing: true, branch: "thread/t3a9c1", live: false, kept: "preparing" },
];

/** Locked, still being set up, and ignored files only one worktree holds; each row with its size from the shared measure (wtm3). */
export const HeldAndAtRisk: Story = {
  parameters: mocked({
    store: { ...threadStore(), status: statusWith("wtm3") },
    bridge: {
      ask: {
        worktrees: ({ workspaceDir }) => ({ type: "worktrees", workspaceDir, worktrees: HELD_ROWS }),
        worktreeUsage: ({ workspaceDir }) => ({
          type: "worktreeUsage",
          workspaceDir,
          count: HELD_ROWS.filter((r) => !r.primary).length,
          bytes: 6.4 * 1024 ** 3,
          measuredAt: 0,
          worktrees: HELD_ROWS.filter((r) => !r.primary).map((r, i) => ({ repo: r.repo, path: r.path, bytes: (i + 1) * 310 * 1024 ** 2, missing: r.missing })),
        }),
        deleteWorktree: () => ({ type: "ok" }),
      },
    },
  }),
};

const HOUR = 3_600_000;
// Three worktrees nothing has touched for days, one changed an hour ago; the running ones are never offered.
const IDLE_FOR: Record<string, number> = { "acme-api-t2d7b3": 72 * HOUR, "acme-api-t6a1f4": 30 * HOUR, "acme-web-t7d2e5": 9 * 24 * HOUR, "acme-api-t81c0e": HOUR };
const leafOf = (path: string) => path.split("/").pop() ?? path;
// A dev server a run left behind still runs in one of them.
const LEFT_RUNNING: Record<string, string[]> = { "acme-web-t7d2e5": ["node", "esbuild"] };
const AGED_ROWS: WorktreeRow[] = WORKTREE_ROWS.map((r) =>
  r.primary || r.missing || r.stray
    ? r
    : {
        ...r,
        changedAt: Date.now() - (IDLE_FOR[leafOf(r.path)] ?? 2 * HOUR),
        ...(LEFT_RUNNING[leafOf(r.path)] && !r.live ? { leftRunning: LEFT_RUNNING[leafOf(r.path)] } : {}),
      },
);

/** Clear builds (wtm4): each row's and each repo's build output can be cleared, and the toolbar offers every worktree nothing runs in, whatever its age, each with its size, when it changed and a tick. */
export const ClearBuilds: Story = {
  parameters: mocked({
    store: { ...threadStore(), status: statusWith("wtm3", "wtm4") },
    bridge: {
      ask: {
        worktrees: ({ workspaceDir }) => ({
          type: "worktrees",
          workspaceDir,
          worktrees: AGED_ROWS,
          cleaningUp: ["/Users/dev/.cs/wt/acme-api-t11aa0.deleting-1765100000000"],
        }),
        worktreeUsage: ({ workspaceDir }) => ({
          type: "worktreeUsage",
          workspaceDir,
          count: AGED_ROWS.filter((r) => !r.primary).length,
          bytes: 21.7 * 1024 ** 3,
          measuredAt: 0,
          worktrees: AGED_ROWS.filter((r) => !r.primary).map((r, i) => ({
            repo: r.repo,
            path: r.path,
            bytes: (i + 2) * 1.1 * 1024 ** 3,
            ...(r.missing || r.stray ? {} : { buildBytes: (i + 2) * 0.9 * 1024 ** 3 }),
            missing: r.missing,
          })),
        }),
        clearBuildOutput: ({ workspaceDir, path }) => ({ type: "buildOutputCleared", workspaceDir, path, bytes: 2.7 * 1024 ** 3 }),
        deleteWorktree: () => ({ type: "ok" }),
      },
    },
  }),
  play: clickFirst('[data-action="clear-builds"]:not([disabled])'),
};

// What runs in the two live worktrees, as the engine names it (wtm7).
const RUNNING: Record<string, WorktreeRunning[]> = {
  "acme-api-t4f2a9": [
    { kind: "run", title: "dev server", sessionId: "s-dev", threadId: "t-4f2a9" },
    { kind: "run", title: "tests --watch", sessionId: "s-test", threadId: "t-4f2a9" },
    { kind: "terminal", title: "zsh", sessionId: "s-zsh" },
    { kind: "agent", title: "Rate limit the public API", sessionId: "s-chat", threadId: "t-4f2a9" },
  ],
  "acme-web-t9b4c2": [{ kind: "terminal", title: "zsh", sessionId: "s-web-zsh" }],
};
const RUNNING_ROWS: WorktreeRow[] = AGED_ROWS.map((r) => (RUNNING[leafOf(r.path)] ? { ...r, running: RUNNING[leafOf(r.path)] } : r));

/** The shared measure for [rows]: every worktree with build output. */
const usageOf = (rows: WorktreeRow[]) => ({ workspaceDir }: { workspaceDir: string }) => ({
  type: "worktreeUsage" as const,
  workspaceDir,
  count: rows.filter((r) => !r.primary).length,
  bytes: 21.7 * 1024 ** 3,
  measuredAt: 0,
  worktrees: rows
    .filter((r) => !r.primary)
    .map((r, i) => ({ repo: r.repo, path: r.path, bytes: (i + 2) * 1.1 * 1024 ** 3, ...(r.missing || r.stray ? {} : { buildBytes: (i + 2) * 0.4 * 1024 ** 3 }), missing: r.missing })),
});

/** An engine that stops what runs before a clear (wtm7); [clear] answers each clear. */
const stopping = (clear: AskHandler<"clearBuildOutput">) =>
  mocked({
    store: { ...threadStore(), status: statusWith("wtm3", "wtm4", "wtm7") },
    bridge: {
      ask: {
        worktrees: ({ workspaceDir }) => ({ type: "worktrees", workspaceDir, worktrees: RUNNING_ROWS }),
        worktreeUsage: usageOf(RUNNING_ROWS),
        clearBuildOutput: clear,
        deleteWorktree: () => ({ type: "ok" }),
      },
    },
  });

const clearsAll: AskHandler<"clearBuildOutput"> = ({ workspaceDir, path, stop }) => ({
  type: "buildOutputCleared",
  workspaceDir,
  path,
  bytes: 1.2 * 1024 ** 3,
  ...(stop ? { stopped: RUNNING[leafOf(path)] ?? [] } : {}),
});

/** Rows show what runs in them as a chip; a running row's Clear is offered too (wtm7). */
export const RunningRows: Story = { parameters: stopping(clearsAll) };

/** A quiet worktree's Clear keeps the light confirmation. */
export const ClearIdleRow: Story = {
  parameters: stopping(clearsAll),
  play: clickFirst('[data-worktree$="acme-api-t2d7b3"] [data-action="clear-build-output"]'),
};

/** A running worktree's Clear says exactly what it stops, then asks Stop and clear. */
export const StopAndClearConfirm: Story = {
  parameters: stopping(clearsAll),
  play: clickFirst('[data-worktree$="acme-api-t4f2a9"] [data-action="clear-build-output"]'),
};

/** Clear builds over every worktree shown: one confirmation, the running ones unticked until picked, with the totals. */
export const BulkClearWithRunning: Story = {
  parameters: stopping(clearsAll),
  play: clickFirst('[data-action="clear-builds"]:not([disabled])'),
};

/** Something would not stop: nothing is cleared and the row says what is still alive. */
export const StopRefused: Story = {
  parameters: stopping(({ path, stop }) =>
    stop
      ? {
          ok: false,
          code: "worktreeRefused",
          reason: `could not stop everything in ${path}: dev server still running; nothing was cleared`,
          refusal: { type: "error", code: "worktreeRefused", message: "", running: [RUNNING["acme-api-t4f2a9"]![0]!] },
        }
      : { type: "buildOutputCleared", workspaceDir: "", path, bytes: 0 },
  ),
  play: async (context) => {
    await clickFirst('[data-worktree$="acme-api-t4f2a9"] [data-action="clear-build-output"]')(context);
    await clickFirst('[data-action="confirm-clear"]')(context);
  },
};

const ARCHIVED: ArchivedWorktree[] = [
  { repo: `${ROOT}/acme-api`, path: "/Users/sample/.cs/wt/acme-api-t5b9c2", branch: "feature/rate-limits", head: "4f2a9c1", archivedAt: Date.now() - 3 * 24 * HOUR, threadTitle: "Rate limit the public API" },
  { repo: `${ROOT}/acme-web`, path: "/Users/sample/.cs/wt/acme-web-t3e8d1", branch: "fix/login-redirect", head: "9be07d4", archivedAt: Date.now() - 5 * HOUR },
];

/** Archive (wtm5): a clean leftover offers Archive beside Delete, and the archived ones list at the foot with Restore and Forget. */
export const Archived: Story = {
  parameters: mocked({
    store: { ...threadStore(), status: statusWith("wtm3", "wtm4", "wtm5") },
    bridge: {
      ask: {
        worktrees: ({ workspaceDir }) => ({ type: "worktrees", workspaceDir, worktrees: AGED_ROWS, archived: ARCHIVED }),
        worktreeUsage: ClearBuilds.parameters!.bridge.ask.worktreeUsage,
        archiveWorktree: ({ workspaceDir, repo, path }) => ({
          type: "worktreeArchived",
          workspaceDir,
          archived: { repo, path, branch: "archived", head: "0000000", archivedAt: Date.now() },
        }),
        restoreWorktree: ({ workspaceDir, path }) => ({ type: "worktreeRestored", workspaceDir, path, branch: "restored" }),
        forgetArchivedWorktree: () => ({ type: "ok" }),
      },
    },
  }),
};

/** A: every row on one line, facts as pills, the folder quiet at the end. */
export const CompactInline: Story = { args: { layout: "inline" }, parameters: HeldAndAtRisk.parameters };

/** B: fixed columns (branch, folder, facts, size), no dividers, every other row shaded. */
export const CompactTable: Story = { args: { layout: "table" }, parameters: HeldAndAtRisk.parameters };

/** C: one line, each fact a coloured dot named on hover. */
export const CompactDots: Story = { args: { layout: "dots" }, parameters: HeldAndAtRisk.parameters };

/** D: a grid of small tiles per repo. */
export const CompactTiles: Story = { args: { layout: "tiles" }, parameters: HeldAndAtRisk.parameters };

/** Deleting the worktree whose ignored files exist nowhere else: the confirmation names them. */
export const AtRiskConfirm: Story = {
  parameters: HeldAndAtRisk.parameters,
  play: clickFirst('[data-worktree$="acme-api-t0e1f2"] [data-action="delete-worktree"]'),
};

/** Delete asks first; the branch stays. */
export const DeleteConfirm: Story = {
  // The rows draw once the engine lists them; the click waits for them.
  play: clickFirst('[data-worktree$="acme-api-t2d7b3"] [data-action="delete-worktree"]'),
};

/** Select all unused, then Delete: one confirmation names the work that lives on only in its branch. */
export const BulkConfirm: Story = {
  play: async (context) => {
    await clickFirst('[data-action="select-all-worktrees"]:not([disabled])')(context);
    await clickFirst('[data-action="delete-selected-worktrees"]:not([disabled])')(context);
  },
};

/** The engine refuses one of a bulk delete: that row keeps its reason and a Retry. */
export const BulkPartlyRefused: Story = {
  parameters: mocked({
    store: threadStore(),
    bridge: {
      ask: {
        worktrees: ({ workspaceDir }) => ({ type: "worktrees", workspaceDir, worktrees: WORKTREE_ROWS }),
        deleteWorktree: ({ path }) => (path.endsWith("t6a1f4") ? { ok: false, reason: "git could not lock the repo's worktree records" } : { type: "ok" }),
      },
    },
  }),
  play: async (context) => {
    await clickFirst('[data-action="select-all-worktrees"]:not([disabled])')(context);
    await clickFirst('[data-action="delete-selected-worktrees"]:not([disabled])')(context);
    await clickFirst('[data-action="confirm"]')(context);
  },
};

/** Only the main checkouts: none is listed, so the dialog says there are no worktrees. */
export const MainCheckoutsOnly: Story = { parameters: listing(WORKTREE_ROWS.filter((row) => row.primary)) };

/** The engine listed none. */
export const None: Story = { parameters: listing([]) };

/** Still reading. */
export const Reading: Story = { parameters: mocked({ bridge: { ask: { worktrees: () => undefined } } }) };

/** The stored last read, shown while git is asked again; nothing can be ticked or deleted until it answers. */
export const LastRead: Story = {
  parameters: mocked({
    store: threadStore(),
    bridge: { ask: { worktrees: ({ workspaceDir, cached }) => (cached ? { type: "worktrees", workspaceDir, worktrees: WORKTREE_ROWS, cached: true } : undefined) } },
  }),
};

/** The engine refused the list. */
export const Refused: Story = { parameters: mocked({ bridge: { ask: { worktrees: () => ({ ok: false, reason: "The workspace's repos could not be read" }) } } }) };
