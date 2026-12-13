// Settings > Privacy > Diagnostics: recorded failures, newest first, filterable and
// copyable. Opening it clears the rail entry's badge.
import { ChevronDown, ChevronRight, Copy, FolderOpen } from "lucide-react";
import { useContext, useEffect, useReducer, useRef, useState } from "react";

import type { Stats } from "../../../engine/wire.ts";
import { diagnostics, entryText, hasDetail, type DiagnosticEntry } from "../../diagnostics/diagnostics.ts";
import { l10n } from "../../l10n.ts";
import { ask, notify } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Select } from "../../ui/Select.tsx";
import { Note } from "../../ui/Text.tsx";
import styles from "./DiagnosticsSection.module.scss";
import { SettingBlock, SettingGroup, SettingsSearchContext } from "./SettingRow.tsx";

/** How many entries "Copy last" puts on the clipboard. */
const COPY_COUNT = 50;

/** The most entries the page draws; the file keeps the rest. */
const SHOWN = 200;

const ALL = "";

/**
 * Rerenders on every new entry and keeps them marked seen while the page is
 * open. Shown among search results the entries stay unseen: the operator
 * has not opened the page.
 */
function useDiagnostics(): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const searched = useContext(SettingsSearchContext) !== null;
  useEffect(() => {
    if (!searched) diagnostics.markSeen();
    return diagnostics.subscribe(() => {
      if (!searched && diagnostics.unseenCount > 0) diagnostics.markSeen();
      bump();
    });
  }, [searched]);
}

async function copy(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
  notify("success", [l10n.diagnostics.copied]);
}

export function DiagnosticsSection() {
  useDiagnostics();
  const t = l10n.diagnostics;
  const [picked, setPicked] = useState(ALL);
  const [open, setOpen] = useState<Set<DiagnosticEntry>>(new Set());
  const [revealable, setRevealable] = useState(true);
  const reveal = async () => setRevealable(await window.commandslate.revealDiagnosticsLog().catch(() => false));
  const areas = diagnostics.areas;
  const area = areas.includes(picked) ? picked : ALL;
  const entries = diagnostics.entries.filter((e) => area === ALL || e.area === area);
  const toggle = (entry: DiagnosticEntry) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(entry)) next.add(entry);
      return next;
    });

  return (
    <SettingGroup title={t.recentFailures}>
      <SettingBlock>
        <Note>{t.intro}</Note>
      </SettingBlock>
      <SettingBlock>
        <div className={styles.controls}>
          {areas.length > 1 && (
            <Select label={t.area} value={area} options={[{ value: ALL, label: t.allAreas }, ...areas.map((a) => ({ value: a, label: a }))]} onChange={setPicked} />
          )}
          <Button variant="quiet" disabled={entries.length === 0} data-action="copy-recent" onClick={() => void copy(diagnostics.copyText(COPY_COUNT, area === ALL ? null : area))}>
            <Copy size={14} />
            {t.copyRecent(COPY_COUNT)}
          </Button>
          {/* Off once the log turns out to have no folder. */}
          <Button variant="quiet" disabled={!revealable} data-action="reveal-log" onClick={() => void reveal()}>
            <FolderOpen size={14} />
            {t.revealLog}
          </Button>
        </div>
      </SettingBlock>
      <StatsLines />
      <SettingBlock>
        {entries.length === 0 ? (
          <Note>{t.empty}</Note>
        ) : (
          <div className={styles.entries}>
            {entries.slice(0, SHOWN).map((entry, i) => (
              <EntryRow key={`${entry.time.getTime()}-${i}`} entry={entry} open={open.has(entry)} onToggle={() => toggle(entry)} />
            ))}
          </div>
        )}
      </SettingBlock>
    </SettingGroup>
  );
}

function EntryRow(props: { entry: DiagnosticEntry; open: boolean; onToggle: () => void }) {
  const { entry, open } = props;
  const t = l10n.diagnostics;
  // 24-hour with seconds in every language: a log is read against other logs.
  const two = (v: number) => String(v).padStart(2, "0");
  const time = `${two(entry.time.getHours())}:${two(entry.time.getMinutes())}:${two(entry.time.getSeconds())}`;
  const message = entry.suppressed > 0 ? `${entry.message}  ${t.heldBack(entry.suppressed)}` : entry.message;
  return (
    <div className={styles.entry} data-area={entry.area}>
      <div className={styles.line}>
        <button className={styles.toggle} aria-expanded={open} aria-label={entry.message} onClick={props.onToggle}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span className={styles.time}>{time}</span>
          <span className={styles.area}>{entry.area}</span>
          <span className={open ? styles.message : `${styles.message} ${styles.clipped}`}>{message}</span>
        </button>
        <IconButton aria-label={t.copyEntry} title={t.copyEntry} onClick={() => void copy(entryText(entry))}>
          <Copy size={13} />
        </IconButton>
      </div>
      {open && hasDetail(entry) && <div className={styles.detail}>{entryText(entry).split("\n").slice(1).join("\n").trimStart()}</div>}
    </div>
  );
}

const grouped = new Intl.NumberFormat("en");
const oneDecimal = new Intl.NumberFormat("en", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/**
 * The window drags, the engine's measurements and its git reads, polled every
 * two seconds while shown; the rate is output between two polls.
 */
function StatsLines() {
  const t = l10n.diagnostics;
  const [stats, setStats] = useState<Stats | null>(null);
  const [rate, setRate] = useState(0);
  const [drags, setDrags] = useState(0);
  const previous = useRef<{ bytes: number; at: number } | null>(null);
  useEffect(() => {
    let live = true;
    const poll = async () => {
      const [read, started] = await Promise.all([ask({ type: "stats" }, "stats").catch(() => null), window.commandslate.windowDrags().catch(() => 0)]);
      if (!live) return;
      setDrags(started);
      setStats(read);
      if (!read) {
        previous.current = null;
        setRate(0);
        return;
      }
      const now = { bytes: read.sessions.reduce((sum, s) => sum + s.bytesOut, 0), at: read.uptimeMs };
      const before = previous.current;
      // A restarted engine's counters start again from zero.
      if (before && now.at > before.at && now.bytes >= before.bytes) setRate(Math.floor(((now.bytes - before.bytes) * 1000) / (now.at - before.at)));
      previous.current = now;
    };
    void poll();
    const timer = setInterval(() => void poll(), 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const lagUs = stats ? Math.max(0, ...stats.isolates.map((i) => i.p99Us)) : 0;
  return (
    <>
      {/* The OS runs every move here, so none is refused (`countWindowDrags`). */}
      <SettingBlock>
        <Note>{t.windowDrags(drags, 0)}</Note>
      </SettingBlock>
      <SettingBlock>
        <Note>{stats ? t.engineStats(String(stats.pid), stats.sessions.length, oneDecimal.format(lagUs / 1000), grouped.format(Math.floor(rate / 1024))) : t.engineStatsNone}</Note>
      </SettingBlock>
      <SettingBlock>
        <GitReads stats={stats} />
      </SettingBlock>
    </>
  );
}

/**
 * How the engine's in-process git reads have gone since it started, and which
 * commands ran git instead. With no engine there are no counts to show.
 */
function GitReads(props: { stats: Stats | null }) {
  const t = l10n.diagnostics;
  if (!props.stats) return null;
  let served = 0;
  let unsupported = 0;
  let failed = 0;
  const fellBack: string[] = [];
  for (const s of props.stats.gitReads ?? []) {
    served += s.served;
    unsupported += s.unsupported;
    failed += s.failed;
    const ran = s.unsupported + s.failed;
    if (ran > 0) fellBack.push(`${s.command} ${ran}`);
  }
  return (
    <>
      <Note>{t.gitReads(grouped.format(served), grouped.format(unsupported), grouped.format(failed))}</Note>
      {fellBack.length > 0 && <Note>{t.gitReadsByCommand(fellBack.join(", "))}</Note>}
    </>
  );
}
