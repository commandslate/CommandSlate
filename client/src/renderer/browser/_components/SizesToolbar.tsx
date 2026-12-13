import { Maximize2, Minus, Plus, ScrollText } from "lucide-react";
import { useState } from "react";

import { PRESET_NAMES, PRESETS } from "../../../shared/viewport.ts";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { MAX_FRAMES } from "../_lib/sizes.ts";
import styles from "./SizesToolbar.module.scss";

/**
 * The Sizes canvas's controls: zoom out, the zoom, zoom in and Fit all;
 * scroll together; and adding a size, a preset from the menu or a custom
 * WIDTHxHEIGHT typed in. [onAdd] answers with why a size was refused, if it was.
 */
export function SizesToolbar(props: {
  zoom: number;
  count: number;
  scrollSync: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onScrollSync: (on: boolean) => void;
  onAdd: (size: string) => string | null;
}) {
  const [custom, setCustom] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const full = props.count >= MAX_FRAMES;
  const add = (size: string) => {
    const why = props.onAdd(size);
    setRefusal(why);
    if (!why) setCustom("");
  };
  return (
    <div className={styles.toolbar} data-toolbar="sizes">
      <IconButton title={l10n.sizesZoomOut} aria-label={l10n.sizesZoomOut} onClick={props.onZoomOut}>
        <Minus size={14} />
      </IconButton>
      <span className={styles.zoom} data-zoom>
        {l10n.sizesZoom(Math.round(props.zoom * 100))}
      </span>
      <IconButton title={l10n.sizesZoomIn} aria-label={l10n.sizesZoomIn} onClick={props.onZoomIn}>
        <Plus size={14} />
      </IconButton>
      <IconButton title={l10n.sizesFit} aria-label={l10n.sizesFit} data-action="sizes-fit" onClick={props.onFit}>
        <Maximize2 size={13} />
      </IconButton>
      <span className={styles.divider} />
      <IconButton
        title={l10n.sizesScrollSync}
        aria-label={l10n.sizesScrollSync}
        aria-pressed={props.scrollSync}
        data-action="sizes-scroll-sync"
        onClick={() => props.onScrollSync(!props.scrollSync)}
      >
        <ScrollText size={14} />
      </IconButton>
      <span className={styles.divider} />
      <Menu
        trigger={(open, toggle) => (
          <IconButton title={full ? l10n.sizesFull(MAX_FRAMES) : l10n.sizesAdd} aria-label={l10n.sizesAdd} aria-expanded={open} disabled={full} data-action="sizes-add" onClick={toggle}>
            <Plus size={15} />
          </IconButton>
        )}
      >
        {(close) =>
          PRESET_NAMES.map((name) => (
            <MenuItem key={name} onClick={() => (add(name), close())}>
              {`${name} (${PRESETS[name][0]} × ${PRESETS[name][1]})`}
            </MenuItem>
          ))
        }
      </Menu>
      <input
        className={styles.custom}
        placeholder={l10n.sizesCustom}
        aria-label={l10n.sizesCustom}
        title={l10n.sizesCustomAdd}
        value={custom}
        disabled={full}
        spellCheck={false}
        data-action="sizes-custom"
        aria-invalid={refusal ? true : undefined}
        onChange={(e) => (setCustom(e.target.value), setRefusal(null))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && custom.trim()) add(custom);
          if (e.key === "Escape") (setCustom(""), setRefusal(null));
        }}
      />
      <span className={styles.count}>{l10n.sizesCount(props.count, MAX_FRAMES)}</span>
      {refusal && (
        <span className={styles.refusal} role="alert">
          {refusal}
        </span>
      )}
    </div>
  );
}
