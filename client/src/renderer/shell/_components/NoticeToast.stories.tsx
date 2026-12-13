import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked, updateStore, type MockParameters } from "../../../../.storybook/mocks/index.ts";
import { l10n } from "../../l10n.ts";
import type { Notice } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { NoticeToast } from "./NoticeToast.tsx";

/** The story's own notice, as its parameters seed it. */
const seeded = (parameters: MockParameters): Notice | null => {
  const store = parameters.store;
  return store && typeof store === "object" ? (store.notice ?? null) : null;
};

/**
 * The toast sits fixed at the window's foot. One with nothing to copy goes
 * on its own after nine seconds, so the page offers to post it again.
 */
const page: Decorator = (Story, context) => {
  const notice = seeded(context.parameters as MockParameters);
  return (
    <div style={{ minHeight: 260, padding: 16 }}>
      {notice && (
        <Button variant="quiet" onClick={() => updateStore((s) => ({ notice: { ...notice, n: (s.notice?.n ?? notice.n) + 1 } }))}>
          Post it again
        </Button>
      )}
      <Story />
    </div>
  );
};

const notice = (n: Omit<Notice, "n">) => mocked({ store: { notice: { ...n, n: 1 } } });

const meta = {
  title: "Shell/NoticeToast",
  component: NoticeToast,
  parameters: { layout: "fullscreen" },
  decorators: [page],
} satisfies Meta<typeof NoticeToast>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Success: Story = { parameters: notice({ tone: "success", lines: [l10n.appCaptureTaken] }) };

/** A notice with two actions, as a plugin's can have: one undoes, one stops it happening again. */
export const TwoActions: Story = {
  parameters: notice({
    tone: "success",
    lines: ["Moved ENG-142 to In Progress."],
    action: { label: "Undo", run: fn() },
    also: { label: "Turn off", run: fn() },
  }),
};

/** A project moved in from elsewhere: where it lives now, where it was, how a space keeps its projects, and that git was set up. */
export const ProjectMovedIn: Story = {
  parameters: notice({
    tone: "success",
    lines: [
      l10n.moveIn.moved("my-app", "Northwind", "~/Antigravity/my-app", "~/Developer/Workspaces/northwind/my-app"),
      l10n.moveIn.organised("Northwind", "~/Developer/Workspaces/northwind"),
      l10n.moveIn.gitInitialised,
    ],
    action: { label: l10n.moveIn.show, run: fn() },
    ms: 12_000,
  }),
};

export const Warning: Story ={ parameters: notice({ tone: "warning", lines: [l10n.threadMergeBusy] }) };

export const Failed: Story = {
  name: "Error", parameters: notice({ tone: "error", lines: [l10n.threadMergeSkipped("main", "cs/rate-limiting", "acme-api", "the working tree has uncommitted changes")] }) };

/** A merge across repos: a line each. */
export const SeveralLines: Story = {
  parameters: notice({
    tone: "warning",
    lines: [
      l10n.threadMergeDone(3, "main", "cs/rate-limiting", "acme-api"),
      l10n.threadMergeConflictNoAgent("main", "cs/rate-limiting", "acme-web", "src/pages/settings.tsx, src/lib/api.ts"),
    ],
  }),
};

/** Something to copy: the toast stays until dismissed. */
export const WithCopy: Story = {
  parameters: notice({
    tone: "warning",
    lines: [l10n.threadMergeConflictNoAgent("main", "cs/rate-limiting", "acme-web", "src/pages/settings.tsx")],
    copy: "git -C /Users/sample/Workspaces/acme/acme-web merge main",
  }),
};

/** An action that dismisses the toast, then runs. */
export const WithAction: Story = {
  parameters: notice({ tone: "warning", lines: ["Could not reach the engine", "Its socket closed while a turn was being sent."], action: { label: "Try again", run: fn() } }),
};

/** Copy and an action together. */
export const WithCopyAndAction: Story = {
  parameters: notice({
    tone: "error",
    lines: [l10n.threadMergeSkipped("main", "cs/docs", "acme-docs", "a merge is already in progress")],
    copy: "git -C /Users/sample/Workspaces/acme/acme-docs merge --abort",
    action: { label: "Abort the merge", run: fn() },
  }),
};

/** Long words wrap inside the toast's width. */
export const LongText: Story = {
  parameters: notice({
    tone: "error",
    lines: [
      l10n.threadMergeSkipped(
        "release/2026-11-platform-gateway-migration",
        "cs/move-every-public-endpoint-behind-the-new-gateway",
        "acme-platform-gateway-service",
        "/Users/sample/Workspaces/acme/acme-platform-gateway-service/.git/index.lock exists; another git process seems to be running in this repository",
      ),
    ],
  }),
};

/** No notice: nothing shows. */
export const None: Story = {};
