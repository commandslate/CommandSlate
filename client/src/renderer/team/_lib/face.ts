// A teammate's face as the app paints it: a lit, glossy body in the
// teammate's colour, its eyes, and a top and cheeks if it has them, on a
// 100 by 100 box. The record holds the face as `TeammateFace.toJson`;
// every dial runs 0 to 1 and rests at 0.5.
import type { Teammate } from "../../../engine/wire.ts";
import type { FaceFrame } from "./facePose.ts";

/** The eight teammate colours, by `hue`. */
export const HUES = ["#8A9DF0", "#4DB5AA", "#D9A443", "#E07A8F", "#AD8AE6", "#5FA8E0", "#5DB37E", "#D98A57"] as const;

export const BODIES = [
  "squircle",
  "circle",
  "sphere",
  "roundedSquare",
  "blob",
  "egg",
  "pebble",
  "capsule",
  "drop",
  "triangle",
  "diamond",
  "gem",
  "octagon",
  "star",
  "heart",
  "ghost",
  "cloud",
] as const;
export const TONES = ["dark", "light", "vivid", "chrome"] as const;
export const EYES = ["dot", "oval", "tallOval", "arc", "square", "visor", "cyclops"] as const;
/** What sits on the head, drawn above the body. */
export const TOPS = ["none", "antenna", "sprout", "ears", "horns", "halo"] as const;
export const CHEEKS = ["none", "blush", "freckles"] as const;
/** What the face holds in a little mitten at its lower right. */
export const PROPS = ["none", "magnifier", "book", "wrench", "telescope", "pencil", "mug"] as const;

export type Body = (typeof BODIES)[number] | "custom";
export type Tone = (typeof TONES)[number];
export type Eyes = (typeof EYES)[number];
export type Top = (typeof TOPS)[number];
export type Cheeks = (typeof CHEEKS)[number];
export type Prop = (typeof PROPS)[number];

/** The dials a slider sets. */
export const GEOMETRY_DIALS = ["eyeSize", "eyeSpacing", "eyeHeight"] as const;
export const PERSONALITY_DIALS = ["fidget", "reaction"] as const;
export type Dial = (typeof GEOMETRY_DIALS)[number] | (typeof PERSONALITY_DIALS)[number];

export type Face = { body: Body; path?: string; tone: Tone; eyes: Eyes; top: Top; cheeks: Cheeks; prop: Prop } & Record<Dial, number>;

export const STANDARD_FACE: Face = {
  body: "squircle",
  tone: "dark",
  eyes: "dot",
  top: "none",
  cheeks: "none",
  prop: "none",
  eyeSize: 0.5,
  eyeSpacing: 0.5,
  eyeHeight: 0.5,
  fidget: 0.5,
  reaction: 0.5,
};

const oneOf = <T extends string>(all: readonly T[], value: unknown, otherwise: T): T => (all.includes(value as T) ? (value as T) : otherwise);

const dial = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5);

/** A record's face, with anything missing or unknown at its standard. */
export function faceOf(raw: Record<string, unknown> | undefined): Face {
  const from = raw ?? {};
  const path = typeof from.path === "string" && from.path ? from.path : undefined;
  return {
    // A shape drawn elsewhere is kept and still shown; without its path it is the standard body.
    body: from.body === "custom" && path ? "custom" : oneOf(BODIES, from.body, STANDARD_FACE.body),
    path,
    tone: oneOf(TONES, from.tone, STANDARD_FACE.tone),
    eyes: oneOf(EYES, from.eyes, STANDARD_FACE.eyes),
    top: oneOf(TOPS, from.top, STANDARD_FACE.top),
    cheeks: oneOf(CHEEKS, from.cheeks, STANDARD_FACE.cheeks),
    prop: oneOf(PROPS, from.prop, STANDARD_FACE.prop),
    eyeSize: dial(from.eyeSize),
    eyeSpacing: dial(from.eyeSpacing),
    eyeHeight: dial(from.eyeHeight),
    fidget: dial(from.fidget),
    reaction: dial(from.reaction),
  };
}

/** What the engine says a teammate is doing (`Teammate.activity`). */
export type Activity = NonNullable<Teammate["activity"]>;

/** The prop each kind of work puts in a teammate's hand. */
const WORK_PROPS: Record<Exclude<Activity, "chilling">, Exclude<Prop, "none">> = {
  browsing: "telescope",
  investigating: "magnifier",
  building: "wrench",
  mockingUp: "pencil",
  proposing: "book",
};

/** What a face holds while doing [activity]: its work's prop; at rest the one it was given, or a mug. */
export function heldProp(face: Face, activity: Activity | undefined): Prop {
  if (!activity) return face.prop;
  if (activity === "chilling") return face.prop === "none" ? "mug" : face.prop;
  return WORK_PROPS[activity];
}

/** The colour for a record's `hue`; one out of range wraps. */
export function hueColour(hue: number): string {
  return HUES[((Math.trunc(hue) % HUES.length) + HUES.length) % HUES.length]!;
}

function mix(from: string, to: string, amount: number): string {
  const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16);
  const parts = [1, 3, 5].map((at) => Math.round(channel(from, at) + (channel(to, at) - channel(from, at)) * amount));
  return `#${parts.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

const INK = "#0B1120";
const PAPER = "#FFFFFF";

/**
 * A face's paint. The body is lit from the upper left: [light] where the
 * light lands, [top] across the face, [bottom] where it turns away, and a
 * gloss of [gloss] opacity on top.
 */
type FaceColours = { light: string; top: string; bottom: string; outline: string; eye: string; gloss: number; cheek: string };

/**
 * A dark face is the colour sunk into ink with gold eyes; a light one the
 * colour washed out with ink eyes; a vivid one the colour itself; a chrome
 * one polished silver with eyes in the colour.
 */
export function faceColours(tone: Tone, hue: number): FaceColours {
  const colour = hueColour(hue);
  switch (tone) {
    case "dark": {
      const top = mix(colour, INK, 0.38);
      return { light: mix(colour, INK, 0.08), top, bottom: mix(colour, INK, 0.76), outline: "rgba(255, 255, 255, 0.18)", eye: "#F2BE4A", gloss: 0.32, cheek: "#FF8FA3" };
    }
    case "light":
      return { light: PAPER, top: mix(colour, PAPER, 0.7), bottom: mix(colour, PAPER, 0.38), outline: "rgba(0, 0, 0, 0.12)", eye: "#18213A", gloss: 0.7, cheek: "#F06A86" };
    case "vivid":
      return { light: mix(colour, PAPER, 0.45), top: colour, bottom: mix(colour, INK, 0.42), outline: "rgba(0, 0, 0, 0.14)", eye: "#141B2E", gloss: 0.55, cheek: "#FFFFFF" };
    case "chrome":
      return { light: PAPER, top: mix("#C9CFDA", colour, 0.12), bottom: mix("#5E6678", colour, 0.18), outline: "rgba(0, 0, 0, 0.18)", eye: mix(colour, PAPER, 0.15), gloss: 0.85, cheek: colour };
  }
}

const BLOB = "M50,2 C78,1 97,20 98,50 C99,80 80,99 50,98 C20,99 2,82 2,54 C1,24 22,3 50,2 Z";
const EGG = "M50,1 C76,1 94,34 94,62 C94,86 75,99 50,99 C25,99 6,86 6,62 C6,34 24,1 50,1 Z";
const PEBBLE = "M48,12 C80,9 99,30 99,58 C99,85 80,97 50,97 C20,97 1,86 1,60 C1,33 17,14 48,12 Z";
const GHOST =
  "M50,2 C77,2 95,21 95,48 V89 Q95,98 87,94 Q80,89 73,95 Q66,100 58,95 Q50,90 42,95 Q34,100 27,95 Q20,89 13,94 Q5,98 5,89 V48 C5,21 23,2 50,2 Z";
const CLOUD =
  "M24,97 C10,97 1,86 3,74 C1,62 8,52 19,50 C15,33 29,21 43,25 C50,8 76,7 82,25 C96,27 101,43 95,55 C102,66 99,87 85,94 C81,97 78,97 74,97 Z";

/** A polygon on [points] with each corner rounded [radius] in. */
function roundedPolygon(points: [number, number][], radius: number): string {
  const at = (i: number) => points[(i + points.length) % points.length]!;
  const toward = ([x, y]: [number, number], [tx, ty]: [number, number]) => {
    const length = Math.hypot(tx - x, ty - y);
    return [x + ((tx - x) * radius) / length, y + ((ty - y) * radius) / length].map((v) => v.toFixed(2)).join(",");
  };
  const corners = points.map((p, i) => `${toward(p, at(i - 1))} Q${p.join(",")} ${toward(p, at(i + 1))}`);
  return `M${corners.join(" L")} Z`;
}

/** A hexagon standing on a flat edge, its sides tapered a little like a cut stone. */
const GEM = roundedPolygon(
  [
    [26, 4],
    [74, 4],
    [99, 44],
    [76, 97],
    [24, 97],
    [1, 44],
  ],
  12,
);

const TRIANGLE = roundedPolygon(
  [
    [50, 3],
    [99, 95],
    [1, 95],
  ],
  16,
);
const DIAMOND = roundedPolygon(
  [
    [50, 1],
    [99, 50],
    [50, 99],
    [1, 50],
  ],
  14,
);
/** A regular polygon of [sides] around the middle, [radius] out, first corner at [start] degrees. */
const ring = (sides: number, radius: (i: number) => number, start: number, cy = 50): [number, number][] =>
  Array.from({ length: sides }, (_, i) => {
    const angle = ((start + (360 / sides) * i) * Math.PI) / 180;
    return [50 + radius(i) * Math.cos(angle), cy + radius(i) * Math.sin(angle)];
  });
const OCTAGON = roundedPolygon(ring(8, () => 53, 22.5), 9);
/** A chubby five-point star: the inner corners sit well out, so the eyes have room. */
const STAR = roundedPolygon(ring(10, (i) => (i % 2 ? 31 : 52), -90, 55), 6);
const HEART = "M50,97 C30,83 2,65 2,37 C2,16 16,4 31,4 C40,4 47,9 50,18 C53,9 60,4 69,4 C84,4 98,16 98,37 C98,65 70,83 50,97 Z";
const CAPSULE = "M50,1 A38,38 0 0 1 88,39 V61 A38,38 0 0 1 50,99 A38,38 0 0 1 12,61 V39 A38,38 0 0 1 50,1 Z";
const DROP = "M50,1 C62,22 93,42 93,65 C93,87 74,99 50,99 C26,99 7,87 7,65 C7,42 38,22 50,1 Z";

/** How far down a body sets its eyes, for one whose top is too narrow to hold them. */
const EYE_DROP: Partial<Record<Body, number>> = { triangle: 13, drop: 10, star: 4, egg: 3 };

/** A superellipse of exponent 5: squarer than a circle, with no flat run. */
function squircle(): string {
  const steps = 96;
  const bend = (value: number) => 50 + 50 * Math.sign(value) * Math.abs(value) ** (2 / 5);
  const points = Array.from({ length: steps }, (_, step) => {
    const angle = (step / steps) * 2 * Math.PI;
    return `${bend(Math.cos(angle)).toFixed(2)},${bend(Math.sin(angle)).toFixed(2)}`;
  });
  return `M${points.join(" L")} Z`;
}

const SQUIRCLE = squircle();
const CIRCLE = "M50,0 A50,50 0 1 1 50,100 A50,50 0 1 1 50,0 Z";
const ROUNDED_SQUARE = "M24,0 H76 A24,24 0 0 1 100,24 V76 A24,24 0 0 1 76,100 H24 A24,24 0 0 1 0,76 V24 A24,24 0 0 1 24,0 Z";

/** The body's outline as an SVG path on the 100 box. */
export function bodyPath(face: Face): string {
  if (face.body === "custom" && face.path) return face.path;
  return { squircle: SQUIRCLE, circle: CIRCLE, roundedSquare: ROUNDED_SQUARE, blob: BLOB, egg: EGG, pebble: PEBBLE, gem: GEM, ghost: GHOST, cloud: CLOUD, sphere: CIRCLE, triangle: TRIANGLE, diamond: DIAMOND, octagon: OCTAGON, star: STAR, heart: HEART, capsule: CAPSULE, drop: DROP, custom: SQUIRCLE }[face.body];
}

/**
 * A top as SVG paths on the body's 100 box, reaching up to y -18: [back]
 * goes behind the body, in the body's paint or, for a thin [stalk], its
 * shadow colour; [front] goes over it in [paint].
 */
type TopShape = { back: { d: string; stalk?: true }[]; front: { d: string; paint: "eye" | "leaf" | "horn" | "halo"; stroke?: number }[] };

const TOP_SHAPES: Record<Exclude<Top, "none">, TopShape> = {
  antenna: { back: [{ d: "M48.2,14 L48.2,-6 A1.8,1.8 0 0 1 51.8,-6 L51.8,14 Z", stalk: true }], front: [{ d: "M50,-17 A7,7 0 1 1 50,-3 A7,7 0 1 1 50,-17 Z", paint: "eye" }] },
  sprout: {
    back: [{ d: "M48.4,14 C48.4,6 49,0 50,-4 L52.2,-4 C51.6,0 51.6,6 51.6,14 Z", stalk: true }],
    front: [
      { d: "M51,-3 C55,-15 70,-19 80,-14 C74,-4 61,1 51,-3 Z", paint: "leaf" },
      { d: "M49,-1 C44,-10 33,-12 26,-8 C31,-1 41,2 49,-1 Z", paint: "leaf" },
    ],
  },
  ears: { back: [{ d: "M10,34 L16,-6 Q18,-14 25,-9 L48,12 Z" }, { d: "M90,34 L84,-6 Q82,-14 75,-9 L52,12 Z" }], front: [] },
  horns: {
    back: [],
    front: [
      { d: "M26,16 C18,8 16,-4 21,-15 C27,-6 34,2 40,8 Z", paint: "horn" },
      { d: "M74,16 C82,8 84,-4 79,-15 C73,-6 66,2 60,8 Z", paint: "horn" },
    ],
  },
  halo: { back: [], front: [{ d: "M28,-10 A22,6 0 1 0 72,-10 A22,6 0 1 0 28,-10 Z", paint: "halo", stroke: 4 }] },
};

export function topShape(face: Face): TopShape | null {
  return face.top === "none" ? null : TOP_SHAPES[face.top];
}

/** Where the cheeks sit: a soft blush under each eye, or three freckles. */
export function cheekSpots(face: Face, frame: FaceFrame): { cx: number; cy: number; rx: number; ry: number }[] {
  if (face.cheeks === "none") return [];
  const r = 7 + 7 * face.eyeSize;
  const dx = 13 + 13 * face.eyeSpacing;
  const cy = Math.min(86, 64 - 26 * face.eyeHeight + (EYE_DROP[face.body] ?? 0) + r * 1.9) + frame.lookY * 3;
  const cx = 50 + frame.lookX * 5;
  const reach = Math.max(dx + r * 0.5, 22);
  return [-1, 1].flatMap((side) => {
    const x = cx + side * reach;
    if (face.cheeks === "blush") return [{ cx: x, cy, rx: 7.5, ry: 4.2 }];
    return [-4.5, 0, 4.5].map((off, i) => ({ cx: x + off, cy: cy + (i === 1 ? -2.2 : 0.8), rx: 1.5, ry: 1.5 }));
  });
}

/**
 * One eye: a filled rounded box, with the oval that bites it into a
 * crescent on a happy squint, or an arc drawn as a stroke.
 */
type EyeShape =
  | { kind: "box"; x: number; y: number; width: number; height: number; radius: number; bite?: { cx: number; cy: number; rx: number; ry: number } }
  | { kind: "arc"; path: string; stroke: number };

/** Both eyes in [frame], left then right. */
export function eyeShapes(face: Face, frame: FaceFrame): EyeShape[] {
  const pose = frame.pose;
  const r = 7 + 7 * face.eyeSize;
  const dx = 13 + 13 * face.eyeSpacing;
  const cy = 64 - 26 * face.eyeHeight + (EYE_DROP[face.body] ?? 0) + frame.lookY * 8;
  const cx = 50 + frame.lookX * 12;
  const lid = Math.min(1, Math.max(0, pose.open));
  const lidded = (x: number, width: number, open: number, radius: number): EyeShape => {
    const line = r * 0.34;
    const height = Math.max(open * lid, line);
    const box = { kind: "box" as const, x: x - width / 2, y: cy - height / 2, width, height, radius: Math.min(radius, width / 2, height / 2) };
    if (pose.squint < 0.01 || height <= line) return box;
    return { ...box, bite: { cx: x, cy: cy + height * (1.15 - 0.6 * pose.squint), rx: width * 0.8, ry: height * 0.6 } };
  };
  const wide = pose.scale * (1 + 0.25 * pose.flat);
  const tall = pose.scale * (1 - 0.6 * pose.flat);
  // One wide band across both eyes, like a visor.
  if (face.eyes === "visor") return [lidded(cx, (2 * dx + 1.6 * r) * wide, 1.2 * r * tall, 0.6 * r)];
  // One big eye in the middle.
  if (face.eyes === "cyclops") return [lidded(cx, 3 * r * wide, 3 * r * tall, 1.5 * r * wide)];
  return [cx - dx, cx + dx].map((x): EyeShape => {
    if (face.eyes === "square") return lidded(x, 1.9 * r * wide, 1.9 * r * tall, 0.35 * r);
    if (face.eyes === "arc") {
      const width = 2.2 * r * pose.scale * (1 + 0.25 * pose.flat);
      const rise = 1.1 * r * pose.scale * (1 - 0.7 * pose.flat) * lid * (0.7 + 0.9 * pose.squint);
      const base = cy + rise / 2;
      return { kind: "arc", path: `M${x - width / 2},${base} Q${x},${base - rise * 1.3} ${x + width / 2},${base}`, stroke: 0.72 * r };
    }
    const [bw, bh] = { dot: [2 * r, 2 * r], oval: [1.7 * r, 2.3 * r], tallOval: [1.25 * r, 3 * r] }[face.eyes as "dot" | "oval" | "tallOval"] as [number, number];
    return lidded(x, bw * wide, bh * tall, Infinity);
  });
}
