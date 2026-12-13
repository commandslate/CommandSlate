// What a face does in each presence state: a
// resting pose per state, the motion layered on it, and the size tiers that
// decide how much of it runs. `FaceAnimator` eases the drawn pose towards the
// state's, so a change of state never jumps. Pure: time comes in as seconds.
import type { Teammate } from "../../../engine/wire.ts";
import type { Face } from "./face.ts";

export type PresenceState = Teammate["state"];

/** full: pose changes, state motion and eyes that follow the pointer. reduced: pose changes only. still: one pose, no clock. */
type FaceMotion = "full" | "reduced" | "still";

/** 18px and up move fully, 14 to 17 ease pose changes only, smaller ones hold still; [reduceMotion] stills every size. */
export function faceMotionFor(size: number, reduceMotion: boolean): FaceMotion {
  if (reduceMotion) return "still";
  if (size >= 18) return "full";
  if (size >= 14) return "reduced";
  return "still";
}

/** One frame of a face before motion. Every field lerps, motion amplitudes included. */
type FacePose = {
  open: number;
  scale: number;
  lookX: number;
  lookY: number;
  squint: number;
  flat: number;
  tilt: number;
  drift: number;
  scan: number;
  bob: number;
  hop: number;
  wobble: number;
};

const REST: FacePose = { open: 1, scale: 1, lookX: 0, lookY: 0, squint: 0, flat: 0, tilt: 0, drift: 0, scan: 0, bob: 0, hop: 0, wobble: 0 };
const pose = (p: Partial<FacePose>): FacePose => ({ ...REST, ...p });

function lerpPose(a: FacePose, b: FacePose, t: number): FacePose {
  const out = { ...a };
  for (const key of Object.keys(REST) as (keyof FacePose)[]) out[key] = a[key] + (b[key] - a[key]) * t;
  return out;
}

const IDLE = pose({ drift: 1 });
const WORKING = pose({ open: 0.82, lookY: 0.35, scan: 1, bob: 1 });
const NEEDS_YOU = pose({ hop: 1 });
const REPLY_GLANCE = pose({ squint: 1, lookX: 0.35, lookY: -0.2 });
const ERROR_DIZZY = pose({ open: 0.7, flat: 0.65, tilt: -0.06, wobble: 1 });
const ERROR_STILL = pose({ open: 0.7, flat: 0.65, tilt: -0.06 });
const ASLEEP = pose({ open: 0, lookY: 0.3 });

/** How long a new reply's happy squint shows, and an error's wobble lasts. */
const REPLY_GLANCE_SECONDS = 0.9;
const ERROR_WOBBLE_SECONDS = 1.6;

/** The pose [state] aims for [since] seconds after it began: a new reply glances then settles, an error wobbles then holds still. */
function targetPoseFor(state: PresenceState, since: number): FacePose {
  switch (state) {
    case "working":
      return WORKING;
    case "needsYou":
      return NEEDS_YOU;
    case "newReply":
      return since < REPLY_GLANCE_SECONDS ? REPLY_GLANCE : IDLE;
    case "error":
      return since < ERROR_WOBBLE_SECONDS ? ERROR_DIZZY : ERROR_STILL;
    case "asleep":
      return ASLEEP;
    default:
      return IDLE;
  }
}

/** The one pose a still face holds for [state]: its most telling moment, without its motion. */
function stillPoseFor(state: PresenceState): FacePose {
  switch (state) {
    case "working":
      return pose({ open: 0.82, lookY: 0.35 });
    case "needsYou":
      return REST;
    case "newReply":
      return pose({ squint: 1 });
    case "error":
      return ERROR_STILL;
    case "asleep":
      return ASLEEP;
    default:
      return REST;
  }
}

/** Where everything is drawn in one frame: the eased pose with motion applied. */
export type FaceFrame = { pose: FacePose; lookX: number; lookY: number; lift: number; turn: number };

export function stillFrame(state: PresenceState): FaceFrame {
  const p = stillPoseFor(state);
  return { pose: p, lookX: p.lookX, lookY: p.lookY, lift: 0, turn: p.tilt };
}

/** Whether [a] would draw the same as [b] to the eye: a face repaints only when it would not. */
export function looksLike(a: FaceFrame, b: FaceFrame): boolean {
  const near = (x: number, y: number, tol: number) => Math.abs(x - y) < tol;
  return (
    near(a.lookX, b.lookX, 0.01) &&
    near(a.lookY, b.lookY, 0.01) &&
    near(a.lift, b.lift, 0.0015) &&
    near(a.turn, b.turn, 0.003) &&
    near(a.pose.open, b.pose.open, 0.01) &&
    near(a.pose.scale, b.pose.scale, 0.005) &&
    near(a.pose.squint, b.pose.squint, 0.01) &&
    near(a.pose.flat, b.pose.flat, 0.01)
  );
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A hash in 32-bit steps: a spread 0..1 for [n], stable from frame to frame. */
function hash(n: number): number {
  let x = Math.imul((n ^ 0x5bd1e995) | 0, 0x27d4eb2d);
  x = (x ^ (x >> 15)) & 0x7fffffff;
  return (x % 10007) / 10007;
}

/**
 * Where a face of [size] pixels should look when the pointer is ([dx], [dy])
 * pixels from its centre, or null once past its tracking radius.
 * Strength rises smoothly from 0 at the centre to 1 at 1.5× the face size,
 * holds until the outer band, and fades smoothly to 0 at the radius edge.
 */
export function pointerLook(dx: number, dy: number, size: number): { x: number; y: number } | null {
  const radius = Math.max(300, size * 8);
  const dist = Math.hypot(dx, dy);
  if (dist >= radius) return null;
  if (dist < 1e-6) return { x: 0, y: 0 };
  const fullReach = Math.max(size * 1.5, 1);
  const rise = smooth(clamp(dist / fullReach, 0, 1));
  const fadeStart = Math.max(fullReach, radius * 0.55);
  const fade = dist <= fadeStart ? 1 : 1 - smooth(clamp((dist - fadeStart) / (radius - fadeStart), 0, 1));
  const strength = rise * fade;
  return { x: (dx / dist) * strength, y: (dy / dist) * strength };
}

/** A teammate id as a face's seed, so faces on one screen do not move in step. */
export function faceSeed(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0;
  return h & 0x3fffffff;
}

/** One face's moving state. Call [frameAt] with the shared clock's seconds. */
export class FaceAnimator {
  face: Face;
  readonly seed: number;
  /** Where the pointer draws the eyes, -1..1 each way, or null. */
  pointer: { x: number; y: number } | null = null;
  private state: PresenceState | null = null;
  private stateAt = 0;
  private pose: FacePose | null = null;
  private last: number | null = null;
  private lookX = 0;
  private lookY = 0;

  constructor(face: Face, seed: number) {
    this.face = face;
    this.seed = seed;
  }

  setState(state: PresenceState, now: number) {
    if (state === this.state) return;
    this.state = state;
    this.stateAt = now;
  }

  /** Seconds for most of a pose change: slow 0.6 to quick 0.12. */
  private get tau() {
    return 0.6 - 0.48 * this.face.reaction;
  }

  frameAt(now: number, motion: FaceMotion): FaceFrame {
    const state = this.state ?? "idle";
    if (motion === "still") return stillFrame(state);
    const target = targetPoseFor(state, now - this.stateAt);
    // A paused clock resumes without a lurch: the gap counts as one frame.
    const dt = this.last === null ? 0 : clamp(now - this.last, 0, 0.1);
    this.last = now;
    const k = 1 - Math.exp(-dt / this.tau);
    const p = this.pose === null ? target : lerpPose(this.pose, target, k);
    this.pose = p;
    if (motion === "reduced") return { pose: p, lookX: p.lookX, lookY: p.lookY, lift: 0, turn: p.tilt };

    const seed = this.seed;
    const face = this.face;
    const s = ((seed % 997) / 997) * Math.PI * 2;
    let lookX = p.lookX;
    let lookY = p.lookY;
    // Idle: glances to a spot, a hold, the next spot; more often and further the more it fidgets.
    if (p.drift > 0) {
      const every = 3.6 - 2.2 * face.fidget;
      const reach = 0.6 + 0.4 * face.fidget;
      const at = Math.floor((now + ((seed % 53) / 53) * every) / every);
      const ahead = hash(at * 7 + seed) < 0.3;
      const gx = ahead ? 0 : (hash(at * 13 + seed) * 2 - 1) * reach;
      const gy = ahead ? 0 : (hash(at * 17 + seed) * 2 - 1) * reach * 0.6;
      lookX += p.drift * gx;
      lookY += p.drift * gy;
    }
    // Reading: a left-to-right sweep with a quick return, line by line.
    if (p.scan > 0) {
      const u = now * 0.55 + s;
      const f = u - Math.floor(u);
      const sweep = f < 0.8 ? smooth(f / 0.8) : 1 - smooth((f - 0.8) / 0.2);
      const line = (Math.floor(u) % 3) / 2;
      lookX += p.scan * (-0.6 + 1.2 * sweep);
      lookY += p.scan * (line * 0.25 - 0.1);
    }
    // Dizzy: the eyes circle.
    if (p.wobble > 0) {
      lookX += p.wobble * 0.45 * Math.cos(now * 9.5);
      lookY += p.wobble * 0.45 * Math.sin(now * 9.5);
    }
    // The pointer wins over every motion while it is on the face.
    const gk = 1 - Math.exp(-dt / 0.08);
    const aim = this.pointer ?? { x: lookX, y: lookY };
    this.lookX += (aim.x - this.lookX) * gk;
    this.lookY += (aim.y - this.lookY) * gk;
    let lift = p.bob * 0.035 * Math.sin(now * Math.PI * 2 * 0.9 + s);
    if (p.hop > 0) {
      const u = (now + s) / 1.5;
      const f = (u - Math.floor(u)) * 1.5;
      if (f < 0.34) lift += p.hop * 0.07 * Math.sin((Math.PI * f) / 0.34);
    }
    const turn = p.tilt + p.wobble * 0.12 * Math.sin(now * Math.PI * 2 * 2.1);
    return { pose: p, lookX: clamp(this.lookX, -1, 1), lookY: clamp(this.lookY, -1, 1), lift, turn };
  }
}
