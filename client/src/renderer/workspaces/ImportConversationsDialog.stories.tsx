import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked, type AskHandler } from "../../../.storybook/mocks/index.ts";
import { sidebarStore } from "../../../.storybook/samples/sidebar.tsx";
import type { ImportableConversation } from "../../engine/wire.ts";
import { ImportConversationsDialog } from "./ImportConversationsDialog.tsx";

const HOUR = 60 * 60_000;

const FOUND: ImportableConversation[] = [
  { provider: "claude", session: "s-1", title: "Cache the pricing lookups", cwd: "/Users/dev/acme/acme-api", folder: "/Users/dev/acme/acme-api", at: Date.now() - 2 * HOUR },
  { provider: "codex", session: "s-2", title: "Why does the export time out on large accounts?", cwd: "/Users/dev/acme/acme-api/jobs", folder: "/Users/dev/acme/acme-api", at: Date.now() - 30 * HOUR },
  {
    provider: "claude",
    session: "s-3",
    title: "Move the settings page to the new form parts",
    cwd: "/Users/dev/acme/acme-web",
    folder: "/Users/dev/acme/acme-web",
    at: Date.now() - 80 * HOUR,
    imported: { workspaceDir: "/ws", threadId: "t-1" },
  },
  { provider: "claude", session: "s-4", title: "Tidy my shell config", cwd: "/Users/dev/dotfiles", at: Date.now() - 200 * HOUR },
];

const engine = (importableConversations: AskHandler<"importableConversations">) => mocked({ store: sidebarStore(), bridge: { ask: { importableConversations } } });
const answer = (conversations: ImportableConversation[], more = 0): AskHandler<"importableConversations"> => () => ({ type: "importableConversations", workspaceDir: "", conversations, more });

/** Import conversations, from the palette or a space's menu: what was said in Claude Code and Codex outside the app. */
const meta = {
  title: "Workspaces/ImportConversationsDialog",
  component: ImportConversationsDialog,
  parameters: { layout: "fullscreen", ...engine(answer(FOUND)) },
  args: { onClose: fn() },
} satisfies Meta<typeof ImportConversationsDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** None was held in the space's folders: every one is listed, and there is no tick to narrow by. */
export const ElsewhereOnly: Story = { parameters: engine(answer(FOUND.slice(3), 12)) };

export const Nothing: Story = { parameters: engine(answer([])) };

export const Reading: Story = { parameters: engine(() => new Promise(() => undefined)) };
