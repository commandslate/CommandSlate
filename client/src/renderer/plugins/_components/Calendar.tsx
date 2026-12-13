// The deck catalog's Calendar: a month or a week of days with the plugin's
// events on them. The reader steps between months or weeks, back to today,
// and between the two views; in the month grid the arrows move a day or a
// week, Home and End to the week's ends, Page Up and Page Down a month.
// Pressing a day sends the day action with its `date`; pressing an event
// sends the event action with `event` and `date`, read in that event's place.
import { createComponentImplementation } from "@a2ui/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import type { Tone } from "../_lib/apis.ts";
import { addMonths, dateOf, eventsOn, isMultiDay, isoDay, monthGrid, parseWhen, placeEvents, stepDay, timeLabel, today, weekBars, weekOf, type Bar, type Day, type Placed } from "../_lib/calendarGrid.ts";
import { CalendarApi } from "../_lib/dataViewApis.ts";
import { cellText, rowKeyOf } from "../_lib/dataViews.ts";
import { isHeldPress, useLatest } from "../_lib/latest.ts";
import { sendScoped } from "../_lib/scopedAction.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./DataViews.module.scss";

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const TONES = new Set(["info", "success", "warning", "danger"]);
/** The most events a day of the month grid lists before "+N more", which opens its week. */
const MONTH_CELL_EVENTS = 3;
/** The most lines of multi-day bars a month week draws; bars past them count in its days' "+N more". */
const MONTH_BAR_LANES = 3;
/** The most dots a day shows at narrow widths, before its count. */
const DOTS = 3;

const utc = (day: Day) => new Date(day * 86_400_000);
const fmt = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" });
const MONTH_TITLE = fmt({ month: "long", year: "numeric" });
const WEEKDAY_SHORT = fmt({ weekday: "short" });
const WEEKDAY_LONG = fmt({ weekday: "long" });
const FULL_DATE = fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
const SHORT_DATE = fmt({ day: "numeric", month: "short" });

export const PluginCalendar = createComponentImplementation(CalendarApi, ({ props, context, accessibilityRef }) => {
  const titleId = useId();
  const raw = context.componentModel.properties;
  const weekStart = props.weekStart === "sunday" ? 0 : 1;
  const opening = parseWhen(text(props.date))?.day ?? today();
  const [view, setView] = useState<"month" | "week">(props.view ?? "month");
  const [focus, setFocusState] = useState<Day>(opening);
  // The focused day as of the last key or press: keys sent faster than the
  // grid redraws step on from where the last one left.
  const focusNow = useLatest(focus);
  const setFocus = (day: Day) => {
    focusNow.current = day;
    setFocusState(day);
  };
  const moved = useRef(false);
  const cells = useRef(new Map<Day, HTMLElement>());

  // A new date from the plugin moves the calendar there.
  useEffect(() => setFocus(opening), [opening]);
  useEffect(() => {
    if (props.view) setView(props.view);
  }, [props.view]);
  // Focus follows the focused day before the next key is sent.
  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    cells.current.get(focus)?.focus();
  });

  const events: unknown[] = Array.isArray(props.events) ? props.events : [];
  const placed = useMemo(() => placeEvents(events), [events]);
  const byIndex = useMemo(() => new Map(placed.map((p) => [p.index, p])), [placed]);
  const agenda = eventsOn(placed, focus);
  const now = today();
  const { year, month } = dateOf(focus);
  const weeks = view === "month" ? monthGrid(year, month, weekStart) : [weekOf(focus, weekStart)];
  const days = weeks[0];

  const step = (dir: -1 | 1) => setFocus(view === "month" ? addMonths(focusNow.current, dir) : focusNow.current + dir * 7);
  const title = view === "month" ? MONTH_TITLE.format(utc(focus)) : l10n.dataViews.weekOf(SHORT_DATE.format(utc(days[0])), SHORT_DATE.format(utc(days[6])), dateOf(days[6]).year);

  const event = (p: Placed) => events[p.index] as Record<string, unknown>;
  const sendDay = (day: Day) => void sendScoped(context, raw.dayAction, null, null, { date: isoDay(day) });
  const sendEvent = (p: Placed, day: Day) =>
    void sendScoped(context, raw.eventAction, raw.events, [p.index], { event: rowKeyOf(event(p), p.index, "id"), date: isoDay(day) });

  // One handler for the whole grid, acting on the focused day whichever cell the
  // key reaches; a key on an event chip or "+N more" is that button's own.
  const onGridKey = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).getAttribute("role") !== "gridcell") return;
    const day = focusNow.current;
    if (isHeldPress(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      sendDay(day);
      return;
    }
    const next = stepDay(day, view === "week" && (e.key === "ArrowUp" || e.key === "ArrowDown") ? "" : e.key, weekStart);
    if (next === null) return;
    e.preventDefault();
    moved.current = true;
    setFocus(next);
  };

  const chip = (p: Placed, day: Day, tabbable: boolean) => {
    const ev = event(p);
    const time = p.minutes !== null && p.first === day ? timeLabel(p.minutes) : "";
    const name = cellText(ev.title) || l10n.dataViews.untitled;
    return (
      <button
        key={p.index}
        type="button"
        tabIndex={tabbable ? 0 : -1}
        className={cx(styles.event, toneOf(p))}
        aria-label={time ? l10n.dataViews.eventAt(name, time) : name}
        onClick={(e) => {
          e.stopPropagation();
          sendEvent(p, day);
        }}
      >
        {time && <span className={styles.eventTime}>{time}</span>}
        <span className={styles.eventTitle}>{name}</span>
      </button>
    );
  };

  const toneOf = (p: Placed) => {
    const tone = text(event(p).tone);
    return TONES.has(tone) ? styles[tone as Exclude<Tone, "neutral">] : undefined;
  };

  /** A multi-day event as one bar from [day] across [bar]'s columns of [week], drawn in that day's cell. */
  const barButton = (bar: Bar, week: Day[], day: Day) => {
    const p = byIndex.get(bar.index);
    if (!p) return null;
    const name = cellText(event(p).title) || l10n.dataViews.untitled;
    const covers = week[bar.from] <= focus && focus <= week[bar.to];
    return (
      <button
        key={`bar-${bar.index}`}
        type="button"
        tabIndex={covers ? 0 : -1}
        className={cx(styles.event, styles.bar, toneOf(p), bar.before && styles.barBefore, bar.after && styles.barAfter)}
        style={{ "--span": bar.to - bar.from + 1, "--lane": bar.lane } as CSSProperties}
        aria-label={l10n.dataViews.eventSpan(name, SHORT_DATE.format(utc(p.first)), SHORT_DATE.format(utc(p.last)))}
        onClick={(e) => {
          e.stopPropagation();
          sendEvent(p, day);
        }}
      >
        <span className={styles.eventTitle}>{name}</span>
      </button>
    );
  };

  const dayCell = (day: Day, inMonth: boolean, week: Day[], bars: Bar[], lanes: number) => {
    const on = eventsOn(placed, day);
    const col = day - week[0];
    // Multi-day events are bars across the week; the day itself lists its one-day events.
    const singles = on.filter((p) => !isMultiDay(p));
    const hiddenBars = bars.filter((b) => b.from <= col && col <= b.to && b.lane >= lanes).length;
    const limit = view === "month" ? Math.max(0, MONTH_CELL_EVENTS - lanes) : singles.length;
    const more = hiddenBars + Math.max(0, singles.length - limit);
    const isFocus = day === focus;
    return (
      <div
        key={day}
        ref={(el) => {
          if (el) cells.current.set(day, el);
          else cells.current.delete(day);
        }}
        role="gridcell"
        tabIndex={isFocus ? 0 : -1}
        aria-selected={isFocus}
        aria-current={day === now ? "date" : undefined}
        aria-label={l10n.dataViews.dayLabel(FULL_DATE.format(utc(day)), on.length)}
        className={cx(styles.day, view === "week" && styles.weekDay, !inMonth && styles.outside, day === now && styles.today, isFocus && styles.focusDay)}
        onFocus={(e) => {
          // Focus a key has just sent elsewhere wins over the cell it is leaving.
          if (e.target === e.currentTarget && !moved.current) setFocus(day);
        }}
        onClick={() => {
          setFocus(day);
          sendDay(day);
        }}
      >
        {view === "month" && (
          <span className={styles.dayNumber} aria-hidden>
            {dateOf(day).date}
          </span>
        )}
        {bars.filter((b) => b.from === col && b.lane < lanes).map((b) => barButton(b, week, day))}
        {lanes > 0 && <span className={styles.barSpace} aria-hidden />}
        {/* At narrow widths a day shows a dot per event; the focused day's list is under the grid. */}
        {on.length > 0 && (
          <span className={styles.dayDots} aria-hidden>
            {on.slice(0, DOTS).map((p) => (
              <span key={p.index} className={cx(styles.dot, toneOf(p))} />
            ))}
            {on.length > DOTS && <span className={styles.dotCount}>{on.length}</span>}
          </span>
        )}
        <div className={styles.dayEvents}>
          {singles.slice(0, limit).map((p) => chip(p, day, isFocus))}
          {more > 0 && (
            <button
              type="button"
              tabIndex={isFocus ? 0 : -1}
              className={styles.more}
              onClick={(e) => {
                e.stopPropagation();
                setFocus(day);
                setView("week");
              }}
            >
              {l10n.dataViews.more(more)}
            </button>
          )}
        </div>
      </div>
    );
  };

  const label = text(props.label);
  return (
    <div ref={accessibilityRef} className={styles.calendar} style={weightStyle(props.weight)}>
      <div className={styles.calendarHead}>
        <span id={titleId} className={styles.title} aria-live="polite">
          {title}
        </span>
        <div className={styles.calendarNav}>
          <IconButton type="button" aria-label={view === "month" ? l10n.dataViews.previousMonth : l10n.dataViews.previousWeek} title={view === "month" ? l10n.dataViews.previousMonth : l10n.dataViews.previousWeek} onClick={() => step(-1)}>
            <ChevronLeft size={14} aria-hidden />
          </IconButton>
          <Button type="button" variant="quiet" onClick={() => setFocus(now)}>
            {l10n.dataViews.today}
          </Button>
          <IconButton type="button" aria-label={view === "month" ? l10n.dataViews.nextMonth : l10n.dataViews.nextWeek} title={view === "month" ? l10n.dataViews.nextMonth : l10n.dataViews.nextWeek} onClick={() => step(1)}>
            <ChevronRight size={14} aria-hidden />
          </IconButton>
          <div className={styles.viewSwitch} role="group" aria-label={l10n.dataViews.view}>
            {(["month", "week"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} className={cx(styles.viewButton, view === v && styles.viewOn)} onClick={() => setView(v)}>
                {v === "month" ? l10n.dataViews.month : l10n.dataViews.week}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div role="grid" aria-labelledby={label ? undefined : titleId} aria-label={label || undefined} className={styles.monthGrid} data-view={view} onKeyDown={onGridKey}>
        <div role="row" className={styles.weekRow}>
          {days.map((day) => (
            <div key={day} role="columnheader" className={cx(styles.weekday, view === "week" && day === now && styles.today)} aria-label={WEEKDAY_LONG.format(utc(day))}>
              {view === "month" ? WEEKDAY_SHORT.format(utc(day)) : `${WEEKDAY_SHORT.format(utc(day))} ${dateOf(day).date}`}
            </div>
          ))}
        </div>
        {weeks.map((week) => {
          const bars = weekBars(placed, week);
          const lanes = Math.min(view === "month" ? MONTH_BAR_LANES : Infinity, bars.reduce((most, b) => Math.max(most, b.lane + 1), 0));
          return (
            <div key={week[0]} role="row" className={styles.weekRow} style={{ "--lanes": lanes } as CSSProperties}>
              {week.map((day) => dayCell(day, view === "week" || dateOf(day).month === month, week, bars, lanes))}
            </div>
          );
        })}
      </div>
      <section className={styles.agenda} aria-label={FULL_DATE.format(utc(focus))}>
        <span className={styles.agendaTitle}>{FULL_DATE.format(utc(focus))}</span>
        {agenda.length === 0 ? (
          <p className={styles.empty}>{l10n.dataViews.noEvents}</p>
        ) : (
          <ul className={styles.agendaList}>
            {agenda.map((p) => {
              const name = cellText(event(p).title) || l10n.dataViews.untitled;
              const when = isMultiDay(p) ? `${SHORT_DATE.format(utc(p.first))} – ${SHORT_DATE.format(utc(p.last))}` : p.minutes !== null ? timeLabel(p.minutes) : "";
              return (
                <li key={p.index}>
                  <button type="button" className={cx(styles.event, styles.agendaEvent, toneOf(p))} onClick={() => sendEvent(p, focus)}>
                    {when && <span className={styles.eventTime}>{when}</span>}
                    <span>{name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
});
