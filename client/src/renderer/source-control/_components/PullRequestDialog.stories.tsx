import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { clickInPage } from "../../../../.storybook/fixtures/play.ts";
import { mocked, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import { threadStore } from "../../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT, gitOutput, PLAN_OPEN_MR, PLAN_OPEN_PR } from "../../../../.storybook/samples/git.ts";
import type { PullRequestTextReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { PullRequestDialog } from "./PullRequestDialog.tsx";

/** What the workspace's Create PR prompt wrote for the branch. */
const WRITTEN: PullRequestTextReply = {
  type: "pullRequestText",
  title: "Rate limit the public API per token",
  body: "## Why\nSigned-in users hit the shared limit and got 429s.\n\n## What\n- A token bucket per API token\n- Limits read from `config/limits.ts`\n\n## Checked\nThe bucket tests and a load run against staging.",
};

/** A second write, for Rewrite. */
const REWRITTEN: PullRequestTextReply = { ...WRITTEN, title: "Give each API token its own rate limit", body: "## Why\nOne shared limit throttled every signed-in user at once.\n\n## What\nA bucket per token, sized from config." };

/** The remote's branches, newest first, and its default, as the target picker reads them. */
const remoteBranches: AskHandler<"gitRead"> = ({ args }) =>
  args[0] === "symbolic-ref"
    ? gitOutput("origin/main\n")
    : gitOutput(["origin/HEAD", "origin/release/2.4", "origin/feature/rate-limits", "origin/main", "origin/develop"].join("\n"));

/** The plan into release/2.4: one commit, its own draft. */
const INTO_RELEASE = {
  ...PLAN_OPEN_PR,
  target: "release/2.4",
  draft: { title: "Rate limits for 2.4", body: "Backports the per-key buckets.", commits: ["feat(limits): per-key token buckets"], pushes: true },
};

const titleOf = (canvas: HTMLElement) => canvas.ownerDocument.querySelector<HTMLInputElement>('[data-field="pr-title"]');

/** Waits for the written title to be filled in. */
const filledWith = (text: PullRequestTextReply) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await waitFor(() => expect(titleOf(canvasElement)).toHaveValue(text.title), { timeout: 3000 });
};

const meta = {
  title: "Source Control/PullRequestDialog",
  component: PullRequestDialog,
  args: { dir: API_CHECKOUT.path, plan: PLAN_OPEN_PR, onClose: fn() },
  argTypes: { plan: { control: "object", description: "The ship plan: the branch, its target, the host, and the draft title, body and commits." } },
  parameters: { layout: "fullscreen", ...mocked({ store: threadStore(), bridge: { ask: { writePullRequestText: () => WRITTEN, gitRead: remoteBranches } } }) },
} satisfies Meta<typeof PullRequestDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A pull request on GitHub: the draft from the commits, then the written title and description over it; opening it pushes first. */
export const PullRequest: Story = { play: filledWith(WRITTEN) };

/** On GitLab it is a merge request. */
export const MergeRequest: Story = { args: { plan: PLAN_OPEN_MR }, play: filledWith(WRITTEN) };

/** Pushed already, so nothing is pushed first. */
export const AlreadyPushed: Story = { args: { plan: { ...PLAN_OPEN_PR, draft: { ...PLAN_OPEN_PR.draft!, pushes: false } } }, play: filledWith(WRITTEN) };

/** The text is still being written: the draft from the commits shows meanwhile, under "Writing…". */
export const Writing: Story = { parameters: mocked({ bridge: { ask: { writePullRequestText: () => undefined } } }) };

/** No draft to start from and the writing not back yet: the title is empty and Open waits on one. */
export const NoDraft: Story = {
  args: { plan: { ...PLAN_OPEN_PR, draft: { title: "", body: "", commits: [], pushes: true } } },
  parameters: mocked({ bridge: { ask: { writePullRequestText: () => undefined } } }),
};

/** The call failed or took too long: the draft stays, and the note says Rewrite tries again. */
export const WriteFailed: Story = {
  parameters: mocked({ bridge: { ask: { writePullRequestText: () => ({ type: "pullRequestText", failure: "failed" }) } } }),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement.ownerDocument.body).findByText(l10n.prWriteFailed)).toBeVisible();
  },
};

/** No Claude Code or Codex is set up to write it: the draft stays, and the note says so. */
export const NoHarness: Story = {
  parameters: mocked({ bridge: { ask: { writePullRequestText: () => ({ type: "pullRequestText", failure: "noHarness" }) } } }),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement.ownerDocument.body).findByText(l10n.prWriteNoHarness)).toBeVisible();
  },
};

/** Lets [SetAside]'s play hand back the written text once it has typed. */
let answer: ((reply: PullRequestTextReply) => void) | null = null;

/** The operator typed before the text came back: their words stay, and the note says the written version was set aside. */
export const SetAside: Story = {
  parameters: mocked({ bridge: { ask: { writePullRequestText: () => new Promise<PullRequestTextReply>((resolve) => (answer = resolve)) } } }),
  beforeEach: () => {
    answer = null;
  },
  play: async ({ canvasElement, userEvent: user }) => {
    const body = within(canvasElement.ownerDocument.body);
    await body.findByText(l10n.prWriting);
    const title = titleOf(canvasElement)!;
    await user.clear(title);
    await user.type(title, "Per-token rate limits");
    await waitFor(() => expect(answer).not.toBeNull());
    answer!(WRITTEN);
    await expect(await body.findByText(l10n.prWriteSetAside)).toBeVisible();
    await expect(title).toHaveValue("Per-token rate limits");
  },
};

/** How many times [Rewritten] has been written. */
let writes = 0;

/** Rewrite asks again and replaces the fields, typed words included. */
export const Rewritten: Story = {
  parameters: mocked({ bridge: { ask: { writePullRequestText: () => (writes++ === 0 ? WRITTEN : REWRITTEN) } } }),
  beforeEach: () => {
    writes = 0;
  },
  play: async (context) => {
    await filledWith(WRITTEN)(context);
    await userEvent.type(titleOf(context.canvasElement)!, " (draft)");
    await clickInPage('[data-action="pr-rewrite"]')(context);
    await filledWith(REWRITTEN)(context);
  },
};

/** The target picker: the remote's branches, the default first and marked, the branch itself left out. */
export const TargetPicker: Story = {
  play: async (context) => {
    await clickInPage('[data-action="pr-target"]')(context);
    const panel = within(await within(context.canvasElement.ownerDocument.body).findByText("release/2.4").then((el) => el.closest('[data-panel="pr-targets"]') as HTMLElement));
    await expect(panel.getByText(l10n.prTargetDefault)).toBeVisible();
    await expect(panel.queryByText("feature/rate-limits")).toBeNull();
  },
};

/** Another target replans: its commits and draft replace the fields, then the text is written for it. */
export const Retargeted: Story = {
  parameters: mocked({ bridge: { ask: { shipPlan: () => INTO_RELEASE, writePullRequestText: ({ target }) => (target === "main" ? WRITTEN : { ...WRITTEN, title: "Rate limits for 2.4, per token" }) } } }),
  play: async (context) => {
    await filledWith(WRITTEN)(context);
    await clickInPage('[data-action="pr-target"]')(context);
    await userEvent.click(await within(context.canvasElement.ownerDocument.body).findByText("release/2.4"));
    await waitFor(() => expect(titleOf(context.canvasElement)).toHaveValue("Rate limits for 2.4, per token"), { timeout: 3000 });
  },
};

/** A target that already has everything: the dialog stays on it, says so, and Open waits. */
export const NothingToPropose: Story = {
  parameters: mocked({ bridge: { ask: { shipPlan: () => ({ ...PLAN_OPEN_PR, target: "develop", draft: undefined, primary: { kind: "upToDate", enabled: false } }) } } }),
  play: async (context) => {
    await filledWith(WRITTEN)(context);
    await clickInPage('[data-action="pr-target"]')(context);
    await userEvent.click(await within(context.canvasElement.ownerDocument.body).findByText("develop"));
    await expect(await within(context.canvasElement.ownerDocument.body).findByText(l10n.prNothingToPropose("feature/rate-limits", "develop"))).toBeVisible();
  },
};

/** The host said no: the dialog stays and says why. */
export const Refused: Story = {
  parameters: mocked({ bridge: { ask: { ship: () => ({ type: "shipped", ok: false, message: "a pull request for branch \"feature/rate-limits\" into branch \"main\" already exists" }) } } }),
  play: async (context) => {
    await filledWith(WRITTEN)(context);
    await clickInPage('[data-action="open-pr"]')(context);
  },
};
