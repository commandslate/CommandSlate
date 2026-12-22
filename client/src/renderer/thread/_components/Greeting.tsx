import { useEffect, useState } from "react";
import { l10n } from "../../l10n.ts";
import styles from "./Greeting.module.scss";

/** The part of the day an hour falls in, for its greeting. */
export function partOfDay(hour: number): "morning" | "afternoon" | "evening" {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}


type Part = ReturnType<typeof partOfDay>;

/** Refresh an idle chat at the next local greeting change. */
function usePartOfDay(hour?: number): Part {
  const [part, setPart] = useState(() => partOfDay(new Date().getHours()));
  useEffect(() => {
    if (hour !== undefined) return;
    let timer: number;
    function refresh() {
      const now = new Date();
      const h = now.getHours();
      setPart(partOfDay(h));
      const next = new Date(now);
      next.setHours(h < 5 ? 5 : h < 12 ? 12 : h < 18 ? 18 : 29, 0, 0, 0);
      timer = window.setTimeout(refresh, next.getTime() - now.getTime());
    }
    refresh();
    return () => window.clearTimeout(timer);
  }, [hour]);
  return hour === undefined ? part : partOfDay(hour);
}

function Pine({ x, y, size }: { x: number; y: number; size: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${size})`}>
      <path fill="var(--pine)" d="M-2 0v-7h-12l8-13h-5l8-14h-4l7-16 7 16H3l8 14H6l8 13H2v7z" />
      <path fill="var(--snow)" d="M0-50l7 16-7-5-7 5zM-5-30l-6 10 9-5 7 2-5-6zM-8-17l-6 10 11-6 8 2-5-5z" />
    </g>
  );
}

function SnowGlobe({ part }: { part: Part }) {
  return (
    <div className={styles.globe} data-sky={part} aria-hidden>
      <div className={styles.glass}>
        <svg viewBox="0 0 180 180">
          {part === "evening" ? (
            <>
              <path className={styles.aurora} d="M0 80Q40 10 75 44T180 20" />
              <path fill="#fff7d9" d="M127 30a16 16 0 1 0 14 21 15 15 0 0 1-14-21" />
              <path fill="white" d="M68 20l2 6 5 2-5 1-2 6-1-6-6-1 6-2zM36 49l1 4 4 1-4 1-1 4-1-4-4-1 4-1z" />
            </>
          ) : (
            <>
              <circle className={styles.sun} cx={part === "morning" ? 74 : 120} cy={part === "morning" ? 71 : 41} r="16" />
              <path className={styles.cloud} d="M18 55q10-6 18-5a12 12 0 0 1 23-3q10-3 17 8zM111 68q8-5 16-5a10 10 0 0 1 19-2q10 0 18 7z" />
            </>
          )}
          {/* Alpine ridge and snow caps */}
          <path fill="var(--ridge)" d="M0 93l42-32 37 36 31-39 32 33 24-16 20 30v30H0z" />
          <path fill="var(--snow)" d="M20 78l22-17 24 23-18-9-4 6-5-9zM88 86l22-28 24 25-17-9-2 9-8-12z" />
          <path fill="var(--shade)" d="M0 70l65 43 22-19 19 9 74-23v100H0z" />
          <path fill="var(--snow)" d="M0 107q54 21 94 8t86-8v73H0z" />
          <Pine x={55} y={124} size={0.82} />
          <Pine x={128} y={118} size={0.56} />
          {/* Cabin */}
          <path fill="#804842" d="M73 123V99l17-16 17 16v24z" />
          <path fill="#452e40" d="M107 123V99h17v24zM99 88V76h7v15z" />
          <path fill="var(--pine)" d="M90 82h20l19 19h-22z" />
          <path fill="none" stroke="var(--snow)" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" d="M68 102l22-20h20l19 19M90 82l19 19" />
          <path className={styles.light} d="M85 120v-15h10v15zM87 96h6v5h-6zM112 105h7v8h-7z" />
          <path fill="var(--shade)" d="M0 130q61-22 107-9t73-7v66H0z" />
          <path fill="var(--snow)" d="M0 117q47 1 99 20t81-10v53H0z" />
          <Pine x={35} y={141} size={1.25} />
          <Pine x={146} y={140} size={1.1} />
          <Pine x={126} y={150} size={0.72} />
        </svg>
        <div className={styles.flakes} />
      </div>
      <div className={styles.base}>
        <svg viewBox="0 0 28 16" width="24">
          <path d="M4 3l6 5-6 5m11 0h8" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </div>
  );
}

export function Greeting(props: { project?: string; hour?: number }) {
  const words = l10n.emptyThread.greeting;
  const part = usePartOfDay(props.hour);
  return (
    <div className={styles.greeting} data-part="thread-greeting">
      <SnowGlobe part={part} />
      <div className={styles.hello}>{words[part]}</div>
      <div className={styles.ask}>{props.project ? words.askIn(props.project) : words.ask}</div>
    </div>
  );
}
