import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import { RUN_CHECKOUTS, RUN_GROUPS } from "../../../.storybook/samples/runTools.ts";
import { seedRunTools, type RunToolsState } from "./_lib/runTools.ts";
import { RunTools } from "./RunTools.tsx";

/** Puts Run Tools' own state in before the story draws. */
const seeded =
  (patch: Partial<RunToolsState>): Decorator =>
  (Story) => {
    seedRunTools({ open: true, checkouts: RUN_CHECKOUTS, groups: RUN_GROUPS, error: null, busy: [], ...patch });
    return <div style={{ width: 320, height: 520, display: "flex", flexDirection: "column" }}>{Story()}</div>;
  };

/** The column at the bottom panel's left: the dev servers over what each checkout can run. */
const meta = {
  title: "Run/RunTools",
  component: RunTools,
  decorators: [seeded({})],
} satisfies Meta<typeof RunTools>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Runs on the workspace and on a thread, and the targets beneath with the running ones marked. */
export const Workspace: Story = {};

/** Nothing running yet. */
export const NothingRunning: Story = { decorators: [seeded({ groups: [] })] };

/** The first read is out. */
export const Loading: Story = { decorators: [seeded({ checkouts: null, groups: [] })] };

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
