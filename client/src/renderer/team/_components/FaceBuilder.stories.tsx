import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";

import { FACES } from "../../../../.storybook/samples/sidebar.tsx";
import { faceOf, STANDARD_FACE, type Face as FaceSpec } from "../_lib/face.ts";
import { Face } from "./Face.tsx";
import { FaceBuilder } from "./FaceBuilder.tsx";

/** At the teammate form's width. */
const inForm: Decorator = (Story) => (
  <div style={{ width: 560 }}>
    <Story />
  </div>
);

/** Holds the face as the form does, and draws it large above the builder. */
function Live(props: { face: FaceSpec; hue: number; onChange: (face: FaceSpec) => void }) {
  const [face, setFace] = useState(props.face);
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <Face face={face} hue={props.hue} size={72} id="m-builder" />
      <FaceBuilder face={face} hue={props.hue} onChange={(next) => (setFace(next), props.onChange(next))} />
    </div>
  );
}

/** The body, its shade and the eyes as choices, then a dial for each measure and trait. Every change shows under Actions. */
const meta = {
  title: "Team/FaceBuilder",
  component: FaceBuilder,
  decorators: [inForm],
  args: { face: STANDARD_FACE, hue: 0, onChange: fn() },
  argTypes: { hue: { control: { type: "range", min: 0, max: 7, step: 1 } }, face: { control: "object" } },
} satisfies Meta<typeof FaceBuilder>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Controlled from Controls: a pick shows under Actions and the face stays as set. */
export const Default: Story = {};

/** Picks stick, and the face above follows them. */
export const Interactive: Story = { render: (args) => <Live {...args} /> };

/** A light face with oval eyes, in the second colour. */
export const LightOval: Story = { args: { face: faceOf(FACES.circle), hue: 1 }, render: (args) => <Live {...args} /> };

/** Every dial at an end. */
export const DialsAtTheirEnds: Story = {
  args: { face: { ...faceOf(FACES.square), eyeSize: 1, eyeSpacing: 0, eyeHeight: 1, fidget: 1, reaction: 0 }, hue: 6 },
  render: (args) => <Live {...args} />,
};

export const BothThemes: Story = { ...Interactive, parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
