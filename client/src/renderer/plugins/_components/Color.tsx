// The deck catalog's colours: ColorSwatch, a chip for a hex value with its
// contrast on a background, and ColorInput, which writes the picked hex
// through its bound value (drawn inert when it is not bound).
import { createComponentImplementation } from "@a2ui/react";

import { ColorInput } from "../../ui/ColorInput.tsx";
import { ColorSwatch } from "../../ui/ColorSwatch.tsx";
import { ColorInputApi, ColorSwatchApi } from "../_lib/apis.ts";
import { weightStyle } from "../_lib/weight.ts";

const str = (value: unknown): string => (value === undefined || value === null ? "" : String(value));

export const PluginColorSwatch = createComponentImplementation(ColorSwatchApi, ({ props, accessibilityRef }) => (
  <ColorSwatch
    ref={accessibilityRef}
    color={str(props.color)}
    label={str(props.label) || undefined}
    background={str(props.background) || undefined}
    size={props.size}
    style={weightStyle(props.weight)}
  />
));

/** Whether the component's `value` is bound, the one place it can write. */
const isBound = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>)["@path"] === "string";

export const PluginColorInput = createComponentImplementation(ColorInputApi, ({ props, context, accessibilityRef }) => (
  <ColorInput
    ref={accessibilityRef}
    value={str(props.value)}
    label={str(props.label)}
    disabled={!isBound(context.componentModel.properties.value)}
    onChange={(hex) => props.setValue(hex)}
    style={weightStyle(props.weight)}
  />
));
