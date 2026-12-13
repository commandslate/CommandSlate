// The deck catalog's interactive containers, as protocol/a2ui-deck-catalog.json
// fixes them: Accordion, Menu, Popover, Tooltip, Stepper, Splitter and
// Hotkey. Each holds the plugin to what our own controls draw; none takes a
// colour, size or class. rust/engine/src/mcp_server/plugin_catalog_containers.json
// is the guard's copy.
import { CommonSchemas, WeightSchema } from "@a2ui/web_core/v1_0";
import { z } from "zod";

import { HOTKEY_PATTERN } from "./containers.ts";

/** The most sections, rows or steps one container holds. */
export const MAX_ACCORDION_ITEMS = 50;
export const MAX_MENU_ITEMS = 30;
export const MAX_STEPS = 12;
export const MIN_SPLIT_HEIGHT = 120;
export const MAX_SPLIT_HEIGHT = 640;

const VARIANTS = ["default", "primary", "borderless"] as const;

/** Sections that fold open under their titles; one at a time unless [multiple]. */
export const AccordionApi = {
  name: "Accordion",
  schema: z
    .object({
      items: z
        .array(z.object({ title: CommonSchemas.DynamicString, child: CommonSchemas.Child, open: z.boolean().optional() }).strict())
        .min(1)
        .max(MAX_ACCORDION_ITEMS),
      multiple: z.boolean().optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A button that opens a menu of actions, each sent as a Button's is. */
export const MenuApi = {
  name: "Menu",
  schema: z
    .object({
      label: CommonSchemas.DynamicString,
      items: z
        .array(z.object({ label: CommonSchemas.DynamicString, action: CommonSchemas.Action, danger: z.boolean().optional() }).strict())
        .min(1)
        .max(MAX_MENU_ITEMS),
      variant: z.enum(VARIANTS).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A button that opens a panel of other components beside it. */
export const PopoverApi = {
  name: "Popover",
  schema: z
    .object({
      label: CommonSchemas.DynamicString,
      content: CommonSchemas.Child,
      variant: z.enum(VARIANTS).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** Its child, with the app's own tooltip on pointing at it or focusing it. */
export const TooltipApi = {
  name: "Tooltip",
  schema: z
    .object({
      text: CommonSchemas.DynamicString,
      child: CommonSchemas.Child,
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/**
 * Steps shown one at a time with Back and Next; the step on screen (from 0)
 * is written through [value]. The last step's Finish fires [action].
 */
export const StepperApi = {
  name: "Stepper",
  schema: z
    .object({
      steps: z
        .array(z.object({ title: CommonSchemas.DynamicString, child: CommonSchemas.Child }).strict())
        .min(1)
        .max(MAX_STEPS),
      value: CommonSchemas.DataBinding,
      action: CommonSchemas.Action.optional(),
      finishLabel: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/**
 * Two panes with a seam between them that a drag or the arrow keys move.
 * [value] is the first pane's share, 0.1 to 0.9, written back when bound.
 */
export const SplitterApi = {
  name: "Splitter",
  schema: z
    .object({
      first: CommonSchemas.Child,
      second: CommonSchemas.Child,
      direction: z.enum(["horizontal", "vertical"]).optional(),
      value: CommonSchemas.DynamicNumber.optional(),
      label: CommonSchemas.DynamicString.optional(),
      height: z.number().min(MIN_SPLIT_HEIGHT).max(MAX_SPLIT_HEIGHT).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/**
 * A key chord that fires [action] while focus is in the container holding
 * it. It draws nothing on the page; Settings > Keyboard lists a plugin's
 * declared hotkeys. Never one of the app's own shortcuts: on one it does
 * nothing, and the author is warned (plugin_save, the console).
 */
export const HotkeyApi = {
  name: "Hotkey",
  schema: z
    .object({
      keys: z.string().regex(new RegExp(HOTKEY_PATTERN)),
      action: CommonSchemas.Action,
      label: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};
