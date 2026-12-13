// The end of one job's log, read as it is shown and drawn under its check as
// a small terminal: numbered lines in the job's own colours, each step a
// section that folds (the steps that went well start folded, so what broke
// leads), scrolled to its last line, under a header that stays put with the
// line count, a jump through the errors, fold, wrap, copy and open.
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleAlert, ExternalLink, LoaderCircle, SquareTerminal, WrapText } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { l10n } from "../l10n.ts";
import { CopyButton } from "../ui/CopyButton.tsx";
import { Refusal } from "../ui/Text.tsx";
import { openPage, opensInBrowser } from "./ci.ts";
import { CiButton } from "./CiButton.tsx";
import styles from "./JobLog.module.scss";
import { parseLog, type LogLine, type ParsedLog } from "./logFormat.ts";

export type LogRead = { text?: string; error?: string };

/** Lines the empty frame shows while the log is read, as wide as a log's lines run. */
const SKELETON = [62, 88, 45, 74, 30];

/** The steps that start folded: those with nothing wrong in them, except the last, where the job ended. */
function firstFolded(log: ParsedLog): Set<number> {
  const folded = new Set<number>();
  log.sections.forEach((section, i) => {
    if (i === log.sections.length - 1) return;
    const body = log.lines.slice(section.start + 1, section.end + 1);
    if (!body.some((line) => line.kind === "error" || line.kind === "warning")) folded.add(i);
  });
  return folded;
}

/** The first line of each run of error lines, a blank line not breaking a run: one failure's Expected and Received count once. */
function errorRuns(lines: LogLine[]): LogLine[] {
  const firsts: LogLine[] = [];
  let inRun = false;
  for (const line of lines) {
    if (line.kind === "error") {
      if (!inRun) firsts.push(line);
      inRun = true;
    } else if (line.spans.some((span) => span.text.trim())) inRun = false;
  }
  return firsts;
}

export function JobLog(props: {
  read: () => Promise<LogRead>;
  /** The job's page; with it, the header offers to open it. */
  url?: string;
}) {
  const [got, setGot] = useState<LogRead | null>(null);
  const [wrap, setWrap] = useState(false);
  const [folded, setFolded] = useState<Set<number>>(new Set());
  const [lit, setLit] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const errorAt = useRef(-1);
  // Read once, as the log opens: the reader is made anew on every draw of the row.
  const read = useRef(props.read);

  useEffect(() => {
    let shown = true;
    read
      .current()
      .then((log) => shown && setGot(log))
      .catch((e: Error) => shown && setGot({ error: e.message }));
    return () => {
      shown = false;
    };
  }, []);

  const log = useMemo(() => (got?.text ? parseLog(got.text) : null), [got?.text]);
  const errors = useMemo(() => (log ? errorRuns(log.lines) : []), [log]);

  useEffect(() => {
    if (log) setFolded(firstFolded(log));
  }, [log]);

  useEffect(() => {
    if (got?.text && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [got]);

  useEffect(() => {
    if (lit === null) return;
    const off = setTimeout(() => setLit(null), 1200);
    return () => clearTimeout(off);
  }, [lit]);

  const toggle = (section: number) =>
    setFolded((was) => {
      const next = new Set(was);
      if (!next.delete(section)) next.add(section);
      return next;
    });

  // Each press goes to the next error, round again after the last, opening its step if folded.
  const nextError = () => {
    if (!errors.length) return;
    errorAt.current = (errorAt.current + 1) % errors.length;
    const line = errors[errorAt.current]!;
    if (line.section !== undefined && folded.has(line.section)) toggle(line.section);
    setLit(line.n);
    requestAnimationFrame(() => box.current?.querySelector(`[data-n="${line.n}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  };

  if (!got)
    return (
      <div className={styles.frame} data-pr-log="reading" aria-busy>
        <div className={styles.head}>
          <LoaderCircle size={13} className={styles.spin} />
          <span className={styles.title}>{l10n.pullRequests.readingLog}</span>
        </div>
        <div className={styles.skeleton} aria-hidden>
          {SKELETON.map((width, i) => (
            <span key={i} style={{ width: `${width}%`, animationDelay: `${i * 90}ms` }} />
          ))}
        </div>
      </div>
    );
  if (!got.text || !log)
    return (
      <div className={styles.unreadable} data-pr-log="unreadable">
        <CircleAlert size={13} />
        <Refusal>{got.error || l10n.pullRequests.logUnreadable}</Refusal>
      </div>
    );

  const anyFolded = folded.size > 0;
  const shown = log.lines.filter((line) => line.section === undefined || !folded.has(line.section));
  return (
    <div className={styles.frame}>
      <div className={styles.head}>
        <SquareTerminal size={13} className={styles.mark} />
        <span className={styles.title}>{l10n.pullRequests.log}</span>
        <span className={styles.count}>{l10n.ciLogLines(log.lines.length)}</span>
        {errors.length > 0 && (
          <button type="button" className={styles.errors} title={l10n.ciLogNextError} data-action="next-log-error" onClick={nextError}>
            <CircleAlert size={11} />
            {l10n.ciLogErrors(errors.length)}
          </button>
        )}
        <span className={styles.tools}>
          {log.sections.length > 0 && (
            <CiButton
              icon
              title={anyFolded ? l10n.ciLogUnfoldAll : l10n.ciLogFoldAll}
              aria-label={anyFolded ? l10n.ciLogUnfoldAll : l10n.ciLogFoldAll}
              data-action="fold-log"
              onClick={() => setFolded(anyFolded ? new Set() : new Set(log.sections.map((_, i) => i)))}
            >
              {anyFolded ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
            </CiButton>
          )}
          <CiButton
            icon
            title={wrap ? l10n.pullRequests.unwrapLog : l10n.pullRequests.wrapLog}
            aria-label={wrap ? l10n.pullRequests.unwrapLog : l10n.pullRequests.wrapLog}
            aria-pressed={wrap}
            data-action="wrap-log"
            onClick={() => setWrap((w) => !w)}
          >
            <WrapText size={13} />
          </CiButton>
          <CopyButton text={got.text} label={l10n.pullRequests.copyLog} />
          {opensInBrowser(props.url) && (
            <CiButton icon title={l10n.ciOpenJobHint(props.url)} aria-label={l10n.ciOpenJob} data-action="open-log-job" onClick={() => openPage(props.url)}>
              <ExternalLink size={13} />
            </CiButton>
          )}
        </span>
      </div>
      <div ref={box} className={styles.log} data-pr-log="read" data-wrap={wrap || undefined} tabIndex={0}>
        <div className={styles.lines}>
          {shown.map((line, i) => (
            <Fragment key={line.n}>
              <Line line={line} folded={line.opens !== undefined && folded.has(line.opens)} lit={lit === line.n} hidden={line.opens === undefined ? 0 : log.sections[line.opens]!.end - log.sections[line.opens]!.start} onFold={toggle} />
              {i < shown.length - 1 ? "\n" : null}
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

/** One numbered line; a step header carries its fold and, folded, how many lines it hides. */
function Line(props: { line: LogLine; folded: boolean; lit: boolean; hidden: number; onFold: (section: number) => void }) {
  const { line } = props;
  const opens = line.opens;
  return (
    <div
      className={styles.line}
      data-kind={line.kind}
      data-n={line.n}
      data-lit={props.lit || undefined}
      data-folded={props.folded || undefined}
    >
      {opens !== undefined ? (
        <button
          type="button"
          className={styles.fold}
          aria-expanded={!props.folded}
          title={props.folded ? l10n.ciLogUnfold : l10n.ciLogFold}
          aria-label={props.folded ? l10n.ciLogUnfold : l10n.ciLogFold}
          data-action="fold-log-step"
          onClick={() => props.onFold(opens)}
        >
          <ChevronRight size={11} />
        </button>
      ) : (
        <span aria-hidden />
      )}
      <span className={styles.text} data-hidden={props.folded ? l10n.ciLogFolded(props.hidden) : undefined}>
        {line.spans.map((span, j) =>
          span.tone || span.ansi !== undefined || span.bold ? (
            <span key={j} data-tone={span.tone} data-ansi={span.ansi} data-bold={span.bold || undefined}>
              {span.text}
            </span>
          ) : (
            span.text
          ),
        )}
      </span>
    </div>
  );
}
