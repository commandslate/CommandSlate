// What the app and everything it runs cost the machine, read from the
// engine every two seconds while something shows it and the window is
// visible. Null until the second read: CPU needs two.
import { useEffect, useState } from "react";

import type { ResourcesReply } from "../../engine/wire.ts";
import { ask, useStore } from "../store.ts";

export const POLL_SECONDS = 2;

export type Group = ResourcesReply["groups"][number];
export type Process = Group["processes"][number];
export type Snapshot = {
  groups: Group[];
  cores: number;
  cpuPercent: number;
  memoryBytes: number;
  processCount: number;
};

const sum = <T>(items: T[], of: (item: T) => number): number => items.reduce((total, item) => total + of(item), 0);
export const groupCpu = (group: Group): number => sum(group.processes, (p) => p.cpuPercent);
export const groupMemory = (group: Group): number => sum(group.processes, (p) => p.memoryBytes);

function snapshot(reply: ResourcesReply): Snapshot {
  return {
    groups: reply.groups,
    cores: reply.cores,
    cpuPercent: sum(reply.groups, groupCpu),
    memoryBytes: sum(reply.groups, groupMemory),
    processCount: sum(reply.groups, (g) => g.processes.length),
  };
}

export function useResources(): Snapshot | null {
  const ready = useStore((s) => s.status?.state === "ready" && s.status.capabilities?.includes("res1") === true);
  const clientPid = useStore((s) => s.machine?.pid);
  const [value, setValue] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (!ready) return setValue(null);
    let live = true;
    let timer: number | undefined;
    const read = async () => {
      try {
        const reply = await ask({ type: "resources", clientPid }, "resources");
        if (live && !reply.measuring) setValue(snapshot(reply));
      } catch {
        if (live) setValue(null);
      }
    };
    const start = () => {
      if (timer !== undefined || document.hidden) return;
      void read();
      timer = window.setInterval(() => void read(), POLL_SECONDS * 1000);
    };
    const stop = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    // A hidden window shows nobody the figures, and a baseline from before
    // the pause would average over the gap; the engine's next read is long,
    // so the first one back is dropped as measuring would be.
    const visibility = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", visibility);
    start();
    return () => {
      live = false;
      stop();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [ready, clientPid]);
  return value;
}

const oneDecimal = (value: number): string => value.toFixed(1);

/** "512 MB", "1.4 GB". */
export function formatBytes(bytes: number): string {
  const mb = 1024 * 1024;
  const gb = 1024 * mb;
  if (bytes >= gb) return `${oneDecimal(bytes / gb)} GB`;
  if (bytes >= 10 * mb) return `${Math.round(bytes / mb)} MB`;
  return `${oneDecimal(bytes / mb)} MB`;
}

/** "3%", "0.4%", "<0.1%", "0%". */
export function formatCpu(percent: number): string {
  if (percent <= 0) return "0%";
  if (percent < 0.1) return "<0.1%";
  if (percent < 10) return `${oneDecimal(percent)}%`;
  return `${Math.round(percent)}%`;
}
