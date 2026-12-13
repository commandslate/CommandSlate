import type { Meta, StoryObj } from "@storybook/react-vite";

import { RUN_CHECKOUTS, RUN_GROUPS } from "../../../../.storybook/samples/runTools.ts";
import { RunTargets } from "./RunTargets.tsx";

/**
 * What each checkout can run: the repos' main checkouts, then a thread's
 * worktree. Run starts a project's default action, the menu any of them; a
 * checkout with nothing to run is folded.
 */
const meta = {
  title: "Run/RunTargets",
  component: RunTargets,
  decorators: [(Story) => <div style={{ width: 300 }}>{Story()}</div>],
  args: { checkouts: RUN_CHECKOUTS, groups: [], busy: [] },
} satisfies Meta<typeof RunTargets>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing running: each project has its Run. */
export const Idle: Story = {};

/** The web app's dev server is going in its main checkout and in the thread's worktree: Running, with Stop. */
export const Running: Story = { args: { groups: RUN_GROUPS } };

/** The API's Run was pressed and the start is out. */
export const Starting: Story = { args: { busy: [`${RUN_CHECKOUTS[1]!.path}\ndotnet\nAcme.Api:run`] } };

/** Before the first answer. */
export const Loading: Story = { args: { checkouts: null } };

/** No repo has anything runnable. */
export const Empty: Story = { args: { checkouts: [{ path: "/Users/sample/repos/acme-docs", repo: "acme-docs", targets: [] }] } };

/** The engine could not read them. */
export const Failed: Story = { args: { error: "no workspace at /Users/sample/.commandslate/workspaces/gone" } };

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
