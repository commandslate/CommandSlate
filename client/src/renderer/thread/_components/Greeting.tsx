// An empty thread's welcome, over its composer: the time of day and what to make,
// as a chat app greets a new chat, rather than a bare "no messages" line.
import { l10n } from "../../l10n.ts";
import styles from "./Greeting.module.scss";

/** The part of the day an hour falls in, for its greeting. */
export function partOfDay(hour: number): "morning" | "afternoon" | "evening" {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

/** The app's mark as a window on the time of day: its pane and prompt, with the sun or moon coming up behind the slate. */
function SkyPane(props: { part: ReturnType<typeof partOfDay> }) {
  const evening = props.part === "evening";
  return (
    <div className={styles.pane} data-sky={props.part} aria-hidden>
      <svg viewBox="0 0 176 112">
        {evening &&
          STARS.map(([x, y, r]) => <circle key={x} className={styles.star} cx={x} cy={y} r={r} />)}
        <g className={styles.orb}>
          <circle className={styles.halo} r="26" />
          {evening ? <path d="M4 -13A14 14 0 1 0 13 5A11.5 11.5 0 0 1 4 -13Z" /> : <circle r="14" />}
        </g>
        {!evening && (
          <>
            <path className={styles.cloud} d="M30 46a6 6 0 0 1 1-12a9 9 0 0 1 17-2a7 7 0 0 1 8 14z" />
            <path className={styles.cloud} d="M136 34a4 4 0 0 1 1-8a6 6 0 0 1 11-1a5 5 0 0 1 5 9z" />
          </>
        )}
        <path className={styles.far} d="M0 82L176 58V112H0z" />
        <path className={styles.near} d="M0 100L176 72V112H0z" />
        <path className={styles.edge} d="M0 82L176 58" />
        <path className={styles.chevron} d="M20 76l11 9.5l-11 9.5" />
        <rect className={styles.cursor} x="38" y="92" width="17" height="6" rx="2" />
      </svg>
    </div>
  );
}

/** The evening's stars: x, y and radius. */
const STARS = [
  [22, 30, 1.2],
  [44, 48, 0.9],
  [62, 24, 1.4],
  [84, 40, 1],
  [98, 20, 0.9],
  [152, 26, 1.3],
  [160, 48, 0.9],
] as const;

export function Greeting(props: { project?: string; hour?: number }) {
  const words = l10n.emptyThread.greeting;
  const part = partOfDay(props.hour ?? new Date().getHours());
  return (
    <div className={styles.greeting} data-part="thread-greeting">
      <SkyPane part={part} />
      <div className={styles.hello}>{words[part]}</div>
      <div className={styles.ask}>{props.project ? words.askIn(props.project) : words.ask}</div>
    </div>
  );
}
