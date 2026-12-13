// The deck catalog's Display group, as protocol/a2ui-deck-catalog.json fixes
// it: CodeBlock, DiffBlock, Avatar, KeyValue, Timeline, EmptyState, Skeleton
// and Timer. rust/engine/src/mcp_server/plugin_catalog_display.json is the
// guard's copy. None takes a colour, size in pixels or class: each is drawn
// in the app's theme.
import { CommonSchemas, IconApi, WeightSchema } from "@a2ui/web_core/v1_0";
import { z } from "zod";

import { TIMELINE_TONES } from "./display.ts";

/** The most rows a KeyValue list or a Timeline takes as a literal list. */
export const MAX_DISPLAY_ITEMS = 200;
export const MIN_SKELETON_HEIGHT = 24;
export const MAX_SKELETON_HEIGHT = 480;
export const MAX_SKELETON_LINES = 12;

/** Code in a box, coloured by [language] (a file extension such as "ts" or "py"), with a copy button. */
export const CodeBlockApi = {
  name: "CodeBlock",
  schema: z
    .object({
      code: CommonSchemas.DynamicString,
      language: z.string().max(32).optional(),
      title: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A unified diff, its added and removed lines marked. */
export const DiffBlockApi = {
  name: "DiffBlock",
  schema: z
    .object({
      diff: CommonSchemas.DynamicString,
      title: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

const AVATAR_SIZES = ["small", "medium", "large"] as const;

/** A person's or bot's initials in a circle, in a hue fixed by the name. */
export const AvatarApi = {
  name: "Avatar",
  schema: z
    .object({
      name: CommonSchemas.DynamicString,
      size: z.enum(AVATAR_SIZES).optional(),
      showName: z.boolean().optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A literal list of [item]s or a binding to one, so plugin_update_data can move it. */
const itemsOf = <T extends z.ZodTypeAny>(item: T) => z.union([z.array(item).max(MAX_DISPLAY_ITEMS), CommonSchemas.DataBinding]);

/** Labelled values, one a row: `[{label, value}]`. */
export const KeyValueApi = {
  name: "KeyValue",
  schema: z
    .object({
      items: itemsOf(z.object({ label: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) }).strict()),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** Events in order, each `{title, time, body, tone}`, joined by a line. */
export const TimelineApi = {
  name: "Timeline",
  schema: z
    .object({
      items: itemsOf(
        z
          .object({ title: z.string(), time: z.string().optional(), body: z.string().optional(), tone: z.enum(TIMELINE_TONES).optional() })
          .strict(),
      ),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** What a panel shows with nothing in it: an icon, a headline, a line under it and one way out. */
export const EmptyStateApi = {
  name: "EmptyState",
  schema: z
    .object({
      title: CommonSchemas.DynamicString,
      body: CommonSchemas.DynamicString.optional(),
      // The basic Icon's names, without its svgPath form.
      icon: IconApi.schema.shape.name.options[0].optional(),
      action: CommonSchemas.Action.optional(),
      actionLabel: CommonSchemas.DynamicString.optional(),
      /** A second, quieter way out beside the first. */
      secondaryAction: CommonSchemas.Action.optional(),
      secondaryLabel: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** Grey lines or a block standing in for content still loading; still under reduced motion. */
export const SkeletonApi = {
  name: "Skeleton",
  schema: z
    .object({
      /** text: lines; block: one box; list, board, cards: the shape of a list, a board or an insights page, [lines] its rows or columns. */
      variant: z.enum(["text", "block", "list", "board", "cards"]).optional(),
      lines: z.number().int().min(1).max(MAX_SKELETON_LINES).optional(),
      height: z.number().min(MIN_SKELETON_HEIGHT).max(MAX_SKELETON_HEIGHT).optional(),
      label: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A countdown to [target] (an ISO 8601 time); [action] fires once when it reaches zero. */
export const TimerApi = {
  name: "Timer",
  schema: z
    .object({
      target: CommonSchemas.DynamicString,
      label: CommonSchemas.DynamicString.optional(),
      action: CommonSchemas.Action.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};
