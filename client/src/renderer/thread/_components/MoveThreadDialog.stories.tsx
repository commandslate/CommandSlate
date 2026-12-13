import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { MoveThreadDialog } from "./MoveThreadDialog.tsx";

const PLAN = {
  threads: [
    { id: "t-coord", title: "Ship the macOS build" },
    { id: "t-sub-1", title: "Sign and notarize", parentId: "t-coord" },
    { id: "t-sub-2", title: "DMG layout", parentId: "t-coord" },
  ],
  repos: [
    { threadId: "t-coord", name: "command-slate", folder: "/home/sample/code/command-slate", path: "/home/sample/.cs/wt/cs-1a2b", remoteUrl: "git@gitlab.com:acme/command-slate.git", normalizedUrl: "gitlab.com/acme/command-slate", branch: "feature/macos-build", uncommitted: true },
    { threadId: "t-sub-2", name: "command-slate-design", folder: "/home/sample/code/command-slate-design", path: "/home/sample/.cs/wt/cs-3c4d", remoteUrl: "git@gitlab.com:acme/command-slate-design.git", normalizedUrl: "gitlab.com/acme/command-slate-design", branch: "cs/dmg-layout", uncommitted: false },
  ],
  inPlace: [],
  leftBehind: [
    "Checkpoints: they are hidden refs in this computer's repos, never pushed, so rewinding stops at the move.",
    "Agent sessions: each harness keeps its session on this computer; the next turn there starts afresh, briefed with the conversation.",
    "Runs, dev servers and terminals: they stop here, and are started again there when wanted.",
  ],
};

/**
 * The question before a thread moves to another computer (tmove1): what
 * goes, what stays, and what to do with a turn under way. The push still
 * asks on its own card once it is said yes to.
 */
const meta = {
  title: "Thread/MoveThreadDialog",
  component: MoveThreadDialog,
  args: { title: "Ship the macOS build", host: "this computer", state: { plan: PLAN }, onMove: fn(), onClose: fn() },
} satisfies Meta<typeof MoveThreadDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A coordinator with two sub-threads: both go, one branch with work not committed goes as a WIP commit. */
export const Plan: Story = {};

/** Still asking the thread's computer what the move takes: Move waits. */
export const Planning: Story = { args: { state: { loading: true } } };

/** The agent is on a turn: stop it and move now, or move when it ends. */
export const BusyTurn: Story = { args: { state: { refused: "The agent is on a turn", busy: true } } };

/** A repo with no git remote: nothing can carry its branch, so the move is refused with why. */
export const NoRemote: Story = { args: { state: { refused: "acme-scripts: it has no git remote, so its branch cannot travel" } } };

/** The computer went away while the dialog was open. */
export const TargetOffline: Story = { args: { host: "Linux box", state: { refused: "Linux box is offline" } } };
