import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";

import { FACES } from "../../../../.storybook/samples/sidebar.tsx";
import { BODIES, CHEEKS, EYES, HUES, PROPS, TONES, TOPS } from "../_lib/face.ts";
import { Face } from "./Face.tsx";

const CREW = [
  { body: "squircle", tone: "dark", eyes: "dot", top: "antenna", prop: "telescope" },
  { body: "egg", tone: "vivid", eyes: "oval", top: "sprout", cheeks: "blush", prop: "book" },
  { body: "gem", tone: "chrome", eyes: "visor", prop: "wrench" },
  { body: "ghost", tone: "light", eyes: "tallOval", cheeks: "blush", top: "halo", prop: "mug" },
  { body: "cloud", tone: "light", eyes: "arc", cheeks: "freckles", prop: "pencil" },
  { body: "pebble", tone: "vivid", eyes: "cyclops", top: "horns", prop: "magnifier" },
  { body: "sphere", tone: "dark", eyes: "square", top: "ears", cheeks: "blush" },
  { body: "star", tone: "chrome", eyes: "dot", eyeSize: 0.6 },
];

const STATES = ["idle", "asleep", "working", "needsYou", "newReply", "error"] as const;

const grid = { display: "flex", gap: 16, flexWrap: "wrap", alignItems: "end" } as const;
const caption = { display: "grid", gap: 4, justifyItems: "center", fontSize: 11, color: "var(--cs-text-secondary)" } as const;

/**
 * A teammate's living face. At 18px and up it moves fully (its eyes follow
 * the pointer from across the window), at 14 to 17 it eases pose changes only,
 * smaller it holds still; the system's reduce motion stills every size.
 */
const meta = {
  title: "Team/Face",
  component: Face,
  args: { face: FACES.tile, hue: 0, size: 72, state: "idle", id: "m-sample" },
  argTypes: {
    face: { control: "object" },
    hue: { control: { type: "range", min: 0, max: HUES.length - 1, step: 1 } },
    size: { control: { type: "range", min: 12, max: 160, step: 1 } },
    state: { control: "select", options: STATES },
    id: { control: "text" },
  },
  // Storybook's docgen reader throws on `state`'s indexed-access type
  // (`Teammate["state"]`), so the controls above are the whole list.
  parameters: { docs: { extractArgTypes: () => null } },
} satisfies Meta<typeof Face>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The standard face at the form's size; point at it and its eyes follow. */
export const Default: Story = {};

/** No face record: every part at its standard. */
export const Standard: Story = { args: { face: undefined } };

export const Working: Story = { args: { state: "working", face: FACES.circle, hue: 1 } };

export const NeedsYou: Story = { args: { state: "needsYou", face: FACES.blob, hue: 3 } };

export const Asleep: Story = { args: { state: "asleep" } };

/** A shape drawn elsewhere, kept and shown. */
export const CustomBody: Story = {
  args: { face: { body: "custom", path: "M50 6 L94 50 L50 94 L6 50 Z", tone: "light", eyes: "oval" }, hue: 5 },
};

/** Each presence state. */
export const EveryState: Story = {
  parameters: { controls: { include: ["face", "hue", "size"] } },
  args: { size: 56 },
  render: (args) => (
    <div style={grid}>
      {STATES.map((state) => (
        <div key={state} style={caption}>
          <Face {...args} state={state} id={`m-${state}`} />
          {state}
        </div>
      ))}
    </div>
  ),
};

/** The three motion tiers: still under 14px, pose easing to 17, full from 18. */
export const Sizes: Story = {
  parameters: { controls: { include: ["face", "hue", "state"] } },
  render: (args) => (
    <div style={grid}>
      {[12, 16, 20, 26, 34, 72, 120].map((size) => (
        <div key={size} style={caption}>
          <Face {...args} size={size} id={`m-${size}`} />
          {size}px
        </div>
      ))}
    </div>
  ),
};

/** Every body, shade and eye kind in every colour. */
export const Gallery: Story = {
  parameters: { controls: { include: ["size", "state"] } },
  args: { size: 40 },
  render: (args) => (
    <div style={{ display: "grid", gap: 16 }}>
      {BODIES.flatMap((body) =>
        TONES.map((tone) => (
          <div key={`${body}-${tone}`} style={grid}>
            {HUES.map((_, hue) => (
              <Face key={hue} {...args} face={{ body, tone, eyes: EYES[hue % EYES.length] }} hue={hue} id={`m-${body}-${tone}-${hue}`} />
            ))}
          </div>
        )),
      )}
    </div>
  ),
};

/** A crew of mixed faces: each a different body, shade, eyes, top and cheeks. */
export const Crew: Story = {
  parameters: { controls: { include: ["size", "state"] } },
  args: { size: 88 },
  render: (args) => (
    <div style={grid}>
      {CREW.map((face, hue) => (
        <Face key={hue} {...args} face={face} hue={hue % HUES.length} id={`m-crew-${hue}`} />
      ))}
    </div>
  ),
};

/** Every body, once in each shade. */
export const Shapes: Story = {
  parameters: { controls: { include: ["size", "state"] } },
  args: { size: 64 },
  render: (args) => (
    <div style={grid}>
      {BODIES.map((body, i) => (
        <div key={body} style={caption}>
          <Face {...args} face={{ body, tone: TONES[i % TONES.length], eyes: "dot" }} hue={i % HUES.length} id={`m-shape-${body}`} />
          {body}
        </div>
      ))}
    </div>
  ),
};

/** Every prop, held by a face in each shade. */
export const Props: Story = {
  parameters: { controls: { include: ["size", "state"] } },
  args: { size: 88 },
  render: (args) => (
    <div style={grid}>
      {PROPS.filter((prop) => prop !== "none").map((prop, i) => (
        <div key={prop} style={caption}>
          <Face {...args} face={{ body: BODIES[i * 2]!, tone: TONES[i % TONES.length], eyes: "dot", prop }} hue={i} id={`m-prop-${prop}`} />
          {prop}
        </div>
      ))}
    </div>
  ),
};

const ACTIVITIES = ["browsing", "investigating", "building", "mockingUp", "proposing", "chilling"] as const;

/** One face working through every activity in turn, its prop popping in as the work changes. */
function Busy(props: { size: number; face: Record<string, unknown>; hue: number }) {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setAt((i) => (i + 1) % ACTIVITIES.length), 3000);
    return () => clearInterval(timer);
  }, []);
  const activity = ACTIVITIES[at]!;
  return (
    <div style={caption}>
      <Face face={props.face} hue={props.hue} size={props.size} state={activity === "chilling" ? "idle" : "working"} activity={activity} id="m-busy" />
      {activity}
    </div>
  );
}

/** What a teammate holds for each kind of work, each prop moving; the first face cycles through them. */
export const Activities: Story = {
  parameters: { controls: { include: ["size"] } },
  args: { size: 88 },
  render: (args) => (
    <div style={{ display: "grid", gap: 24 }}>
      <Busy size={args.size * 1.5} face={CREW[0]!} hue={0} />
      <div style={grid}>
        {ACTIVITIES.map((activity, i) => (
          <div key={activity} style={caption}>
            <Face {...args} face={CREW[i + 1]!} hue={i + 1} state={activity === "chilling" ? "idle" : "working"} activity={activity} id={`m-act-${activity}`} />
            {activity}
          </div>
        ))}
      </div>
    </div>
  ),
};

/** Every top and every cheek on the standard face. */
export const TopsAndCheeks: Story = {
  parameters: { controls: { include: ["size", "state", "hue"] } },
  args: { size: 64 },
  render: (args) => (
    <div style={{ display: "grid", gap: 16 }}>
      {CHEEKS.map((cheeks) => (
        <div key={cheeks} style={grid}>
          {TOPS.map((top) => (
            <Face key={top} {...args} face={{ ...FACES.tile, top, cheeks }} id={`m-${top}-${cheeks}`} />
          ))}
        </div>
      ))}
    </div>
  ),
};

/** Several faces spread across the canvas so you can move the pointer and watch them all track it smoothly. */
export const PointerField: Story = {
  parameters: { controls: { include: ["state"] }, layout: "fullscreen" },
  render: (args) => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(4, minmax(120px, 1fr))",
        gap: 64,
        padding: 48,
        placeItems: "center",
        minHeight: 420,
      }}
    >
      {CREW.map((face, i) => {
        const size = [30, 42, 72, 112][i % 4]!;
        return (
          <div key={i} style={caption}>
            <Face {...args} face={face} hue={i % HUES.length} size={size} id={`m-track-${i}`} />
            {size}px
          </div>
        );
      })}
    </div>
  ),
};

export const BothThemes: Story = { ...EveryState, parameters: { ...EveryState.parameters, layout: "fullscreen" }, globals: { theme: "side-by-side" } };
