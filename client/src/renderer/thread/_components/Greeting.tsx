import { useEffect, useState } from "react";
import { l10n } from "../../l10n.ts";
import styles from "./Greeting.module.scss";

/** The part of the day an hour falls in, for its greeting. */
export function partOfDay(hour: number): "morning" | "afternoon" | "evening" {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

/** Refresh an idle chat at the next local greeting change. */
function useGreetingDate() {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    let timer: number;
    function refresh() {
      const now = new Date();
      const h = now.getHours();
      setDate(now);
      const next = new Date(now);
      next.setHours(h < 5 ? 5 : h < 12 ? 12 : h < 18 ? 18 : 24, 0, 0, 0);
      timer = window.setTimeout(refresh, next.getTime() - now.getTime());
    }
    refresh();
    return () => window.clearTimeout(timer);
  }, []);
  return date;
}

function Pine({ x, y, size }: { x: number; y: number; size: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${size})`}>
      <path fill="var(--pine)" d="M-2 0v-7h-12l8-13h-5l8-14h-4l7-16 7 16H3l8 14H6l8 13H2v7z" />
      <path fill="var(--snow)" d="M0-50l7 16-7-5-7 5zM-5-30l-6 10 9-5 7 2-5-6zM-8-17l-6 10 11-6 8 2-5-5z" />
    </g>
  );
}

type Part = ReturnType<typeof partOfDay>;

function Coast({ part }: { part: Part }) {
  return (
    <>
      {part !== "evening" && (
        <path fill="none" stroke="var(--pine)" strokeWidth="1.6" strokeLinecap="round"
          d="M74 38q5-1 8 4 2-6 8-7M92 48q3-1 5 2 2-4 5-4" />
      )}
      {/* Headlands across the bay */}
      <path fill="var(--ridge)" d="M0 72Q24 62 57 85T114 89Q140 71 180 66V110H0Z" />
      <path fill="var(--pine)" opacity=".56" d="M180 78l-26 4-13 9-33 9h72z" />
      <rect y="100" width="180" height="80" fill="var(--water)" />
      <path fill="var(--pine)" opacity=".36" d="M0 118l78 6-37 4 139 7v45H0z" />
      <g strokeLinecap="round" fill="none">
        <path stroke="var(--snow)" opacity=".55" d="M0 101h180M87 115h9m-3 8h14m-32 10h6m-13 7h25m47-27h12m-10 4h25m-29 23h11m-50 17h29m-47 6h9" />
        <path className={styles.shimmer} transform={part === "morning" ? "translate(84)" : "translate(122)"}
          stroke="var(--glint)" strokeWidth="2" d="M-9 103h17m-13 4h8m-10 5h13m-8 5h12m-18 5h10m-14 6h14m-6 6h17m-27 7h15m-8 8h5" />
      </g>
      {/* Lantern and striped tower */}
      <path fill="var(--pine)" d="M34 64h22l-3 5H37zM38 62V51l7-6 7 6v11zM45 47v-6" stroke="var(--pine)" />
      <path className={styles.light} d="M40 53h10v8H40z" />
      <path fill="var(--snow)" d="M38 68h14l4 37H34z" />
      <path fill="#ef674e" d="M37 76h16l1 9H36zM35 94h20l1 9H34z" />
      <path fill="var(--pine)" opacity=".33" d="M38 68h6l-2 35h-8z" />
      <path fill="var(--pine)" d="M0 95l27 2 29 4 13 8 5 13 15 6H0z" />
      <path fill="var(--grass)" d="M0 91q28 9 46 8t25 12l-25-5-20 4-26-5z" />
      <path fill="var(--ridge)" d="M48 109l17 4 6 11-12-3zM18 113l19-4-8 14z" />
      {/* Sail and wake */}
      <g className={styles.boat}>
        <path fill="#fff6d7" d="M137 104v23h-16q12-10 16-23" />
        <path fill="#ff9267" d="M139 111l10 16h-10z" />
        <path fill="var(--pine)" d="M119 129h33l-6 5h-22z" />
        <path stroke="#fff9" d="M118 135h39m-28 3h10" />
      </g>
      <path fill="var(--pine)" d="M0 117l36 13 9 12 22 4 17 19 34 15H0zM180 134l-25 13-7 11-26 8-12 14h70z" />
      <path fill="var(--grass)" d="M0 114q36 7 45 28l-23-8zM150 157q5-13 30-25l-5 10z" />
    </>
  );
}

function Orb({ part, christmas }: { part: Part; christmas: boolean }) {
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
          {christmas ? <Christmas /> : <Coast part={part} />}
        </svg>
        {christmas && <div className={styles.flakes} />}
      </div>
    </div>
  );
}

function Christmas() {
  return (
    <>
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
      <path className={styles.light} d="M35 69l2 6 6 1-5 4 2 6-5-4-5 4 2-6-5-4 6-1z" />
      <path stroke="#ffe7a0" strokeWidth="3" strokeLinecap="round" strokeDasharray=".2 6"
        fill="none" className={styles.lights} d="M30 96q6 5 11 2M26 108q11 7 19-1M21 122q15 9 28-2" />
      <path stroke="#ffbd6d" strokeWidth="2.5" strokeLinecap="round" strokeDasharray=".2 5"
        fill="none" d="M70 105l20-19 18 18h18" />
      <path fill="#ef5258" d="M23 137h12v10H23zM38 130h10v14H38z" />
      <path stroke="#ffdf8e" strokeWidth="2" d="M29 137v10m14-17v14" />
    </>
  );
}

export function Greeting(props: { project?: string; hour?: number; christmas?: boolean }) {
  const words = l10n.emptyThread.greeting;
  const date = useGreetingDate();
  const part = partOfDay(props.hour ?? date.getHours());
  const christmas = props.christmas ?? (date.getMonth() === 11 && date.getDate() <= 26);
  return (
    <div className={styles.greeting} data-part="thread-greeting">
      <Orb part={part} christmas={christmas} />
      <div className={styles.hello}>{words[part]}</div>
      {props.project && <div className={styles.project}>{props.project}</div>}
    </div>
  );
}
