// How an agent's news reaches the operator: a
// system notification while CommandSlate is in the background, a workspace
// chip for a thread that is not on screen while it is in front, or nothing.
// `NoticeCenter` owns the system side: it batches a burst into one
// notification, replaces rather than stacks, badges the Dock and withdraws
// what the operator has seen. The engine says what happened (`agentNews`);
// the settings here say whether and how the operator hears of it.
import type { SystemNotice } from "../../shared/bridge.ts";
import { l10n } from "../l10n.ts";

/** The minimum turn lengths Settings offers, in seconds; 0 is any length. */
export const MIN_REPLY_SECONDS = [0, 30, 60, 300];

/** How long a delivered notification stays in the OS list, in seconds; 0 leaves it. */
export const CLEAR_AFTER_SECONDS = [10, 30, 60, 300, 0];
const DEFAULT_CLEAR_AFTER = 60;

/** What the operator wants to hear about, stored under `notifications` in settings.json. */
export type NoticeSettings = {
  replies: boolean;
  needsYou: boolean;
  failures: boolean;
  teammates: boolean;
  minReplySeconds: number;
  workspaceChips: boolean;
  sound: boolean;
  showNames: boolean;
  grouped: boolean;
  clearAfterSeconds: number;
  clearOnFocus: boolean;
  dockBadge: boolean;
  bounceDock: boolean;
  /** Nothing is announced before this moment, in ms; null is not paused. */
  pausedUntil: number | null;
};

/** A missing field reads as its default. */
export function noticeSettingsOf(raw: unknown): NoticeSettings {
  const map = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const flag = (key: string) => map[key] !== false;
  const int = (key: string) => (typeof map[key] === "number" && Number.isInteger(map[key]) ? (map[key] as number) : null);
  const min = int("minReplySeconds");
  const clear = int("clearAfterSeconds");
  const paused = typeof map.pausedUntil === "string" ? Date.parse(map.pausedUntil) : NaN;
  return {
    replies: flag("replies"),
    needsYou: flag("needsYou"),
    failures: flag("failures"),
    teammates: flag("teammates"),
    minReplySeconds: min !== null && min > 0 ? min : 0,
    // Stored under its older name.
    workspaceChips: flag("boardChips"),
    sound: flag("sound"),
    showNames: flag("showNames"),
    grouped: flag("grouped"),
    clearAfterSeconds: clear !== null && clear >= 0 ? clear : DEFAULT_CLEAR_AFTER,
    clearOnFocus: flag("clearOnFocus"),
    dockBadge: flag("dockBadge"),
    bounceDock: flag("bounceDock"),
    pausedUntil: Number.isNaN(paused) ? null : paused,
  };
}

export function noticeSettingsJson(s: NoticeSettings): Record<string, unknown> {
  return {
    replies: s.replies,
    needsYou: s.needsYou,
    failures: s.failures,
    teammates: s.teammates,
    minReplySeconds: s.minReplySeconds,
    boardChips: s.workspaceChips,
    sound: s.sound,
    showNames: s.showNames,
    grouped: s.grouped,
    clearAfterSeconds: s.clearAfterSeconds,
    clearOnFocus: s.clearOnFocus,
    dockBadge: s.dockBadge,
    bounceDock: s.bounceDock,
    ...(s.pausedUntil !== null ? { pausedUntil: new Date(s.pausedUntil).toISOString() } : {}),
  };
}

/** What settings.json keeps for [s]: nothing when every choice is the default, so the page reads as unchanged. */
export function storedNoticeSettings(s: NoticeSettings): Record<string, unknown> | null {
  const json = noticeSettingsJson(s);
  return JSON.stringify(json) === JSON.stringify(noticeSettingsJson(noticeSettingsOf(null))) ? null : json;
}

export const isPaused =(s: NoticeSettings, now: number) => s.pausedUntil !== null && now < s.pausedUntil;

/** watchEnded and watchFailed: something an agent left running ended (watch1). */
export type NoticeKind = "finished" | "needsYou" | "failed" | "watchEnded" | "watchFailed";

/** Higher wins when one notification has to stand for several. */
const URGENCY: Record<NoticeKind, number> = { needsYou: 3, watchFailed: 2, failed: 1, watchEnded: 0, finished: 0 };

/** The kinds that call the operator over: the Dock bounces for them. */
const LOUD: ReadonlySet<NoticeKind> = new Set(["needsYou", "watchFailed"]);

/** What a teammate's notice opens is its id behind this. */
export const TEAMMATE_PREFIX = "teammate:";

/** One piece of news. `target` is what a click opens: a thread id, or a teammate's behind `TEAMMATE_PREFIX`. */
type AgentNotice = {
  kind: NoticeKind;
  target: string;
  /** The workspace the target is in, so a click can get there. */
  workspaceDir: string;
  name: string;
  at: number;
  teammate: boolean;
  /** The workspace's name; with several, the thread's alone is not enough. */
  workspace: string;
  /** A watch's end: what ended, and its exit code when the harness said. */
  watch?: { label: string; exitCode?: number };
};

export type Route = "none" | "system" | "workspace";

/** Where `kind` goes. `onScreen` is the operator looking at that very chat; `workspaceVisible` is its workspace being in front. */
export function routeNotice(p: {
  kind: NoticeKind;
  settings: NoticeSettings;
  appFocused: boolean;
  onScreen: boolean;
  workspaceVisible: boolean;
  now: number;
  teammate: boolean;
  turnMs?: number;
}): Route {
  const { settings } = p;
  if (isPaused(settings, p.now)) return "none";
  const wanted = {
    finished: (p.teammate ? settings.teammates : settings.replies) && (p.turnMs === undefined || p.turnMs / 1000 >= settings.minReplySeconds),
    needsYou: settings.needsYou,
    failed: settings.failures,
    // The space's "When a background task ends" already chose to be told: the engine sends none otherwise.
    watchEnded: true,
    watchFailed: true,
  }[p.kind];
  if (!wanted) return "none";
  if (!p.appFocused) return "system";
  if (p.onScreen || !p.workspaceVisible || !settings.workspaceChips) return "none";
  return "workspace";
}

/** What the center posts through: the Electron bridge in the app. */
interface NoticeSink {
  post(notice: SystemNotice): Promise<boolean>;
  clear(ids?: string[]): void;
  setBadge(count: number): void;
  requestAttention(): void;
}

/** A system notification's words for one notice; with `names` off nothing in it says which thread or teammate. */
function singleNoticeText(notice: AgentNotice, names: boolean): { title: string; body: string } {
  const t = l10n.notices;
  if (!names) {
    const title = {
      finished: t.anonFinishedTitle,
      needsYou: t.anonNeedsYouTitle,
      failed: t.anonFailedTitle,
      watchEnded: t.anonWatchEndedTitle,
      watchFailed: t.anonWatchFailedTitle,
    }[notice.kind];
    return { title, body: notice.kind === "needsYou" ? t.anonNeedsYouBody : t.anonBody };
  }
  const label = notice.watch?.label ?? "";
  const body = {
    finished: notice.teammate ? t.teammateRepliedBody : t.finishedBody,
    needsYou: t.needsYouBody,
    failed: t.failedBody,
    watchEnded: t.watchEndedBody(label, notice.watch?.exitCode),
    watchFailed: t.watchFailedBody(label, notice.watch?.exitCode),
  }[notice.kind];
  return { title: notice.workspace ? t.titleInWorkspace(notice.name, notice.workspace) : notice.name, body };
}

/** One notification standing for several notices. */
function summaryNoticeText(notices: AgentNotice[], names: boolean): { title: string; body: string } {
  const t = l10n.notices;
  const count = notices.length;
  const title = notices.every((n) => n.kind === "finished") ? t.summaryReplies(count) : t.summaryMixed(count);
  if (!names) return { title, body: t.anonSummaryBody };
  // Most urgent first, then newest.
  const newest = [...notices].reverse();
  const ordered = (["needsYou", "watchFailed", "failed", "watchEnded", "finished"] as const).flatMap((kind) => newest.filter((n) => n.kind === kind));
  const workspaces = new Set(ordered.map((n) => n.workspace));
  const only = workspaces.size === 1 ? [...workspaces][0]! : "";
  if (only) return { title, body: t.summaryInWorkspace(only, ordered.map((n) => n.name).join(", ")) };
  return { title, body: ordered.map((n) => (n.workspace ? t.nameInWorkspace(n.name, n.workspace) : n.name)).join(", ") };
}

const lead = (notices: AgentNotice[]) => notices.reduce((a, b) => (URGENCY[b.kind] >= URGENCY[a.kind] ? b : a));

/** The system side of agent notices, app-wide: every workspace delivers here. */
export class NoticeCenter {
  /** The one id a grouped notification is posted under, so the OS list holds at most one of ours. */
  static readonly GROUPED_ID = "agents";
  /** A burst is gathered for this long after its newest notice, capped after its first, then posted as one. */
  static readonly BATCH_WINDOW_MS = 1200;
  static readonly BATCH_CAP_MS = 4000;
  /** Sounds closer together than this play once. */
  static readonly SOUND_GAP_MS = 10_000;
  /** The same news for the same chat inside this is not announced again. */
  static readonly REPEAT_GAP_MS = 30_000;

  /** Unseen news since the operator was last here, one per target, newest last. */
  private readonly unseen = new Map<string, AgentNotice>();
  private pending: AgentNotice[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private firstPending: number | null = null;
  private lastSound: number | null = null;

  constructor(
    private readonly sink: NoticeSink,
    private readonly settings: () => NoticeSettings,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Queues `notice` for a system notification. */
  deliver(notice: AgentNotice): void {
    const previous = this.unseen.get(notice.target);
    if (previous && previous.kind === notice.kind && notice.at - previous.at < NoticeCenter.REPEAT_GAP_MS) return;
    this.unseen.delete(notice.target);
    this.unseen.set(notice.target, notice);
    this.pending = this.pending.filter((n) => n.target !== notice.target);
    this.pending.push(notice);
    const settings = this.settings();
    if (settings.dockBadge) this.sink.setBadge(this.unseen.size);
    if (LOUD.has(notice.kind) && settings.bounceDock) this.sink.requestAttention();
    const now = this.clock();
    this.firstPending ??= now;
    const cap = this.firstPending + NoticeCenter.BATCH_CAP_MS - now;
    const wait = Math.max(0, Math.min(cap, NoticeCenter.BATCH_WINDOW_MS));
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => void this.flush(), wait);
  }

  /** Posts what is pending now. */
  async flush(): Promise<void> {
    this.stopTimer();
    if (this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    const settings = this.settings();
    const now = this.clock();
    const sound = settings.sound && (this.lastSound === null || now - this.lastSound >= NoticeCenter.SOUND_GAP_MS);
    if (sound) this.lastSound = now;
    const clearAfterMs = settings.clearAfterSeconds * 1000;
    const names = settings.showNames;
    if (settings.grouped) {
      const all = [...this.unseen.values()];
      if (all.length === 0) return;
      const first = lead(all);
      const text = all.length === 1 ? singleNoticeText(first, names) : summaryNoticeText(all, names);
      await this.sink.post({ id: NoticeCenter.GROUPED_ID, ...text, target: all.length === 1 ? first.target : lead(batch).target, sound, clearAfterMs });
      return;
    }
    let first = true;
    for (const notice of batch) {
      const text = singleNoticeText(notice, names);
      await this.sink.post({ id: idFor(notice.target), ...text, target: notice.target, group: notice.target, sound: sound && first, clearAfterMs });
      first = false;
    }
  }

  /** The operator is back in the app: everything is seen. */
  operatorReturned(): void {
    this.stopTimer();
    this.pending = [];
    if (this.unseen.size === 0) return;
    this.unseen.clear();
    this.sink.setBadge(0);
    if (this.settings().clearOnFocus) this.sink.clear();
  }

  /** The operator opened `target`'s chat. */
  seen(target: string): void {
    if (!this.unseen.delete(target)) return;
    this.pending = this.pending.filter((n) => n.target !== target);
    const settings = this.settings();
    if (settings.dockBadge) this.sink.setBadge(this.unseen.size);
    if (settings.grouped) {
      if (this.unseen.size === 0) this.sink.clear([NoticeCenter.GROUPED_ID]);
    } else this.sink.clear([idFor(target)]);
  }

  /** The badge setting changed to [on]: show or hide the count now. */
  refreshBadge(on: boolean = this.settings().dockBadge): void {
    this.sink.setBadge(on ? this.unseen.size : 0);
  }

  /** The workspace a notice for `target` came from, for a click. */
  workspaceOf(target: string): string | undefined {
    return this.unseen.get(target)?.workspaceDir;
  }

  /** Posts a sample, ignoring the pause and the batch; true when the OS took it. */
  postTest(): Promise<boolean> {
    const settings = this.settings();
    return this.sink.post({ id: "test", title: l10n.notices.testTitle, body: l10n.notices.testBody, sound: settings.sound, clearAfterMs: settings.clearAfterSeconds * 1000 });
  }

  private stopTimer(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.firstPending = null;
  }
}

const idFor = (target: string) => `agent.${target}`;
