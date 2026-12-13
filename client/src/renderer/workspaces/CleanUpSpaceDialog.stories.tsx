import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";

// The dialog is drawn on <body>, outside the story's root, so its clicks look in the whole page.
import { clickInPage } from "../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../.storybook/mocks/index.ts";
import { statusWith } from "../../../.storybook/mocks/settingsEngine.tsx";
import { WORKTREE_ROWS } from "../../../.storybook/samples/git.ts";
import { ACME, sidebarStore } from "../../../.storybook/samples/sidebar.tsx";
import type { WorktreeRow } from "../../engine/wire.ts";
import { CleanUpSpaceDialog } from "./CleanUpSpaceDialog.tsx";

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** The sample's rows, chore/bump-deps worked on this morning so its build starts unticked. */
const ROWS: WorktreeRow[] = WORKTREE_ROWS.map((r) => ({ ...r, changedAt: Date.now() - (r.branch === "chore/bump-deps" ? 3 * 60 * 60_000 : 6 * 24 * 60 * 60_000) }));

/** Each worktree's size and build output: the merged ones and the idle thread's hold the most. */
const usage = (rows: WorktreeRow[]) => ({
  worktreeUsage: ({ workspaceDir }: { workspaceDir: string }) => ({
    type: "worktreeUsage" as const,
    workspaceDir,
    count: rows.length,
    bytes: 9.2 * GB,
    measuredAt: 0,
    worktrees: rows.filter((r) => !r.primary).map((r, i) => ({ repo: r.repo, path: r.path, bytes: (i + 2) * 420 * MB, buildBytes: r.missing ? undefined : (i + 1) * 310 * MB, missing: r.missing })),
  }),
});

const engine = (rows: WorktreeRow[], more: Record<string, unknown> = {}) =>
  mocked({
    store: { ...sidebarStore(), status: statusWith("wtm3", "wtm4", "wtm5", "wtm7") },
    bridge: {
      ask: {
        worktrees: ({ workspaceDir }: { workspaceDir: string }) => ({ type: "worktrees", workspaceDir, worktrees: rows }),
        ...usage(rows),
        deleteWorktree: () => ({ type: "ok" }),
        archiveWorktree: ({ workspaceDir, repo, path }: { workspaceDir: string; repo: string; path: string }) => ({
          type: "worktreeArchived",
          workspaceDir,
          archived: { repo, path, branch: "b", head: "0123456789abcdef0123456789abcdef01234567", archivedAt: Date.now() },
        }),
        clearBuildOutput: ({ workspaceDir, path }: { workspaceDir: string; path: string }) => ({ type: "buildOutputCleared", workspaceDir, path, bytes: 600 * MB }),
        ...more,
      },
    },
  });

/**
 * Clean up space, from a space's right-click: what its worktrees give back
 * without losing work, by group, each ticked; a build worked on today starts
 * unticked, and the worktrees holding unmerged work are only counted.
 */
const meta = {
  title: "Workspaces/CleanUpSpaceDialog",
  component: CleanUpSpaceDialog,
  parameters: { layout: "fullscreen", ...engine(ROWS) },
  args: { workspace: ACME, onClose: fn(), onOpenWorktrees: fn() },
} satisfies Meta<typeof CleanUpSpaceDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Every worktree in use or holding unmerged work: nothing is offered. */
export const Nothing: Story = { parameters: engine(ROWS.filter((r) => r.primary || r.kept === "live" || (r.unpushed ?? 0) > 0)) };

/** The engine has not answered the read yet. */
export const Reading: Story = { parameters: engine(ROWS, { worktrees: () => new Promise(() => undefined) }) };

/** Cleaned up: each row says how it went, one refused with the engine's reason. */
export const Ran: Story = {
  parameters: engine(ROWS, {
    clearBuildOutput: ({ path }: { path: string }) =>
      path.endsWith("t2d7b3") || path.endsWith("t6a1f4") ? { ok: false, reason: "A dev server started in it since." } : { type: "buildOutputCleared", path, bytes: 600 * MB },
  }),
  play: async (context) => {
    await clickInPage('[data-action="confirm-clean-up"]')(context);
    await waitFor(() => expect(document.querySelector('[data-action="close"]')).not.toBeNull(), { timeout: 5000 });
  },
};
