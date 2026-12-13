// The operator's Glass and Tint dials: the saved settings, overridden while
// a dial is dragged so the glass follows it before the value is written.
import { useSyncExternalStore } from "react";

import { useSetting } from "../../lib/settings.ts";
import type { GlassKnobs } from "./glass.ts";

type Preview = { clarity: number | null; tint: number | null };

let preview: Preview = { clarity: null, tint: null };
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Shows [value] for [knob] until [endPreview], without writing it. */
export function previewKnob(knob: keyof Preview, value: number): void {
  preview = { ...preview, [knob]: value };
  for (const listener of listeners) listener();
}

/** Drops [knob]'s dragged value, so the saved one shows again. */
export function endPreview(knob: keyof Preview): void {
  if (preview[knob] === null) return;
  preview = { ...preview, [knob]: null };
  for (const listener of listeners) listener();
}

/** The glass and tint as they show now. */
export function useGlassKnobs(): GlassKnobs {
  const clarity = useSetting("backdropClarity");
  const tint = useSetting("backdropTint");
  const live = useSyncExternalStore(subscribe, () => preview);
  return { clarity: live.clarity ?? clarity, tint: live.tint ?? tint };
}
