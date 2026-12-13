// The deck catalog's API, as protocol/a2ui-deck-catalog.json fixes it: what
// a user plugin may be built from. Seventeen components of the A2UI v1.0
// basic catalog under their own schemas, our display-only Badge, Stat,
// Progress, Chart, EChart and ColorSwatch, our ColorInput and FileDrop, the
// basic functions with openUrl held to http and https, and copyText.
// rust/engine/src/mcp_server/plugin_catalog.json is the guard's copy of it.
import {
  CommonSchemas,
  createFunctionImplementation,
  OpenUrlApi,
  WeightSchema,
} from "@a2ui/web_core/v1_0";
import { z } from "zod";

import { isOpenableUrl } from "./limits.ts";

const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];

/** A small coloured label. */
export const BadgeApi = {
  name: "Badge",
  schema: z
    .object({
      text: CommonSchemas.DynamicString,
      tone: z.enum(TONES).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** One headline figure with its label. */
export const StatApi = {
  name: "Stat",
  schema: z
    .object({
      label: CommonSchemas.DynamicString,
      value: CommonSchemas.DynamicString,
      caption: CommonSchemas.DynamicString.optional(),
      tone: z.enum(TONES).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A bar from 0 to 1. */
export const ProgressApi = {
  name: "Progress",
  schema: z
    .object({
      value: CommonSchemas.DynamicNumber,
      label: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

const CHART_TYPES = ["bar", "line", "area", "pie", "donut"] as const;
const CHART_FORMATS = ["number", "compact", "percent"] as const;
/** The most series a chart plots: the categorical palette's eight hues, never a generated ninth. */
export const MAX_CHART_SERIES = 8;
export const MIN_CHART_HEIGHT = 120;
export const MAX_CHART_HEIGHT = 480;

/**
 * A chart of rows of data: [x] names each row's category (a pie's slice
 * label), and each series names the numeric field it plots. The rows are a
 * literal list or a binding to one, so plugin_update_data can move them.
 */
export const ChartApi = {
  name: "Chart",
  schema: z
    .object({
      type: z.enum(CHART_TYPES),
      data: z.union([z.array(z.record(z.string(), z.unknown())), CommonSchemas.DataBinding]),
      x: z.string(),
      series: z
        .array(z.object({ key: z.string(), label: z.string().optional() }).strict())
        .min(1)
        .max(MAX_CHART_SERIES),
      title: CommonSchemas.DynamicString.optional(),
      stacked: z.boolean().optional(),
      format: z.enum(CHART_FORMATS).optional(),
      unit: z.string().optional(),
      height: z.number().min(MIN_CHART_HEIGHT).max(MAX_CHART_HEIGHT).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

export const MIN_ECHART_HEIGHT = 120;
export const MAX_ECHART_HEIGHT = 640;

/**
 * Any Apache ECharts chart: [option] is an ECharts option as JSON (no
 * functions), drawn in a sandboxed frame in the deck's inks. [data], a list
 * of rows or a binding to one, becomes its dataset's source, so
 * plugin_update_data can move the numbers without resending the option.
 */
export const EChartApi = {
  name: "EChart",
  schema: z
    .object({
      option: z.record(z.string(), z.unknown()),
      data: z.union([z.array(z.record(z.string(), z.unknown())), CommonSchemas.DataBinding]).optional(),
      title: CommonSchemas.DynamicString.optional(),
      height: z.number().min(MIN_ECHART_HEIGHT).max(MAX_ECHART_HEIGHT).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

const SWATCH_SIZES = ["small", "medium", "large"] as const;

/** A colour chip for a hex value, with its label and, on [background], whether it passes WCAG AA as text. */
export const ColorSwatchApi = {
  name: "ColorSwatch",
  schema: z
    .object({
      color: CommonSchemas.DynamicString,
      label: CommonSchemas.DynamicString.optional(),
      background: CommonSchemas.DynamicString.optional(),
      size: z.enum(SWATCH_SIZES).optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** An editable colour: a chip opening the system's picker, writing `#rrggbb` through its bound value. */
export const ColorInputApi = {
  name: "ColorInput",
  schema: z
    .object({
      value: CommonSchemas.DynamicString,
      label: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** The largest file a FileDrop takes; main/pluginDrops.ts's MAX_DROP_BYTES. */
export const MAX_DROP_BYTES = 64 * 1024 * 1024;

/**
 * A drop target that opens a file picker when clicked. Each file taken is
 * copied into the workspace's `dropped/` folder and written to [value] as
 * `{path, name, size, type, width, height}` (a list of them with
 * [multiple]); [action] then fires, as a Button's does.
 */
export const FileDropApi = {
  name: "FileDrop",
  schema: z
    .object({
      value: CommonSchemas.DataBinding,
      label: CommonSchemas.DynamicString.optional(),
      accept: z.string().max(200).optional(),
      multiple: z.boolean().optional(),
      maxSize: z.number().int().min(1).max(MAX_DROP_BYTES).optional(),
      action: CommonSchemas.Action.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** The basic functions a plugin may call, other than openUrl, which is ours. */
export const BASIC_FUNCTIONS = ["required", "regex", "length", "numeric", "email", "formatString", "formatNumber", "formatCurrency", "formatDate", "pluralize", "and", "or", "not"] as const;

/**
 * Opens an http or https link in the operator's browser, from a click; any
 * other link does nothing. The window's open handler sends it to the system
 * browser.
 */
export const OpenUrlImplementation = createFunctionImplementation(OpenUrlApi, ({ url }) => {
  if (isOpenableUrl(url)) window.open(url.trim(), "_blank", "noopener,noreferrer");
});

/** Copies text to the clipboard, from a click only. */
export const CopyTextImplementation = createFunctionImplementation(
  {
    name: "copyText",
    returnType: "void",
    allowedCallers: "rendererOnly",
    requiresUserActivation: true,
    schema: z.object({ text: CommonSchemas.DynamicString }).strict(),
  },
  ({ text }) => void navigator.clipboard.writeText(String(text)),
);
