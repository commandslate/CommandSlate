import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, waitFor } from "storybook/test";

import { clickInPage } from "../../../../.storybook/fixtures/play.ts";
import { mocked, SAMPLE_STATUS } from "../../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore } from "../../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT, COMMIT_DETAIL, commitDetail, commitFileDiff, MERGE_DETAIL } from "../../../../.storybook/samples/git.ts";
import { l10n } from "../../l10n.ts";
import { CommitDetailDialog } from "./CommitDetail.tsx";

const detail = (reply = COMMIT_DETAIL) =>
  mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["cdetail1"] } }),
    bridge: { ask: { commitDetail: commitDetail(reply), commitFileDiff, gitWrite: () => ({ ok: true, reply: { type: "gitWritten", ok: true, message: "" } }) } },
  });

/**
 * A commit opened from the graph: its message, author and date, the refs on
 * it, the files it changed with each one's diff, and a menu to copy its
 * hash or message, cut a branch there, or revert it.
 */
const meta = {
  title: "Source Control/Commit detail",
  component: CommitDetailDialog,
  decorators: [deckFrame(420, 640)],
  args: {
    dir: API_CHECKOUT.path,
    hash: COMMIT_DETAIL.hash,
    refs: [
      { name: "feature/rate-limits", kind: "head" },
      { name: "v2.5.0-rc.1", kind: "tag" },
    ],
    onDone: fn(),
    onClose: fn(),
  },
  parameters: { layout: "centered", ...detail() },
} satisfies Meta<typeof CommitDetailDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A commit with a body, five files: changed, added, deleted, renamed and binary. */
export const Commit: Story = {};

/** A file opened on its diff. */
export const FileOpen: Story = { play: clickInPage('[data-commit-file="src/server.ts"] button') };

/** A merge: two parents, its files against the first. */
export const Merge: Story = { args: { hash: MERGE_DETAIL.hash, refs: [] }, parameters: detail(MERGE_DETAIL) };

/** Still reading. */
export const Loading: Story = { parameters: mocked({ bridge: { ask: {} } }) };

/** The hash names no commit. */
export const Refused: Story = { parameters: mocked({ bridge: { ask: { commitDetail: () => ({ ok: false, reason: "fatal: bad object 9f3c2a1" }) } } }) };

/** The menu: copy, branch from here, revert. */
export const MenuOpen: Story = { play: clickInPage("[data-action=commit-menu]") };

/** Opens the menu and picks the item that reads [label]; the menu hangs off the window. */
const pickItem = (label: string) => async (context: Parameters<ReturnType<typeof clickInPage>>[0]) => {
  await clickInPage("[data-action=commit-menu]")(context);
  const item = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>("button")].find((el) => el.textContent?.trim() === label);
    if (!found) throw new Error(`No ${label} item yet`);
    return found;
  });
  await userEvent.click(item);
};

/** Branch from here: a name for a branch at this commit. */
export const BranchHere: Story = { play: pickItem(l10n.commit.branchHere) };

/** Revert asks first. */
export const RevertConfirm: Story = { play: pickItem(l10n.commit.revert) };

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
