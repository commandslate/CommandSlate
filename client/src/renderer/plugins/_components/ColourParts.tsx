// The page catalog's file and colour parts: FileDrop (files dropped or
// picked, handed to the plugin as handles), ColorSwatch (a colour shown as
// itself, with its contrast on a background) and ColorInput (a colour the
// operator changes with the system picker).
import { createComponentImplementation } from "@a2ui/react";
import { ImagePlus } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";

import { l10n } from "../../l10n.ts";
import { contrast, NON_TEXT_CONTRAST, parseColour, toHex } from "../../lib/colour.ts";
import { ColorInputApi, ColorSwatchApi, FileDropApi } from "../_lib/pageApis.ts";
import { usePage } from "../_lib/pageContext.ts";
import { givePicked, type PickedFile } from "../_lib/picked.ts";
import styles from "./ColourParts.module.scss";

const w = l10n.plugins.installed;

const IMAGE = /\.(png|jpe?g|gif|webp|avif)$/i;

/** How long after the last move in the colour picker the plugin is told. */
const COMMIT_AFTER_MS = 400;

export const PluginFileDrop = createComponentImplementation(FileDropApi, ({ props }) => {
  const { plugin, emit } = usePage();
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const images = (props.accept ?? "images") === "images";

  const hand = (paths: { path: string; size: number | null }[]) => {
    const usable = paths.filter((p) => p.path && (!images || IMAGE.test(p.path))).slice(0, props.multiple ? 32 : 1);
    if (usable.length === 0) {
      setRefused(images ? w.dropImagesOnly : w.dropNothing);
      return;
    }
    setRefused(null);
    const files: PickedFile[] = usable.map((p) => givePicked(plugin, p.path, p.size));
    emit(props.name, { ...(props.context ?? {}), files });
  };

  const dropped = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (props.busy) return;
    hand([...e.dataTransfer.files].map((f) => ({ path: window.commandslate.pathOf(f), size: f.size })));
  };

  const pick = async () => {
    if (props.busy) return;
    const paths = await window.commandslate.pickFiles({ message: props.label, prompt: w.pickPrompt });
    if (paths.length > 0) hand(paths.map((path) => ({ path, size: null })));
  };

  return (
    <div className={styles.dropWrap}>
      <button
        type="button"
        className={styles.drop}
        data-over={over || undefined}
        data-busy={props.busy || undefined}
        aria-busy={props.busy}
        onClick={() => void pick()}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={dropped}
      >
        <ImagePlus size={20} className={styles.dropIcon} />
        <span className={styles.dropLabel}>{props.label}</span>
        {props.hint && <span className={styles.dropHint}>{props.hint}</span>}
      </button>
      {refused && (
        <span className={styles.refused} role="status">
          {refused}
        </span>
      )}
    </div>
  );
});

export const PluginColorSwatch = createComponentImplementation(ColorSwatchApi, ({ props }) => {
  const colour = parseColour(props.color);
  const on = props.on ? parseColour(props.on) : null;
  const ratio = colour && on ? contrast(colour, on) : null;
  const min = props.min ?? NON_TEXT_CONTRAST;
  const hex = colour ? toHex(colour) : props.color;
  return (
    <div className={styles.swatch} data-size={props.size ?? "small"}>
      <i className={styles.chip} style={{ background: colour ? hex : "transparent" }} data-invalid={!colour || undefined} />
      <span className={styles.words}>
        {props.label && <span className={styles.label}>{props.label}</span>}
        <span className={styles.hex}>{props.sub ?? hex}</span>
      </span>
      {ratio !== null && (
        <span className={styles.ratio} data-low={ratio < min || undefined} title={w.contrastTitle(min)}>
          {w.contrastRatio(ratio.toFixed(1))}
        </span>
      )}
    </div>
  );
});

export const PluginColorInput = createComponentImplementation(ColorInputApi, ({ props }) => {
  const { emit } = usePage();
  const colour = parseColour(props.value);
  // The picker speaks #rrggbb only.
  const hex = colour ? toHex(colour) : "#000000";
  const [shown, setShown] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => void (timer.current !== null && window.clearTimeout(timer.current)), []);
  // The plugin hears once the operator stops moving through the picker, not at every step.
  const moved = (value: string) => {
    setShown(value);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (value !== hex) emit(props.name, { ...(props.context ?? {}), value });
      setShown(null);
    }, COMMIT_AFTER_MS);
  };
  return (
    <label className={styles.swatch} data-input>
      <span className={styles.inputChip} style={{ background: shown ?? hex }}>
        <input
          type="color"
          className={styles.input}
          value={shown ?? hex}
          disabled={props.disabled}
          aria-label={props.label ?? hex}
          onChange={(e) => moved(e.target.value)}
        />
      </span>
      <span className={styles.words}>
        {props.label && <span className={styles.label}>{props.label}</span>}
        <span className={styles.hex}>{props.sub ?? shown ?? hex}</span>
      </span>
    </label>
  );
});
