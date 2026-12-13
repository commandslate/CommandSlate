import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";

import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { TURNS } from "../../../../.storybook/fixtures/turns.ts";
import type { Turn } from "../_lib/turns.ts";
import { TurnPager } from "./TurnPager.tsx";

/** A pager whose picks move it, as Turn diffs does. */
function Paging(props: { turns: Turn[] }) {
  const [id, setId] = useState(props.turns.at(-1)!.id);
  return <TurnPager turns={props.turns} turn={props.turns.find((t) => t.id === id)!} onPick={setId} />;
}

const meta = {
  title: "TurnDiffs/TurnPager",
  component: TurnPager,
  decorators: [(Story) => <div style={{ maxWidth: 820 }}>{Story()}</div>],
  args: { turns: TURNS, turn: TURNS[1]!, onPick: fn() },
  argTypes: { turn: { control: "select", options: TURNS.map((t) => t.id), mapping: Object.fromEntries(TURNS.map((t) => [t.id, t])) }, turns: { control: false } },
} satisfies Meta<typeof TurnPager>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A turn in the middle: a step back and a step on. Hover the keyboard for the keys. */
export const Middle: Story = {};

/** The first turn: no step back. */
export const First: Story = { args: { turn: TURNS[0]! } };

/** The latest turn, where the panel opens: no step on. */
export const Latest: Story = { args: { turn: TURNS[2]! } };

/** The only turn: neither step. */
export const OnlyTurn: Story = { args: { turns: [TURNS[0]!], turn: TURNS[0]! } };

/** The pick, open: every turn, newest first, with what was asked in it. */
export const PickOpen: Story = { play: clickFirst('[data-action="pick-turn"]') };

/** Steps and picks move it. */
export const Interactive: Story = { render: () => <Paging turns={TURNS} /> };
