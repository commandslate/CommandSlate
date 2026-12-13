// The deck catalog's display components: Text, Icon, Divider, and our own
// Badge, Stat and Progress. Each shrinks to the deck's narrowest group: text
// wraps, a badge stays one line and a long one ends in an ellipsis.
import { createComponentImplementation } from "@a2ui/react";
import { DividerApi, IconApi, TextApi } from "@a2ui/web_core/v1_0";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { BadgeApi, ProgressApi, StatApi, type Tone } from "../_lib/apis.ts";
import { pluginIcon } from "../_lib/icons.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./Content.module.scss";
import { PluginMarkdown } from "./PluginMarkdown.tsx";

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value));

export const PluginText = createComponentImplementation(TextApi, ({ props, accessibilityRef }) => (
  <div ref={accessibilityRef} className={styles.text} style={weightStyle(props.weight)}>
    <PluginMarkdown text={text(props.text)} caption={props.variant === "caption"} />
  </div>
));

/** SVG path data only, as the guard's own check: no element, no URL. */
const SVG_PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]*$/;
const MAX_SVG_PATH = 2000;

export const PluginIcon = createComponentImplementation(IconApi, ({ props, accessibilityRef }) => {
  const name: unknown = props.name;
  const svg = name !== null && typeof name === "object" ? (name as { svgPath?: unknown }).svgPath : undefined;
  if (typeof svg === "string") {
    const ok = svg.length <= MAX_SVG_PATH && SVG_PATH.test(svg);
    return (
      <svg ref={accessibilityRef} className={styles.icon} viewBox="0 0 24 24" width={16} height={16} aria-hidden style={weightStyle(props.weight)}>
        {ok && <path d={svg} fill="currentColor" />}
      </svg>
    );
  }
  const Icon = pluginIcon(name);
  return (
    <span ref={accessibilityRef} className={styles.icon} style={weightStyle(props.weight)}>
      <Icon size={16} aria-hidden />
    </span>
  );
});

export const PluginDivider = createComponentImplementation(DividerApi, ({ props, accessibilityRef }) => (
  <hr ref={accessibilityRef} className={cx(styles.divider, props.axis === "vertical" && styles.vertical)} style={weightStyle(props.weight)} />
));

const toneClass = (tone: Tone | undefined) => (tone && tone !== "neutral" ? styles[tone] : undefined);

/** A badge cut short by its row shows its full text as a tooltip; one shown whole has none. */
const titleWhenCut = (event: { currentTarget: HTMLElement }) => {
  const el = event.currentTarget;
  if (el.scrollWidth > el.clientWidth) el.title = el.textContent ?? "";
  else el.removeAttribute("title");
};

/** Past this many characters a badge is long: in a Row it gives way before the short ones. */
const LONG_BADGE = 16;

export const PluginBadge = createComponentImplementation(BadgeApi, ({ props, accessibilityRef }) => {
  const label = text(props.text);
  return (
    <span
      ref={accessibilityRef}
      className={cx(styles.badge, toneClass(props.tone), label.length > LONG_BADGE && styles.long)}
      style={weightStyle(props.weight)}
      data-badge=""
      onPointerEnter={titleWhenCut}
      onFocus={titleWhenCut}
    >
      {label}
    </span>
  );
});

export const PluginStat = createComponentImplementation(StatApi, ({ props, accessibilityRef }) => {
  const caption = text(props.caption);
  return (
    <div ref={accessibilityRef} className={cx(styles.stat, toneClass(props.tone))} style={weightStyle(props.weight)}>
      <span className={styles.caption}>{text(props.label)}</span>
      <span className={styles.figure}>{text(props.value)}</span>
      {caption && <span className={styles.caption}>{caption}</span>}
    </div>
  );
});

export const PluginProgress = createComponentImplementation(ProgressApi, ({ props, accessibilityRef }) => {
  const raw = Number(props.value);
  const value = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0;
  const label = text(props.label);
  return (
    <div className={styles.progress} style={weightStyle(props.weight)}>
      {label && <span className={styles.caption}>{label}</span>}
      <div ref={accessibilityRef} className={styles.track} role="progressbar" aria-label={label || l10n.plugins.user.progress} aria-valuemin={0} aria-valuemax={1} aria-valuenow={value}>
        <div className={styles.bar} style={{ width: `${value * 100}%` }} />
      </div>
    </div>
  );
});
