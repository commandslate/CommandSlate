// The Canvas component's API and the window's side of its message bridge.
// A Canvas draws a plugin's own HTML and scripts in a sandboxed frame
// (canvasFrame.ts builds the document, shared/canvas.ts holds its policy).
// What the frame posts is only ever a request: each is read here, held to
// its shape, its size and its rate, and only then written to the data model
// (a `data` event) or raised as one of the actions the plugin declared (an
// `action` event). Anything else is dropped.
import { CommonSchemas, WeightSchema } from "@a2ui/web_core/v1_0";
import { z } from "zod";

import {
  CANVAS_ACTION_GAP_MS,
  CANVAS_SET_BURST,
  CANVAS_SETS_PER_SECOND,
  encodedBytes,
  isPlainJson,
  MAX_CANVAS_ACTION_NAME,
  MAX_CANVAS_ACTIONS,
  MAX_CANVAS_HTML_LENGTH,
  MAX_CANVAS_HEIGHT,
  MAX_CANVAS_MESSAGE_BYTES,
  MIN_CANVAS_HEIGHT,
} from "./limits.ts";

/** The type every message across the bridge carries, both ways. */
export const CANVAS_MESSAGE = "cs-canvas";

/** An action name a Canvas may declare: a letter, then letters, digits, `_`, `-` or `.`. */
export const CANVAS_ACTION_NAME = new RegExp(`^[A-Za-z][A-Za-z0-9_.-]{0,${MAX_CANVAS_ACTION_NAME - 1}}$`);

/**
 * A plugin's own HTML (inline styles and scripts) drawn in a sandboxed frame
 * with no origin and no network. [value] is where the frame's
 * `canvas.set(v)` writes; [send] is what the frame is sent, at first and on
 * every change; [actions] are the names the frame may raise with
 * `canvas.action(name, context)`.
 */
export const CanvasApi = {
  name: "Canvas",
  schema: z
    .object({
      html: z.string().min(1).max(MAX_CANVAS_HTML_LENGTH),
      title: CommonSchemas.DynamicString.optional(),
      height: z.number().min(MIN_CANVAS_HEIGHT).max(MAX_CANVAS_HEIGHT).optional(),
      value: CommonSchemas.DataBinding.optional(),
      send: CommonSchemas.DataBinding.optional(),
      actions: z.array(z.string().regex(CANVAS_ACTION_NAME)).max(MAX_CANVAS_ACTIONS).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** What the frame asked for, read and held to the limits; or why it was dropped. */
export type CanvasRequest =
  | { kind: "ready" }
  | { kind: "set"; value: unknown }
  | { kind: "action"; name: string; context: Record<string, unknown> }
  | { kind: "refused"; reason: CanvasRefusal };

export type CanvasRefusal = "source" | "shape" | "size" | "json" | "name" | "activation" | "rate" | "noValue";

/** What a request is read against: where it came from and what the Canvas allows. */
export type CanvasReading = {
  /** Whether the message came from this Canvas's own frame (`event.source` is its window). */
  fromFrame: boolean;
  /** The action names the Canvas declares. */
  actions: readonly string[];
  /** Whether the Canvas has a value for `set` to write. */
  hasValue: boolean;
  /** Whether the operator has just pressed, clicked or typed (`navigator.userActivation.isActive`). */
  userActive: boolean;
};

const record = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const hasOnly = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));

/**
 * Reads one message a Canvas heard. A message from anywhere but its own
 * frame, of another type, with a key it does not know, over
 * MAX_CANVAS_MESSAGE_BYTES, or not plain JSON is refused; so is a `set` with
 * no value to write, and an action not declared or not raised from the
 * operator's own press. Rates are the caller's ([CanvasRate]).
 */
export function readCanvasMessage(data: unknown, reading: CanvasReading): CanvasRequest {
  const refused = (reason: CanvasRefusal): CanvasRequest => ({ kind: "refused", reason });
  if (!reading.fromFrame) return refused("source");
  const m = record(data);
  if (!m || m.type !== CANVAS_MESSAGE || typeof m.kind !== "string") return refused("shape");
  if (!isPlainJson(m)) return refused("json");
  if (encodedBytes(m) > MAX_CANVAS_MESSAGE_BYTES) return refused("size");
  switch (m.kind) {
    case "ready":
      return hasOnly(m, ["type", "kind"]) ? { kind: "ready" } : refused("shape");
    case "set":
      if (!hasOnly(m, ["type", "kind", "value"]) || !("value" in m)) return refused("shape");
      return reading.hasValue ? { kind: "set", value: m.value } : refused("noValue");
    case "action": {
      if (!hasOnly(m, ["type", "kind", "name", "context"]) || typeof m.name !== "string") return refused("shape");
      const context = m.context === undefined ? {} : record(m.context);
      if (!context) return refused("shape");
      if (!reading.actions.includes(m.name)) return refused("name");
      if (!reading.userActive) return refused("activation");
      return { kind: "action", name: m.name, context };
    }
    default:
      return refused("shape");
  }
}

/**
 * One Canvas's rates: value writes from a bucket of CANVAS_SET_BURST that
 * refills at CANVAS_SETS_PER_SECOND, and actions at most one per
 * CANVAS_ACTION_GAP_MS. [now] is the clock, in milliseconds.
 */
export class CanvasRate {
  private tokens = CANVAS_SET_BURST;
  private filled: number;
  private lastAction = -Infinity;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.filled = now();
  }

  /** Whether [request] may go now; spends from its allowance when it may. */
  allows(request: CanvasRequest): boolean {
    const t = this.now();
    if (request.kind === "set") {
      this.tokens = Math.min(CANVAS_SET_BURST, this.tokens + ((t - this.filled) / 1000) * CANVAS_SETS_PER_SECOND);
      this.filled = t;
      if (this.tokens < 1) return false;
      this.tokens -= 1;
      return true;
    }
    if (request.kind === "action") {
      if (t - this.lastAction < CANVAS_ACTION_GAP_MS) return false;
      this.lastAction = t;
    }
    return true;
  }
}

/** What the window posts into the frame: the theme's variables, or what the plugin sends. */
export type CanvasPost =
  | { type: typeof CANVAS_MESSAGE; kind: "theme"; vars: Record<string, string>; dark: boolean; reducedMotion: boolean }
  | { type: typeof CANVAS_MESSAGE; kind: "message"; data: unknown };

/** [data] as the message the frame is sent, or null when it is not plain JSON (a value the plugin sends is JSON already). */
export function sendPost(data: unknown): CanvasPost | null {
  return isPlainJson(data ?? null) ? { type: CANVAS_MESSAGE, kind: "message", data: data ?? null } : null;
}
