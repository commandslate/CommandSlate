import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { AT } from "../../../../.storybook/fixtures/chat.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { l10n } from "../../l10n.ts";
import type { CommandCard as Card } from "../_lib/cards.ts";
import { CommandCard } from "./CommandCard.tsx";

const card = (draft: Omit<Card, "id" | "at">): Card => ({ id: 1, at: AT, ...draft });

/** `/status`: labelled facts and where to look next. */
const STATUS = card({
  command: "/status",
  title: l10n.slashSession,
  tone: "info",
  rows: [
    { label: l10n.slashAgent, value: "Claude Code" },
    { label: l10n.slashModel, value: "claude-opus-4-5", mono: true },
    { label: l10n.slashEffort, value: l10n.slashDefault },
    { label: l10n.slashPermissions, value: "acceptEdits", mono: true },
    { label: l10n.slashSession, value: "4f1c9a2e-7b3d-4e8a-9c51-2d6f0b8e3a17", mono: true },
  ],
  note: l10n.slashStatusNote,
});

/** Codex's MCP servers: a status dot each, folded past three. */
const MCP = card({
  command: "/mcp",
  title: l10n.slashMcpServers,
  tone: "info",
  collapseAfter: 3,
  rows: [
    { value: "commandslate-mcp", status: "ok", detail: l10n.slashSignedIn, trailing: l10n.slashToolCount(38), mono: true },
    { value: "github", status: "ok", detail: l10n.slashSignedInWithToken, trailing: l10n.slashToolCount(12), mono: true },
    { value: "linear", status: "warning", detail: l10n.slashCodexMcpStatus.authenticationRequired, mono: true },
    { value: "postgres", status: "error", detail: l10n.slashDidNotStartWhy("connection refused"), mono: true },
    { value: "figma", status: "off", detail: l10n.slashTurnedOff, mono: true },
    { value: "sentry", status: "ok", detail: l10n.slashSignedIn, trailing: l10n.slashToolCount(1), mono: true, open: fn() },
  ],
});

/** `/effort`: a choice, the one in force ticked. */
const EFFORT = card({
  command: "/effort",
  title: l10n.slashChooseEffort,
  tone: "info",
  options: ["low", "medium", "high", "max"].map((level) => ({ id: level, label: level, detail: l10n.slashEffortAbout[level], selected: level === "high" })),
  onPick: fn(),
  note: l10n.slashOrTypeEffort,
});

const meta = {
  title: "Chat/CommandCard",
  component: CommandCard,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { card: STATUS },
  argTypes: { card: { control: "object" } },
} satisfies Meta<typeof CommandCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Facts with labels, and a note with code in it. */
export const Status: Story = {};

/** Rows with status dots, folded behind Show all. */
export const Folded: Story = { args: { card: MCP } };

/** The same rows, all shown. */
export const Unfolded: Story = {
  args: { card: MCP },
  play: clickFirst('[data-action="card-rows"]'),
};

/** A choice, with the one in force ticked. */
export const Options: Story = { args: { card: EFFORT } };

/** Still waiting on what it asked for. */
export const Busy: Story = { args: { card: card({ command: "/mcp", title: l10n.slashAskingCodexMcp, tone: "info", busy: true }) } };

export const Success: Story = { args: { card: card({ command: "/rename Session refresh", title: l10n.slashRenamed("Session refresh"), tone: "success" }) } };

export const Warning: Story = {
  args: { card: card({ command: "/btw what did we decide about the cache?", title: l10n.slashBtwNoSession, tone: "warning", note: l10n.slashBtwNoSessionNote }) },
};

export const Failed: Story = { args: { card: card({ command: "/mcp", title: l10n.slashCouldNotListMcp, tone: "error", note: "codex app-server exited with code 1" }) } };

/** A step to take, as buttons. */
export const WithActions: Story = {
  args: {
    card: card({
      command: "/login",
      title: l10n.slashSignInTo("Codex"),
      tone: "info",
      note: l10n.slashSignInNote,
      actions: [{ id: "sign-in", label: l10n.slashSignIn, run: fn() }],
    }),
  },
};

/** An agent's answer as markdown, and a field for a follow-up: Enter sends it. */
export const WithBodyAndReply: Story = {
  args: {
    card: card({
      command: "/btw what did we decide about the cache?",
      title: l10n.slashBtwAnswered,
      tone: "success",
      body: "We keep the token cache, but `refresh` skips it with `{ fresh: true }`. Nothing else reads around it.",
      reply: { placeholder: l10n.slashBtwFollowUp, send: fn() },
    }),
  },
};

/** The light theme and the dark Default together. */
export const BothThemes: Story = { args: { card: MCP }, parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
