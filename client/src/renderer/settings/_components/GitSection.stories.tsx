import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SAMPLE_PROVIDERS, SAMPLE_WORKSPACE, SETTINGS_STATUS, settingsColumn, statusWith, workspaceSettingsAsks } from "../../../../.storybook/mocks/settingsEngine.tsx";
import type { CleanupRules } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { GitSection } from "./GitSection.tsx";

const move = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.prefs.moveWorktrees }));
};

const meta = {
  title: "Settings/GitSection",
  component: GitSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, workspaceDir: SAMPLE_WORKSPACE, settings: {}, providers: SAMPLE_PROVIDERS },
    bridge: {
      ask: { ...appSettingsAsks, ...workspaceSettingsAsks() },
      methods: { pickFolders: async () => ["/Users/sample/Checkouts"] },
    },
  }),
} satisfies Meta<typeof GitSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** macOS, a workspace read, every setting at its default; worktrees under the home folder. */
export const Default: Story = {};

/** A custom worktree folder, the local diff base, no merge request, Block, and syncing off: each changed row has its dot and Reset, and Advanced its dot. */
export const Customised: Story = {
  parameters: mocked({
    store: { settings: { worktreesRoot: "/Users/sample/Checkouts", autoSyncRemotes: false } },
    bridge: {
      ask: workspaceSettingsAsks({
        diff_base: "local",
        auto_merge_request: false,
        worker_scope_enforcement: "block",
      }),
    },
  }),
};

/** Codex's mini model, at low reasoning, writes the pull request text: the Writing block has its dot and Reset. */
export const WritersPicked: Story = {
  parameters: mocked({
    store: {
      providers: SAMPLE_PROVIDERS,
      settings: { pullRequestModel: { provider: "codex", model: "gpt-codex-mini", effort: "low" } },
    },
  }),
};

/** Picking Sonnet for pull request text stores it. */
export const PickSonnet: Story = {
  parameters: mocked({ store: { providers: SAMPLE_PROVIDERS } }),
  play: async ({ canvasElement }) => {
    const sonnet = canvasElement.querySelector<HTMLButtonElement>('[data-writer="sonnet"]')!;
    await userEvent.click(sonnet);
    await waitFor(() => expect(sonnet).toHaveAttribute("aria-checked", "true"));
  },
};

/** An engine before gtw1: the Writing tiles are inert and say why. */
export const WritersUnavailable: Story = { parameters: mocked({ store: { providers: SAMPLE_PROVIDERS, status: statusWith("set1", "wset1", "wtm2") } }) };

/** On Windows the drive root is offered as well. */
export const Windows: Story = {
  parameters: mocked({ store: { machine: { ...SAMPLE_MACHINE, platform: "win32", home: "C:\\Users\\sample" }, settings: { worktreesRoot: "C:/wt" } } }),
};

/** The workspace's settings are still being read: its rows are inert. */
export const WorkspaceLoading: Story = { parameters: mocked({ bridge: { ask: { workspaceSettings: () => undefined } } }) };

/** An engine without worktree moves (wtm2): Move is inert. */
export const MoveUnavailable: Story = { parameters: mocked({ store: { status: statusWith("set1", "wset1") } }) };

/** Moving the checkouts, while the engine works. */
export const Moving: Story = { parameters: mocked({ bridge: { ask: { moveWorktrees: () => undefined } } }), play: move };

/** Moved, with one skipped for its running agent and one moved but its old folder kept. */
export const Moved: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        moveWorktrees: () => ({
          type: "worktreesMoved",
          lines: [
            { threadTitle: "Retry on timeout", status: "moved" },
            { threadTitle: "Billing export", status: "copiedOldKept", reason: "oldKept", detail: "a file in it is open" },
            { threadTitle: "Search index", skipped: "agent" },
            { threadTitle: "Docs refresh", skipped: "terminal", label: "zsh" },
          ],
        }),
      },
    },
  }),
  play: move,
};

/** Every way a checkout can stay put: each failure reason, a session or no free folder name, and one moved whose thread record could not be updated. */
export const MovedWithFailures: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        moveWorktrees: () => ({
          type: "worktreesMoved",
          lines: [
            { threadTitle: "Retry on timeout", status: "moved", recordError: "threads/t-1.json is read-only" },
            { threadTitle: "Billing export", status: "failed", reason: "missing" },
            { threadTitle: "Search index", status: "failed", reason: "occupied" },
            { threadTitle: "Docs refresh", status: "failed", reason: "mkdir", detail: "Permission denied" },
            { threadTitle: "Sign-in redesign", status: "failed", reason: "git", detail: "fatal: 'acme-web' is a main working tree" },
            { threadTitle: "Cache warmup", status: "failed", reason: "git" },
            { threadTitle: "Changelog", status: "failed", reason: "copy", detail: "No space left on device" },
            { threadTitle: "Load test", skipped: "session", label: "npm run dev" },
            { threadTitle: "Tidy the README", skipped: "noName" },
          ],
        }),
      },
    },
  }),
  play: move,
};

/** Nothing to move. */
export const NothingToMove: Story = { parameters: mocked({ bridge: { ask: { moveWorktrees: () => ({ type: "worktreesMoved", lines: [] }) } } }), play: move };

/** The engine refused the move. */
export const MoveFailed: Story = {
  parameters: mocked({ bridge: { ask: { moveWorktrees: () => ({ ok: false, reason: "The worktree folder is not writable." }) } } }),
  play: move,
};

const DAY = 86_400_000;
const RULES: CleanupRules = { clearBuilds: { on: true, days: 3 }, tidyMerged: { on: true, days: 14, action: "archive" }, skipRepos: ["/Users/sample/Code/acme-docs"] };
const FOLDERS = ["/Users/sample/Code/acme-api", "/Users/sample/Code/acme-web", "/Users/sample/Code/acme-docs"];

/** Cleanup rules (wtm6, wtm8): both on, one repo skipped, two past runs; Preview lists what would go and why. */
export const CleanupRules_: Story = {
  name: "Cleanup rules",
  parameters: mocked({
    store: {
      status: statusWith("set1", "wset1", "wtm2", "wtm6", "wtm8"),
      workspaces: [{ name: "acme", label: "Acme", workspaceDir: SAMPLE_WORKSPACE, root: "/Users/sample/Code", folders: FOLDERS }],
    },
    bridge: {
      ask: {
        worktreeCleanup: ({ workspaceDir, op, rules }) => ({
          type: "worktreeCleanup",
          workspaceDir,
          rules: rules ?? RULES,
          activity: [
            { at: Date.now() - 3 * 3_600_000, trigger: "scheduled", bytes: 4.2 * 1024 ** 3, items: [{ repo: FOLDERS[0]!, path: "/Users/sample/.cs/wt/acme-api-t2d7b3", action: "clearBuilds", bytes: 4.2 * 1024 ** 3 }] },
            { at: Date.now() - 2 * DAY, trigger: "manual", bytes: 1.1 * 1024 ** 3, items: [{ repo: FOLDERS[1]!, path: "/Users/sample/.cs/wt/acme-web-t7d2e5", action: "archive", branch: "fix/login-redirect" }] },
          ],
          ...(op === "preview"
            ? {
                matches: [
                  { repo: FOLDERS[0]!, path: "/Users/sample/.cs/wt/acme-api-t6a1f4", action: "archive", branch: "feature/rate-limits", threadTitle: "Rate limit the public API", changedAt: Date.now() - 20 * DAY, bytes: 2.3 * 1024 ** 3 },
                  { repo: FOLDERS[0]!, path: "/Users/sample/.cs/wt/acme-api-t3c9d1", action: "clearBuilds", why: "landed", branch: "feature/audit-log", threadTitle: "Audit log export", changedAt: Date.now() - 2 * 3_600_000, bytes: 2.8 * 1024 ** 3 },
                  { repo: FOLDERS[1]!, path: "/Users/sample/.cs/wt/acme-web-t81c0e", action: "clearBuilds", why: "idle", branch: "thread/t81c0e", changedAt: Date.now() - 9 * DAY, bytes: 1.6 * 1024 ** 3 },
                ],
              }
            : {}),
        }),
      },
    },
  }),
  play: async ({ canvasElement }) => {
    const preview = await within(canvasElement).findByRole("button", { name: l10n.prefs.cleanupPreview });
    // Inert until the rules are read.
    await waitFor(() => expect(preview).toBeEnabled());
    await userEvent.click(preview);
  },
};
