// What a workflow run or agent returned, drawn as UI rather than as JSON: a
// finding as a card (severity, title, where, what, verdicts), a yes/no as a
// badge, a map of numbers as bars or tiles, a list as cards, chips or
// bullets, any other map as labelled fields, and text as markdown.
import { Check, X } from "lucide-react";

import { Markdown } from "../../chat/_components/Markdown.tsx";
import { l10n } from "../../l10n.ts";
import {
  blank,
  BODY_KEYS,
  decoded,
  FILE_KEYS,
  formatNumber,
  isMap,
  isRecord,
  keyLabel,
  LINE_KEYS,
  MARKDOWN,
  numbers,
  SCORE_KEY,
  SEVERITY_KEYS,
  severityTone,
  short,
  TITLE_KEYS,
  type Data,
} from "../_lib/result.ts";
import styles from "./ResultView.module.scss";

function Prose(props: { text: string }) {
  const t = props.text.trim();
  if (!MARKDOWN.test(t)) return <p className={styles.prose}>{t}</p>;
  return (
    <div className={styles.markdown}>
      <Markdown text={t} />
    </div>
  );
}

function YesNo(props: { yes: boolean; label?: string }) {
  return (
    <span className={styles.chip} data-tone={props.yes ? "yes" : "no"}>
      {props.yes ? <Check size={11} /> : <X size={11} />}
      {props.label ?? (props.yes ? l10n.workflowResultYes : l10n.workflowResultNo)}
    </span>
  );
}

function Severity(props: { word: string }) {
  return (
    <span className={styles.severity} data-tone={severityTone(props.word)}>
      {props.word.toUpperCase()}
    </span>
  );
}

/** Numbers that do not compare (counts, times), each as a small tile. */
function Stats(props: { map: Data }) {
  return (
    <div className={styles.wrap}>
      {Object.entries(props.map).map(([k, v]) => (
        <div key={k} className={styles.stat}>
          <span className={styles.statValue}>{formatNumber(v as number)}</span>
          <span className={styles.statLabel}>{keyLabel(k)}</span>
        </div>
      ))}
    </div>
  );
}

/** Numbers by name as bars against the largest, the largest highlighted. */
function Bars(props: { map: Data }) {
  const entries = Object.entries(props.map).map(([k, v]) => [keyLabel(k), v as number] as const);
  const top = entries.reduce((m, [, n]) => Math.max(m, n), 0);
  return (
    <div className={styles.bars}>
      {entries.map(([name, n]) => (
        <div key={name} className={styles.bar}>
          <div className={styles.barHead}>
            <span className={styles.barName}>{name}</span>
            <span className={styles.barValue}>{formatNumber(n)}</span>
          </div>
          <div className={styles.track}>
            <div className={styles.fill} data-top={(n === top && top > 0) || undefined} style={{ width: `${top <= 0 ? 0 : Math.min(Math.max(n / top, 0), 1) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** One record (a finding, a verdict, an item): what names it, where it is, what it says, and its other fields under it. */
function RecordCard(props: { map: Data; depth: number }) {
  const { map } = props;
  const used = new Set<string>();
  const take = (keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = map[k];
      if (typeof v === "string" && v.trim() !== "") {
        used.add(k);
        return v.trim();
      }
    }
    return undefined;
  };
  const title = take(TITLE_KEYS);
  const severity = take(SEVERITY_KEYS);
  const file = take(FILE_KEYS);
  let line: number | undefined;
  for (const k of LINE_KEYS) {
    if (typeof map[k] === "number") {
      line = map[k] as number;
      used.add(k);
      break;
    }
  }
  const body = take(BODY_KEYS);
  const verdicts = Object.entries(map).filter(([, v]) => typeof v === "boolean");
  verdicts.forEach(([k]) => used.add(k));
  const rest = Object.entries(map).filter(([k, v]) => !used.has(k) && !blank(v));
  const where = file === undefined ? undefined : line === undefined ? file : `${file}:${line}`;
  return (
    <div className={styles.record} data-tone={severity === undefined ? undefined : severityTone(severity)}>
      {(severity !== undefined || verdicts.length > 0) && (
        <div className={styles.wrap}>
          {severity !== undefined && <Severity word={severity} />}
          {verdicts.map(([k, v]) => (
            <YesNo key={k} yes={v as boolean} label={keyLabel(k)} />
          ))}
        </div>
      )}
      {title !== undefined && <span className={styles.title}>{title}</span>}
      {where !== undefined && <span className={styles.where}>{where}</span>}
      {body !== undefined && body !== title && <Prose text={body} />}
      {rest.length > 0 && (
        <div className={styles.rest}>
          <Fields map={Object.fromEntries(rest)} depth={props.depth + 1} />
        </div>
      )}
    </div>
  );
}

const inline = (v: unknown): boolean => typeof v === "boolean" || typeof v === "number" || short(v);

/** A map's entries as labelled fields: a short value beside its label, a longer one under it. */
function Fields(props: { map: Data; depth: number }) {
  const entries = Object.entries(props.map)
    .map(([k, v]) => [k, decoded(v)] as const)
    .filter(([, v]) => !blank(v));
  if (entries.length === 0) return <span className={styles.none}>{l10n.workflowResultNone}</span>;
  return (
    <div className={styles.fields}>
      {entries.map(([key, value]) =>
        inline(value) ? (
          <div key={key} className={styles.inline}>
            <span className={styles.label}>{keyLabel(key)}</span>
            <Value value={value} depth={props.depth + 1} />
          </div>
        ) : (
          <div key={key} className={styles.field}>
            <span className={styles.label}>{Array.isArray(value) ? `${keyLabel(key)} · ${value.length}` : keyLabel(key)}</span>
            <Value value={value} depth={props.depth + 1} name={key} />
          </div>
        ),
      )}
    </div>
  );
}

/** A list: records as cards, short words as chips, anything else one under another. */
function List(props: { items: unknown[]; depth: number }) {
  const values = props.items.map(decoded);
  if (values.every((v) => typeof v === "number" || short(v))) {
    return (
      <div className={styles.wrap}>
        {values.map((v, i) => (
          <span key={i} className={styles.chip}>
            {typeof v === "number" ? formatNumber(v) : (v as string).trim()}
          </span>
        ))}
      </div>
    );
  }
  const prose = values.every((v) => typeof v === "string");
  return (
    <div className={prose ? styles.bullets : styles.items}>
      {values.map((v, i) =>
        prose ? (
          <div key={i} className={styles.bullet}>
            <span className={styles.mark}>•</span>
            <Prose text={v as string} />
          </div>
        ) : (
          <Value key={i} value={v} depth={props.depth + 1} />
        ),
      )}
    </div>
  );
}

function Value(props: { value: unknown; depth: number; name?: string }) {
  const v = decoded(props.value);
  if (blank(v)) return <span className={styles.none}>{l10n.workflowResultNone}</span>;
  if (typeof v === "string") return <Prose text={v} />;
  if (typeof v === "boolean") return <YesNo yes={v} />;
  if (typeof v === "number") return <span className={styles.number}>{formatNumber(v)}</span>;
  if (Array.isArray(v)) return <List items={v} depth={props.depth} />;
  if (isMap(v)) {
    if (isRecord(v)) return <RecordCard map={v} depth={props.depth} />;
    if (numbers(v) && SCORE_KEY.test(props.name ?? "")) return <Bars map={v} />;
    if (numbers(v)) return <Stats map={v} />;
    return <Fields map={v} depth={props.depth} />;
  }
  return <Prose text={String(v)} />;
}

/** A run's or agent's result as UI. */
export function ResultView(props: { value: unknown }) {
  return (
    <div className={styles.view} data-part="workflow-result">
      <Value value={props.value} depth={0} />
    </div>
  );
}
