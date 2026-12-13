import { useId, type ReactElement } from "react";

import type { Prop } from "../_lib/face.ts";
import styles from "./FaceProp.module.scss";

/**
 * What a face holds, on the body's 100 box: the thing itself out at the
 * lower right, and over its grip a little mitten in the body's paint
 * ([hand], a fill reference), so it reads as held. Drawn over the body.
 */
export function FaceProp(props: { prop: Exclude<Prop, "none">; hand: string; outline: string; moving: boolean }) {
  const uid = useId();
  const g = { metal: `${uid}m`, brass: `${uid}b`, wood: `${uid}w`, cover: `${uid}c`, glass: `${uid}g`, cup: `${uid}u` };
  const { item, grip } = ITEMS[props.prop](g);
  // A data attribute only while moving, so a still face's styles never match.
  const moving = props.moving || undefined;
  // Drawn beside the body's lower right so it reads at sidebar sizes, stays off the eyes, and fits the box without resizing the body.
  return (
    <g transform="translate(-8 0)">
      <defs>
        <linearGradient id={g.metal} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F4F6FA" />
          <stop offset="0.5" stopColor="#AEB5C2" />
          <stop offset="1" stopColor="#5E6678" />
        </linearGradient>
        <linearGradient id={g.brass} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FFE8A3" />
          <stop offset="0.5" stopColor="#D9A443" />
          <stop offset="1" stopColor="#8A5E1C" />
        </linearGradient>
        <linearGradient id={g.wood} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#C98A52" />
          <stop offset="1" stopColor="#7A4A24" />
        </linearGradient>
        <linearGradient id={g.cover} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F07A6A" />
          <stop offset="1" stopColor="#A8322A" />
        </linearGradient>
        <radialGradient id={g.glass} cx="0.35" cy="0.3" r="0.8">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.85" />
          <stop offset="0.5" stopColor="#BFE3FF" stopOpacity="0.45" />
          <stop offset="1" stopColor="#6FA8D8" stopOpacity="0.5" />
        </radialGradient>
        <linearGradient id={g.cup} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#FFFFFF" />
          <stop offset="1" stopColor="#C7CEDB" />
        </linearGradient>
      </defs>
      {/* Moved to the grip, so the motion turns the prop and the mitten about the hand. */}
      <g transform={`translate(${grip[0]} ${grip[1]})`}>
        <g className={`${styles.grip} ${styles.enter}`} data-moving={moving}>
          <g className={`${styles.grip} ${styles.motion}`} data-prop={props.prop} data-moving={moving}>
            <g transform={`translate(${-grip[0]} ${-grip[1]})`}>
              {item}
              {/* The mitten: lit like the body, with a crease where the thumb wraps round. */}
              <circle cx={grip[0]} cy={grip[1]} r="7.5" fill={props.hand} stroke={props.outline} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
              <path d={`M${grip[0] - 3.5},${grip[1] + 1.5} Q${grip[0]},${grip[1] + 4} ${grip[0] + 3.5},${grip[1] + 1.5}`} fill="none" stroke="#000" strokeOpacity="0.22" strokeWidth="1.2" strokeLinecap="round" />
            </g>
          </g>
        </g>
      </g>
    </g>
  );
}

type Paints = Record<"metal" | "brass" | "wood" | "cover" | "glass" | "cup", string>;
const url = (id: string) => `url(#${id})`;

/** Each prop as drawn, and the point the mitten grips it at. */
const ITEMS: Record<Exclude<Prop, "none">, (g: Paints) => { item: ReactElement; grip: [number, number] }> = {
  magnifier: (g) => ({
    grip: [92, 82],
    item: (
      <g>
        <path d="M89,88 L97,70" stroke={url(g.wood)} strokeWidth="6.5" strokeLinecap="round" />
        <circle cx="103" cy="55" r="14" fill={url(g.glass)} stroke={url(g.brass)} strokeWidth="4.5" />
        <path d="M95,50 A9,9 0 0 1 102,45" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" opacity="0.9" />
      </g>
    ),
  }),
  book: (g) => ({
    grip: [82, 84],
    item: (
      <g transform="rotate(-10 96 72)">
        <rect x="80" y="52" width="34" height="42" rx="3" fill="#F4EEDD" />
        <rect x="80" y="50" width="32" height="42" rx="3" fill={url(g.cover)} />
        <rect x="80" y="50" width="5" height="42" rx="2" fill="#000" opacity="0.22" />
        <rect x="89" y="60" width="18" height="4" rx="2" fill="#FFE8A3" opacity="0.9" />
        <rect x="89" y="67" width="12" height="2.5" rx="1.25" fill="#FFE8A3" opacity="0.6" />
      </g>
    ),
  }),
  wrench: (g) => ({
    grip: [90, 86],
    item: (
      <g transform="translate(90 86) rotate(22)">
        <rect x="-3.8" y="-34" width="7.6" height="42" rx="3.8" fill={url(g.metal)} />
        <path d="M3.5,-49.4 A10,10 0 1 1 -3.5,-49.4 L-3.5,-42 L3.5,-42 Z" fill={url(g.metal)} />
        <rect x="-1" y="-28" width="2" height="18" rx="1" fill="#fff" opacity="0.55" />
      </g>
    ),
  }),
  telescope: (g) => ({
    grip: [86, 84],
    item: (
      <g transform="translate(86 84) rotate(-38)">
        <rect x="-14" y="-3" width="11" height="6" rx="2" fill="#2B2F3A" />
        <rect x="-4" y="-5.5" width="24" height="11" rx="2.5" fill={url(g.brass)} />
        <rect x="19" y="-7.5" width="14" height="15" rx="3" fill={url(g.brass)} />
        <rect x="4" y="-5.5" width="2.5" height="11" fill="#5A3A10" opacity="0.5" />
        <rect x="19" y="-7.5" width="2.5" height="15" fill="#5A3A10" opacity="0.5" />
        <ellipse cx="33" cy="0" rx="2" ry="6" fill={url(g.glass)} />
      </g>
    ),
  }),
  pencil: () => ({
    grip: [91, 84],
    item: (
      <g transform="translate(91 84) rotate(24)">
        <rect x="-4" y="2" width="8" height="7" rx="2.5" fill="#F08AA0" />
        <rect x="-4" y="-1" width="8" height="4" fill="#C9CFDA" />
        <rect x="-4" y="-34" width="8" height="33" fill="#F2BE4A" />
        <rect x="-4" y="-34" width="2.6" height="33" fill="#fff" opacity="0.35" />
        <path d="M-4,-34 L0,-45 L4,-34 Z" fill="#E8C49A" />
        <path d="M-1.6,-40.6 L0,-45 L1.6,-40.6 Z" fill="#2B2F3A" />
      </g>
    ),
  }),
  mug: (g) => ({
    grip: [84, 82],
    item: (
      <g>
        <path d="M106,68 a7,7 0 0 1 0,14" fill="none" stroke={url(g.cup)} strokeWidth="4" />
        <rect x="82" y="62" width="25" height="28" rx="5" fill={url(g.cup)} />
        <ellipse cx="94.5" cy="63.5" rx="11" ry="2.6" fill="#6B3F1F" />
        <g>
          <path className={styles.steam} d="M90,57 q-3,-5 0,-9 q3,-4 0,-8" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
          <path className={styles.steam} d="M99,57 q-3,-5 0,-9 q3,-4 0,-8" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        </g>
      </g>
    ),
  }),
};
