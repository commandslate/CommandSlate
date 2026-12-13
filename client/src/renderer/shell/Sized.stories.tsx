import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";

import { Sized } from "./Sized.tsx";

/** A stand-in panel, so the box Sized gives it can be seen. */
const Fill = (props: { children: ReactNode }) => (
  <div style={{ display: "grid", placeItems: "center", background: "var(--cs-surface)", border: "1px dashed var(--cs-border)", borderRadius: "var(--cs-radius-sm)", color: "var(--cs-text-secondary)" }}>
    {props.children}
  </div>
);

/** A row like the window's: the centre takes the slack, Sized holds its width beside it. */
const Row = (props: { children: ReactNode; column?: boolean }) => (
  <div style={{ display: "flex", flexDirection: props.column ? "column" : "row", gap: 8, height: 260, width: "100%" }}>
    <div style={{ flex: 1, display: "flex", minWidth: 120 }}>
      <Fill>Centre</Fill>
    </div>
    {props.children}
  </div>
);

const meta = {
  title: "Shell/Sized",
  component: Sized,
  args: { width: 280, children: <Fill>Sized</Fill> },
  argTypes: {
    width: { control: { type: "range", min: 120, max: 600, step: 10 } },
    height: { control: { type: "range", min: 60, max: 240, step: 10 } },
    fill: { control: "boolean" },
    children: { control: false },
  },
  render: (args) => (
    <Row>
      <Sized {...args} />
    </Row>
  ),
} satisfies Meta<typeof Sized>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A width the splitter beside it set, as the deck has. */
export const Width: Story = {};

/** A height, as the terminal panel has under the centre. */
export const Height: Story = {
  args: { width: undefined, height: 120 },
  render: (args) => (
    <Row column>
      <Sized {...args} />
    </Row>
  ),
};

/** `fill` takes all the room there is, as a maximised deck does; the width is ignored. */
export const Fill_: Story = { name: "Fill", args: { fill: true, width: undefined } };

/** Wider than the row: it gives way before the centre's minimum does. */
export const Overflowing: Story = { args: { width: 2000 } };
