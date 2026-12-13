// The Inputs group's API, as protocol/a2ui-deck-catalog.json fixes it, and
// rust/engine/src/mcp_server/plugin_catalog_inputs.json is the guard's copy:
// DateTimeInput (A2UI v1.0's own), DateRange, Switch, Select,
// SegmentedControl, RadioGroup, NumberStepper, TagInput, RangeSlider,
// CodeEditor and MarkdownEditor. Each writes the operator's choice through
// its bound `value` into the data model, so the plugin hears a `data` event;
// none styles itself.
import { CommonSchemas, WeightSchema } from "@a2ui/web_core/v1_0";
import { z } from "zod";

export { DateTimeInputApi } from "@a2ui/web_core/v1_0";

const checks = z.array(CommonSchemas.CheckRule).optional();

/** One choice, as ChoicePicker's options are written. */
const OptionSchema = z.object({ label: z.string().optional(), value: z.string() }).strict();
/** A choice control's options: a literal list, or a binding to one (of `{label, value}` or bare strings). */
const OptionsSchema = z.union([z.array(OptionSchema).min(1).max(500), CommonSchemas.DataBinding]);

/** Two dates, `{start, end}` as `YYYY-MM-DD`, kept in order and inside min and max. */
export const DateRangeApi = {
  name: "DateRange",
  schema: z
    .object({
      value: CommonSchemas.DynamicValue,
      label: CommonSchemas.DynamicString.optional(),
      startLabel: CommonSchemas.DynamicString.optional(),
      endLabel: CommonSchemas.DynamicString.optional(),
      min: CommonSchemas.DynamicString.optional(),
      max: CommonSchemas.DynamicString.optional(),
      "@checks": checks,
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** An on or off setting, writing true or false. */
export const SwitchApi = {
  name: "Switch",
  schema: z
    .object({
      value: CommonSchemas.DynamicBoolean,
      label: CommonSchemas.DynamicString,
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** One of many options (a list of them with [multiple]) from a menu; [searchable] adds a filter box. */
export const SelectApi = {
  name: "Select",
  schema: z
    .object({
      options: OptionsSchema,
      value: CommonSchemas.DynamicValue,
      label: CommonSchemas.DynamicString.optional(),
      placeholder: CommonSchemas.DynamicString.optional(),
      multiple: z.boolean().optional(),
      searchable: z.boolean().optional(),
      "@checks": checks,
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** One of a few options as a strip of segments, writing the picked value. */
export const SegmentedControlApi = {
  name: "SegmentedControl",
  schema: z
    .object({
      options: OptionsSchema,
      value: CommonSchemas.DynamicString,
      label: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** One of a few options as radio buttons, writing the picked value. */
export const RadioGroupApi = {
  name: "RadioGroup",
  schema: z
    .object({
      options: OptionsSchema,
      value: CommonSchemas.DynamicString,
      label: CommonSchemas.DynamicString.optional(),
      direction: z.enum(["vertical", "horizontal"]).optional(),
      "@checks": checks,
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A number with minus and plus buttons, held to min, max and step. */
export const NumberStepperApi = {
  name: "NumberStepper",
  schema: z
    .object({
      value: CommonSchemas.DynamicNumber,
      label: CommonSchemas.DynamicString.optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      step: z.number().positive().optional(),
      "@checks": checks,
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A list of short tags typed as chips, offered from [suggestions]; [allowCustom] false takes suggestions only. */
export const TagInputApi = {
  name: "TagInput",
  schema: z
    .object({
      value: CommonSchemas.DynamicStringList,
      label: CommonSchemas.DynamicString.optional(),
      placeholder: CommonSchemas.DynamicString.optional(),
      suggestions: CommonSchemas.DynamicStringList.optional(),
      allowCustom: z.boolean().optional(),
      maxTags: z.number().int().min(1).max(100).optional(),
      "@checks": checks,
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** A low and a high number between min and max on one track, writing `[low, high]`. */
export const RangeSliderApi = {
  name: "RangeSlider",
  schema: z
    .object({
      value: CommonSchemas.DynamicValue,
      min: z.number(),
      max: z.number(),
      step: z.number().positive().optional(),
      label: CommonSchemas.DynamicString.optional(),
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** The languages a CodeEditor colours, from the app's highlighter. */
export const CODE_LANGUAGES = [
  "plaintext",
  "bash",
  "c",
  "cpp",
  "csharp",
  "css",
  "diff",
  "go",
  "graphql",
  "ini",
  "java",
  "javascript",
  "json",
  "kotlin",
  "lua",
  "markdown",
  "php",
  "python",
  "ruby",
  "rust",
  "scss",
  "shell",
  "sql",
  "swift",
  "typescript",
  "xml",
  "yaml",
] as const;
export const MIN_EDITOR_ROWS = 2;
export const MAX_EDITOR_ROWS = 30;

/** Plain text in a monospaced box, coloured as [language]. */
export const CodeEditorApi = {
  name: "CodeEditor",
  schema: z
    .object({
      value: CommonSchemas.DynamicString,
      language: z.enum(CODE_LANGUAGES).optional(),
      label: CommonSchemas.DynamicString.optional(),
      placeholder: CommonSchemas.DynamicString.optional(),
      rows: z.number().int().min(MIN_EDITOR_ROWS).max(MAX_EDITOR_ROWS).optional(),
      "@checks": checks,
      weight: WeightSchema.optional(),
    })
    .strict(),
};

/** Markdown with the app's format toolbar and a Write / Preview switch. */
export const MarkdownEditorApi = {
  name: "MarkdownEditor",
  schema: z
    .object({
      value: CommonSchemas.DynamicString,
      label: CommonSchemas.DynamicString.optional(),
      placeholder: CommonSchemas.DynamicString.optional(),
      rows: z.number().int().min(MIN_EDITOR_ROWS).max(MAX_EDITOR_ROWS).optional(),
      "@checks": checks,
      weight: WeightSchema.optional(),
    })
    .strict(),
};
