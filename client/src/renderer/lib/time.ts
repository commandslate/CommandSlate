import { useSyncExternalStore } from "react";

/** "14:05" today, "24 Nov, 14:05" on another day. */
export function clockTime(at: number): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (when.toDateString() === new Date().toDateString()) return time;
  return `${when.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

/** "8s", "2m 14s", "1h 03m". */
export function duration(millis: number): string {
  const seconds = Math.floor(millis / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** How long ago something was, in its largest whole unit, for the caller to word. */
export function since(at: number, now = Date.now()): { unit: "minute" | "hour" | "day" | "week" | "month"; count: number } {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return { unit: "minute", count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return { unit: "hour", count: hours };
  const days = Math.floor(hours / 24);
  if (days < 21) return { unit: "day", count: days };
  if (days < 60) return { unit: "week", count: Math.floor(days / 7) };
  return { unit: "month", count: Math.floor(days / 30) };
}

// Single shared 1-second clock so many mounted timers share one interval.
const clockListeners = new Set<() => void>();
let clockNow = Date.now();
let clockTimer: number | null = null;

function subscribeClock(listener: () => void): () => void {
  if (clockListeners.size === 0) {
    clockNow = Date.now();
    clockTimer = window.setInterval(() => {
      clockNow = Date.now();
      for (const fn of clockListeners) fn();
    }, 1000);
  }
  clockListeners.add(listener);
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer !== null) {
      window.clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

const noopSubscribe = () => () => {};
const getClockNow = () => clockNow;

/** The time now, re-read every second while `running`, backed by a single shared interval. */
export function useNow(running: boolean): number {
  return useSyncExternalStore(running ? subscribeClock : noopSubscribe, running ? getClockNow : getClockNow, getClockNow);
}
