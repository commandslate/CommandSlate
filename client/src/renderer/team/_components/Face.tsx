import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { bodyPath, cheekSpots, eyeShapes, faceColours, faceOf, heldProp, topShape, type Activity } from "../_lib/face.ts";
import { joinFaceClock, faceSeconds } from "../_lib/faceClock.ts";
import { joinFacePointer } from "../_lib/facePointer.ts";
import { FaceAnimator, faceMotionFor, faceSeed, looksLike, pointerLook, stillFrame, type FaceFrame, type PresenceState } from "../_lib/facePose.ts";
import styles from "./Face.module.scss";
import { FaceProp } from "./FaceProp.tsx";

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const onReducedMotion = (changed: () => void) => {
  reducedMotion.addEventListener("change", changed);
  return () => reducedMotion.removeEventListener("change", changed);
};

/** Below this many pixels the gloss, glints and ground shadow are noise, so they are left off. */
const DETAIL_SIZE = 20;

/**
 * A teammate's living face at [size] pixels:
 * its body in its colour, lit from the upper left like a glossy toy, its
 * eyes, top and cheeks, posed for its [state]. It moves only at a size that
 * moves (`faceMotionFor`), while the system does not ask for less motion.
 */
export function Face(props: { face: Record<string, unknown> | undefined; hue: number; size: number; state?: PresenceState; activity?: Activity; id?: string }) {
  const uid = useId();
  const ids = { fill: `${uid}f`, shade: `${uid}s`, clip: `${uid}c`, gloss: `${uid}g`, ground: `${uid}d`, eye: `${uid}e`, leaf: `${uid}l`, horn: `${uid}h`, bite: `${uid}b` };
  // What it is doing decides what it holds.
  const face = useMemo(() => {
    const own = faceOf(props.face);
    return { ...own, prop: heldProp(own, props.activity) };
  }, [props.face, props.activity]);
  const state = props.state ?? "idle";
  const osStill = useSyncExternalStore(onReducedMotion, () => reducedMotion.matches);
  const motion = faceMotionFor(props.size, osStill);
  const animator = useRef<FaceAnimator | null>(null);
  animator.current ??= new FaceAnimator(face, faceSeed(props.id ?? ""));
  animator.current.face = face;
  animator.current.setState(state, faceSeconds());
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [moving, setMoving] = useState<FaceFrame | null>(null);

  useEffect(() => {
    const face = animator.current!;
    if (motion === "still") {
      setMoving(null);
      return;
    }
    if (motion !== "full") face.pointer = null;
    setMoving(face.frameAt(faceSeconds(), motion));
    return joinFaceClock((now) => {
      const next = face.frameAt(now, motion);
      setMoving((shown) => (shown && looksLike(next, shown) ? shown : next));
    });
  }, [motion]);

  useEffect(() => {
    const face = animator.current!;
    const svg = svgRef.current;
    if (motion !== "full" || !svg) {
      face.pointer = null;
      return;
    }
    return joinFacePointer(svg, (point, rect) => {
      if (!point || !rect || rect.width === 0) {
        face.pointer = null;
        return;
      }
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      face.pointer = pointerLook(point.x - cx, point.y - cy, rect.width);
    });
  }, [motion, props.size]);

  const frame = moving ?? stillFrame(state);
  const colours = faceColours(face.tone, props.hue);
  const full = motion === "full";
  const detail = props.size >= DETAIL_SIZE;
  const body = bodyPath(face);
  const top = topShape(face);
  const sphere = face.body === "sphere";
  // One fixed body scale and position for every face, with room above for any top or hop and space beside for any prop.
  const [scale, dx, dy] = [0.72, 14, 19];
  const place = `translate(${dx} ${dy - frame.lift * 100}) scale(${scale})${frame.turn ? ` rotate(${(frame.turn * 180) / Math.PI} 50 88)` : ""}`;
  // The shadow shrinks and fades as the body lifts off the ground.
  const ground = Math.max(0.4, 1 - frame.lift * 8);
  const paint = { eye: colours.eye, leaf: `url(#${ids.leaf})`, horn: `url(#${ids.horn})`, halo: "none" };

  return (
    <svg ref={svgRef} className={styles.face} width={props.size} height={props.size} viewBox="0 0 100 100" aria-hidden>
      <defs>
        {/* Lit from the upper left: a hot spot, the colour, then the side turning away. */}
        {/* A sphere turns harder: a tighter hot spot and its far side sunk into shadow. */}
        <radialGradient id={ids.fill} cx={sphere ? "0.36" : "0.34"} cy={sphere ? "0.3" : "0.26"} r={sphere ? "0.78" : "0.86"}>
          <stop offset="0" stopColor={colours.light} />
          <stop offset={sphere ? "0.3" : "0.42"} stopColor={colours.top} />
          <stop offset={sphere ? "0.82" : "1"} stopColor={colours.bottom} />
          {sphere && <stop offset="1" stopColor={colours.bottom} />}
        </radialGradient>
        {/* The underside, darkened as it curves away from the light. */}
        <linearGradient id={ids.shade} x1="0" y1="0" x2="0.25" y2="1">
          <stop offset="0.5" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.3" />
        </linearGradient>
        <radialGradient id={ids.gloss} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#fff" stopOpacity={colours.gloss} />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={ids.ground} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#000" stopOpacity="0.38" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={ids.leaf} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9BE38B" />
          <stop offset="1" stopColor="#3E9A5A" />
        </linearGradient>
        <linearGradient id={ids.horn} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFF4DC" />
          <stop offset="1" stopColor="#BFA57A" />
        </linearGradient>
        <clipPath id={ids.clip}>
          <path d={body} />
        </clipPath>
      </defs>
      {detail && <ellipse cx="50" cy="94.5" rx={30 * ground} ry={4 * ground} fill={`url(#${ids.ground})`} opacity={ground} />}
      <g transform={place}>
        {top?.back.map(({ d, stalk }, i) =>
          stalk ? (
            <path key={i} d={d} fill={colours.bottom} />
          ) : (
            <g key={i}>
              <path d={d} fill={`url(#${ids.fill})`} stroke={colours.outline} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
              <path d={d} fill={`url(#${ids.shade})`} />
            </g>
          ),
        )}
        {/* A fine rim, like the mark's, where there are pixels enough for it. */}
        <path d={body} fill={`url(#${ids.fill})`} stroke={props.size >= 28 ? colours.outline : "none"} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
        <path d={body} fill={`url(#${ids.shade})`} />
        {detail && (
          <g clipPath={`url(#${ids.clip})`}>
            {/* The shine where the light lands, and a faint bounce of light along the bottom edge. */}
            {sphere ? (
              <>
                <ellipse cx="36" cy="27" rx="17" ry="11" transform="rotate(-35 36 27)" fill={`url(#${ids.gloss})`} />
                <circle cx="32" cy="24" r="4.5" fill="#fff" opacity={Math.min(1, colours.gloss + 0.35)} />
              </>
            ) : (
              <ellipse cx="33" cy="20" rx="24" ry="13" transform="rotate(-24 33 20)" fill={`url(#${ids.gloss})`} />
            )}
            <ellipse cx="62" cy="104" rx="40" ry="10" fill="#fff" opacity={colours.gloss * 0.22} />
          </g>
        )}
        {cheekSpots(face, frame).map((spot, i) => (
          <ellipse key={`c${i}`} {...spot} fill={face.cheeks === "blush" ? colours.cheek : colours.eye} opacity={face.cheeks === "blush" ? 0.42 : 0.55} />
        ))}
        {eyeShapes(face, frame).map((eye, index) => {
          if (eye.kind === "arc") return <path key={index} d={eye.path} fill="none" stroke={colours.eye} strokeWidth={eye.stroke} strokeLinecap="round" />;
          const mask = eye.bite && `${ids.bite}-${index}`;
          // A glint where the light catches the eye, while it is open enough to hold one.
          const glint = detail && eye.height > eye.width * 0.55 ? Math.min(eye.width, eye.height) * 0.2 : 0;
          return (
            <g key={index} mask={mask ? `url(#${mask})` : undefined}>
              {mask && eye.bite && (
                // A happy squint: an oval rises from below and bites the eye into a crescent.
                <mask id={mask} maskUnits="userSpaceOnUse" x="-20" y="-20" width="140" height="140">
                  <rect x="-20" y="-20" width="140" height="140" fill="white" />
                  <ellipse cx={eye.bite.cx} cy={eye.bite.cy} rx={eye.bite.rx} ry={eye.bite.ry} fill="black" />
                </mask>
              )}
              <rect x={eye.x} y={eye.y} width={eye.width} height={eye.height} rx={eye.radius} fill={colours.eye} />
              {glint > 0 && (
                <>
                  <circle cx={eye.x + eye.width * 0.32} cy={eye.y + eye.height * 0.3} r={glint} fill="#fff" opacity={0.9} />
                  <circle cx={eye.x + eye.width * 0.62} cy={eye.y + eye.height * 0.58} r={glint * 0.45} fill="#fff" opacity={0.6} />
                </>
              )}
            </g>
          );
        })}
        {top?.front.map((part, i) =>
          part.paint === "halo" ? (
            <g key={`t${i}`}>
              <path d={part.d} fill="none" stroke="#F2BE4A" strokeOpacity={0.35} strokeWidth={(part.stroke ?? 4) * 2.2} />
              <path d={part.d} fill="none" stroke="#FFD86B" strokeWidth={part.stroke} />
            </g>
          ) : (
            <g key={`t${i}`}>
              <path d={part.d} fill={paint[part.paint]} />
              {detail && part.paint === "eye" && <circle cx="47.5" cy="-12.5" r="2.2" fill="#fff" opacity={0.85} />}
            </g>
          ),
        )}
        {face.prop !== "none" && <FaceProp key={face.prop} prop={face.prop} hand={`url(#${ids.fill})`} outline={colours.outline} moving={full} />}
      </g>
    </svg>
  );
}
