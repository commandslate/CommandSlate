// The deck catalog's Display group: CodeBlock and DiffBlock over ui/Code and
// ui/DiffBlock, Avatar, KeyValue, Timeline, EmptyState over ui/EmptyState,
// Skeleton and Timer. Each is drawn in the app's theme, type and spacing;
// nothing a plugin sends can restyle them.
import { createComponentImplementation } from "@a2ui/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Code } from "../../ui/Code.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { cx } from "../../ui/cx.ts";
import { DiffBlock, DiffCount } from "../../ui/DiffBlock.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { avatarHue, initials, keyValueRows, timelineRows } from "../_lib/display.ts";
import { AvatarApi, CodeBlockApi, DiffBlockApi, EmptyStateApi, KeyValueApi, SkeletonApi, TimelineApi, TimerApi } from "../_lib/displayApis.ts";
import { pluginIcon } from "../_lib/icons.ts";
import { doneLatch, formatRemaining, nextTickMs, parseTarget, remainingMs, speakRemaining } from "../_lib/timer.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./Display.module.scss";

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value));
const t = () => l10n.plugins.user.display;

export const PluginCodeBlock = createComponentImplementation(CodeBlockApi, ({ props, accessibilityRef }) => {
  const code = text(props.code);
  const title = text(props.title);
  // Code colours by a file name's extension; a language that is not a plain extension stays plain.
  const fileName = `code.${/^[a-z0-9+#-]+$/i.test(props.language ?? "") ? props.language : "txt"}`;
  return (
    <figure ref={accessibilityRef} className={styles.block} aria-label={title || t().code} style={weightStyle(props.weight)}>
      <figcaption className={styles.head}>
        <span className={styles.title}>{title}</span>
        <CopyButton text={code} label={t().copyCode} />
      </figcaption>
      {/* Focusable, so a keyboard can scroll a long line sideways. */}
      <div className={styles.scroll} tabIndex={0} role="region" aria-label={title || t().code}>
        <Code text={code} fileName={fileName} />
      </div>
    </figure>
  );
});

export const PluginDiffBlock = createComponentImplementation(DiffBlockApi, ({ props, accessibilityRef }) => {
  const diff = text(props.diff);
  const title = text(props.title);
  return (
    <figure ref={accessibilityRef} className={styles.block} aria-label={title || t().diff} style={weightStyle(props.weight)}>
      <figcaption className={styles.head}>
        <span className={styles.title}>{title}</span>
        <DiffCount diff={diff} />
      </figcaption>
      <div className={styles.scroll} tabIndex={0} role="region" aria-label={title || t().diff}>
        <DiffBlock diff={diff} />
      </div>
    </figure>
  );
});

export const PluginAvatar = createComponentImplementation(AvatarApi, ({ props, accessibilityRef }) => {
  const name = text(props.name);
  const mark = (
    <span
      className={cx(styles.avatar, props.size === "small" && styles.small, props.size === "large" && styles.large)}
      data-hue={avatarHue(name)}
      title={props.showName ? undefined : name}
      {...(props.showName ? { "aria-hidden": true } : { role: "img", "aria-label": name })}
    >
      {initials(name)}
    </span>
  );
  return (
    <span ref={accessibilityRef} className={styles.person} style={weightStyle(props.weight)}>
      {mark}
      {props.showName && <span className={styles.name}>{name}</span>}
    </span>
  );
});

export const PluginKeyValue = createComponentImplementation(KeyValueApi, ({ props, accessibilityRef }) => {
  const rows = useMemo(() => keyValueRows(props.items, { yes: t().yes, no: t().no }), [props.items]);
  return (
    <dl ref={accessibilityRef} className={styles.pairs} style={weightStyle(props.weight)}>
      {rows.map((row, i) => (
        <div key={i} className={styles.pair}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
});

export const PluginTimeline = createComponentImplementation(TimelineApi, ({ props, accessibilityRef }) => {
  const rows = useMemo(() => timelineRows(props.items), [props.items]);
  return (
    <ol ref={accessibilityRef} className={styles.timeline} style={weightStyle(props.weight)}>
      {rows.map((row, i) => (
        <li key={i} className={styles.event} data-tone={row.tone}>
          <span className={styles.dot} aria-hidden />
          <div className={styles.what}>
            <span className={styles.title}>{row.title}</span>
            {row.time && (
              <time className={styles.when} dateTime={row.dateTime ?? undefined}>
                {row.time}
              </time>
            )}
            {row.body && <p className={styles.body}>{row.body}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
});

export const PluginEmptyState = createComponentImplementation(EmptyStateApi, ({ props, accessibilityRef }) => {
  const label = text(props.actionLabel);
  const second = text(props.secondaryLabel);
  const body = text(props.body);
  return (
    <div ref={accessibilityRef} className={styles.empty} style={weightStyle(props.weight)}>
      <EmptyState
        icon={props.icon ? pluginIcon(props.icon) : undefined}
        headline={text(props.title)}
        action={
          (label && typeof props.action === "function") || (second && typeof props.secondaryAction === "function") ? (
            <>
              {/* Inside the press itself: openUrl and copyText run only from a user activation. */}
              {label && typeof props.action === "function" && (
                <Button variant="primary" onClick={() => void props.action?.()}>
                  {label}
                </Button>
              )}
              {second && typeof props.secondaryAction === "function" && <Button onClick={() => void props.secondaryAction?.()}>{second}</Button>}
            </>
          ) : undefined
        }
      >
        {body || undefined}
      </EmptyState>
    </div>
  );
});

/** A placeholder bone [w] wide (a length, or a share as a percentage) and [h] tall. */
function Bone(props: { w?: string | number; h?: number; round?: boolean; className?: string }) {
  return <span className={cx(styles.b, props.round && styles.round, props.className)} style={{ width: props.w, height: props.h }} />;
}

/** Widths that read as real titles: never one length repeated. */
const TITLES = ["72%", "58%", "81%", "64%", "49%", "76%", "61%", "68%", "54%", "79%", "66%", "57%"];
const METAS = [96, 140, 72, 118, 88, 132, 104, 64, 124, 80, 112, 92];

/** The filter row a list, board or insights page has over it: search, a few toggles, and the view's controls at the end. */
function SkeletonBar() {
  return (
    <div className={styles.skBar}>
      <Bone w={220} h={28} />
      <Bone w={92} h={24} round />
      <Bone w={72} h={24} round />
      <span className={styles.skGap} />
      <Bone w={176} h={28} />
      <Bone w={124} h={28} />
    </div>
  );
}

function SkeletonList(props: { rows: number }) {
  return (
    <>
      <SkeletonBar />
      <div className={styles.skHead}>
        <Bone w={8} h={8} round />
        <Bone w={84} h={10} />
        <span className={styles.skRule} />
      </div>
      {Array.from({ length: props.rows }, (_, i) => (
        <div key={i} className={styles.skRow}>
          <Bone w={14} h={12} />
          <Bone w={48} h={10} />
          <span className={styles.skWords}>
            <Bone w={TITLES[i % TITLES.length]} h={12} />
            <Bone w={METAS[i % METAS.length]} h={9} />
          </span>
          <Bone w={22} h={9} />
        </div>
      ))}
    </>
  );
}

/** Cards per column, so the columns are as uneven as a real board's. */
const CARDS = [3, 2, 4, 1, 2, 3];

function SkeletonBoard(props: { columns: number }) {
  return (
    <>
      <SkeletonBar />
      <div className={styles.skBoard}>
        {Array.from({ length: props.columns }, (_, c) => (
          <div key={c} className={styles.skColumn}>
            <div className={styles.skColumnHead}>
              <Bone w={64 + (c % 3) * 14} h={10} />
              <Bone w={12} h={10} />
            </div>
            {Array.from({ length: CARDS[c % CARDS.length]! }, (_, i) => (
              <div key={i} className={styles.skCard}>
                <Bone w={44} h={9} />
                <Bone w={TITLES[(c * 3 + i) % TITLES.length]} h={11} />
                <Bone w="38%" h={9} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

/** Bar heights, as shares of the plot, that read as data. */
const BARS = [0.62, 0.38, 0.84, 0.5, 0.7, 0.3, 0.56, 0.9, 0.44, 0.66, 0.36, 0.74];

/** A bar chart to come: bars of uneven heights on a baseline. */
function SkeletonBars(props: { height: number; heights: number[] }) {
  return (
    <div className={styles.skBars} style={{ height: props.height }}>
      {props.heights.map((h, i) => (
        <Bone key={i} h={Math.round(props.height * h)} className={styles.skBarMark} />
      ))}
    </div>
  );
}

/** A donut to come, its legend beside it. */
function SkeletonRing(props: { size: number }) {
  return (
    <div className={styles.skDonut}>
      <Bone w={props.size} h={props.size} className={styles.skRing} />
      <span className={styles.skLegend}>
        {[64, 48, 72, 40].map((w, i) => (
          <span key={i} className={styles.skLegendRow}>
            <Bone w={8} h={8} round />
            <Bone w={w} h={9} />
          </span>
        ))}
      </span>
    </div>
  );
}

function SkeletonCards(props: { tiles: number }) {
  return (
    <>
      <SkeletonBar />
      <div className={styles.skPanel}>
        <div className={styles.skTiles}>
          {Array.from({ length: props.tiles }, (_, i) => (
            <div key={i} className={styles.skTile}>
              <Bone w={36} h={22} />
              <Bone w={72 + (i % 2) * 16} h={9} />
            </div>
          ))}
        </div>
      </div>
      <div className={styles.skCharts}>
        {[0, 1].map((i) => (
          <div key={i} className={styles.skPanel}>
            <Bone w={i === 0 ? 96 : 120} h={11} />
            {i === 0 ? <SkeletonBars height={180} heights={BARS.slice(0, 4)} /> : <SkeletonRing size={150} />}
          </div>
        ))}
      </div>
      <div className={styles.skPanel}>
        <Bone w={88} h={11} />
        <SkeletonBars height={140} heights={BARS} />
      </div>
    </>
  );
}

export const PluginSkeleton = createComponentImplementation(SkeletonApi, ({ props, accessibilityRef }) => {
  const label = text(props.label) || t().loading;
  const shaped = props.variant === "list" || props.variant === "board" || props.variant === "cards";
  if (shaped) {
    return (
      <div ref={accessibilityRef} className={styles.shaped} role="status" aria-busy="true" aria-label={label} data-skeleton={props.variant} style={weightStyle(props.weight)}>
        {props.variant === "list" && <SkeletonList rows={props.lines ?? 7} />}
        {props.variant === "board" && <SkeletonBoard columns={props.lines ?? 4} />}
        {props.variant === "cards" && <SkeletonCards tiles={props.lines ?? 4} />}
      </div>
    );
  }
  const block = props.variant === "block";
  const lines = block ? 1 : (props.lines ?? 3);
  return (
    <div ref={accessibilityRef} className={styles.skeleton} role="status" aria-busy="true" aria-label={label} style={weightStyle(props.weight)}>
      {Array.from({ length: lines }, (_, i) => (
        <span
          key={i}
          className={cx(styles.bone, block && styles.blockBone)}
          // Its height is ours to clamp: the schema holds it to 24 to 480.
          style={block ? { height: props.height ?? 96 } : undefined}
        />
      ))}
    </div>
  );
});

export const PluginTimer = createComponentImplementation(TimerApi, ({ props, accessibilityRef }) => {
  const target = parseTarget(props.target);
  const [now, setNow] = useState(() => Date.now());
  const latch = useRef<ReturnType<typeof doneLatch>>(null);
  latch.current ??= doneLatch();
  // The latest action, so a redraw with a new binding does not restart the clock.
  const action = useRef(props.action);
  action.current = props.action;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const at = Date.now();
      setNow(at);
      if (latch.current!.tick(target, at)) void action.current?.();
      const left = target === null ? 0 : remainingMs(target, at);
      if (left > 0) timer = setTimeout(tick, nextTickMs(left));
    };
    tick();
    return () => clearTimeout(timer);
  }, [target]);

  const label = text(props.label);
  const left = target === null ? null : remainingMs(target, now);
  const clock = left === null ? t().timerNoTarget : formatRemaining(left, t().timerShort);
  return (
    <div
      ref={accessibilityRef}
      className={styles.timer}
      role="timer"
      aria-label={left === null || left === 0 ? label || t().timer : t().timerLeft(label || t().timer, speakRemaining(left, t().timerSpoken))}
      style={weightStyle(props.weight)}
    >
      {label && <span className={styles.caption}>{label}</span>}
      <span className={cx(styles.clock, left === null && styles.unset)} data-done={left === 0 || undefined}>
        {clock}
      </span>
      {left === 0 && <span className={styles.caption}>{t().timerDone}</span>}
    </div>
  );
});
