// How a DiffBlock is drawn: what stands beside its lines, how they are
// coloured and packed, and how tall it opens. The chat's own is stored as
// the `chatDiffs` setting (chat/_lib/chatDiffs.ts); Settings > Chat edits
// it.

/** How a changed line is told from the rest: by its `+` or `-`, or by a coloured bar down its edge with the sign left out. */
export const DIFF_MARKS = ["signs", "bars"] as const;
export type DiffMarks = (typeof DIFF_MARKS)[number];

export const DIFF_DENSITIES = ["compact", "comfortable", "roomy"] as const;
export type DiffDensity = (typeof DIFF_DENSITIES)[number];

/** How tall a diff opens before it scrolls; "full" never scrolls. */
export const DIFF_HEIGHTS = ["short", "medium", "tall", "full"] as const;
export type DiffHeight = (typeof DIFF_HEIGHTS)[number];

export type DiffLook = {
  /** Each line's number in the file: a removed line's before the edit, any other's after it. */
  numbers: boolean;
  marks: DiffMarks;
  /** The code coloured by its file's language, where the diff's file is known. */
  colors: boolean;
  /** Long lines wrap; unwrapped, the block scrolls sideways. */
  wrap: boolean;
  /** The file's names and each hunk's `@@` line. */
  headers: boolean;
  density: DiffDensity;
  height: DiffHeight;
};

/** What a preset sets; it leaves the density and the height as they are. */
type DiffStyle = Omit<DiffLook, "density" | "height">;

export const DIFF_PRESETS = {
  plain: { numbers: false, marks: "signs", colors: false, wrap: false, headers: true },
  numbered: { numbers: true, marks: "bars", colors: false, wrap: false, headers: true },
  rich: { numbers: true, marks: "bars", colors: true, wrap: true, headers: false },
} as const satisfies Record<string, DiffStyle>;
export type DiffPreset = keyof typeof DIFF_PRESETS;
export const DIFF_PRESET_NAMES = Object.keys(DIFF_PRESETS) as DiffPreset[];

/** A diff as it has always been drawn. */
export const DEFAULT_DIFF_LOOK: DiffLook = { ...DIFF_PRESETS.plain, density: "comfortable", height: "medium" };

const STYLE_KEYS = ["numbers", "marks", "colors", "wrap", "headers"] as const satisfies readonly (keyof DiffStyle)[];
const KEYS = [...STYLE_KEYS, "density", "height"] as const satisfies readonly (keyof DiffLook)[];

/** A stored `chatDiffs` as a look a diff can draw: each part that is not of its kind, or not a value this client knows, reads as the default's. */
export function diffLookOf(stored: unknown): DiffLook {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return DEFAULT_DIFF_LOOK;
  const raw = stored as Record<string, unknown>;
  const flag = (key: "numbers" | "colors" | "wrap" | "headers") => (typeof raw[key] === "boolean" ? raw[key] : DEFAULT_DIFF_LOOK[key]);
  return {
    numbers: flag("numbers"),
    marks: DIFF_MARKS.find((m) => m === raw.marks) ?? DEFAULT_DIFF_LOOK.marks,
    colors: flag("colors"),
    wrap: flag("wrap"),
    headers: flag("headers"),
    density: DIFF_DENSITIES.find((d) => d === raw.density) ?? DEFAULT_DIFF_LOOK.density,
    height: DIFF_HEIGHTS.find((h) => h === raw.height) ?? DEFAULT_DIFF_LOOK.height,
  };
}

/** What to store for [look]: null, which clears the setting, when it is the default. */
export function storedDiffLook(look: DiffLook): DiffLook | null {
  return KEYS.every((key) => look[key] === DEFAULT_DIFF_LOOK[key]) ? null : look;
}

/** The preset [look] is, if any. */
export function diffPresetOf(look: DiffLook): DiffPreset | undefined {
  return DIFF_PRESET_NAMES.find((name) => STYLE_KEYS.every((key) => look[key] === DIFF_PRESETS[name][key]));
}

export const diffPresetLook = (preset: DiffPreset, look: DiffLook): DiffLook => ({ ...look, ...DIFF_PRESETS[preset] });
