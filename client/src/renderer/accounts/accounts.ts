// The account switcher (the bottom bar's, and Settings > Connections' Agent
// accounts) over the engine's hub (hacct1): each
// harness's account slots, the one a new pane starts on, and the switch, add,
// sign-in and removal. The engine holds all of it and words nothing; this
// file reads its view and words the names and notices.
import { useCallback, useEffect, useRef, useState } from "react";

import type { HarnessAccountActionRequest, UsageLimit } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { ask, getState, setSettings, useStore } from "../store.ts";
import { recall, remember } from "../lib/remembered.ts";
import { outdated } from "./_lib/replyOrder.ts";

const l = l10n.accounts;

/** Polls while something moves (a probe, a sign-in, a restart) or the switcher is open. */
const BUSY_POLL_MS = 700;
/** Otherwise: often enough that the segment follows a switch made elsewhere. */
const IDLE_POLL_MS = 15_000;

type AccountLabel = { email?: string; orgName?: string; subscriptionType?: string };

export type AccountSlot = {
  id: string;
  isAmbient: boolean;
  nickname?: string;
  label?: AccountLabel;
  expected?: AccountLabel;
  state: "signedIn" | "notSignedIn" | "unknown";
  /** Whether the slot has been probed since the engine started; unprobed reads as no state. */
  probed: boolean;
  reason?: string;
  probedLabel?: AccountLabel;
  mismatched: boolean;
  duplicateOf?: string;
  mergePostponed: boolean;
  /** The line that signs this account in from the operator's own terminal. */
  loginCommand?: string;
  /** The last usage limit a chat on this account reported; gone once a reached one resets. */
  limit?: UsageLimit;
};

/** `limitOf(...)?.status == reached`, its reset time not yet passed. */
export const limitReachedOf = (limit: UsageLimit | undefined, now = Date.now()): boolean =>
  limit?.status === "reached" && (limit.resetsAt === undefined || limit.resetsAt > now);

/** A notice is a kind and its arguments; [noticeText] words it. */
type AccountNotice = { kind: string; error?: boolean } & Record<string, unknown>;

export type AccountProvider = {
  id: string;
  displayName: string;
  binary: string;
  /** The harness's own home folder name, `.claude`. */
  configDirName: string;
  hasProbeableIdentity: boolean;
  /** False where the CLI keeps one sign-in for every folder, so there is no second account to add. Absent from an older engine. */
  canAdd?: boolean;
  pinnedHere: boolean;
  probing: boolean;
  resolvedSlotId: string;
  /** The account the thread asked about is on; only with a thread. */
  threadSlotId?: string | null;
  notice: AccountNotice | null;
  /** The running chats still on another account than the one in use. */
  stale: string[];
  restarting: boolean;
  slots: AccountSlot[];
};

type LoginFailure = { kind: "noCommand" | "launch" | "exited" | "quiet" | "cancelled"; exitCode?: number; tail?: string; error?: string };

export type LoginStatus = {
  phase: "waiting" | "awaitingBrowser" | "deviceCode" | "succeeded" | "failed";
  text?: string;
  url?: string;
  codeError?: { kind: "badPaste" } | { kind: "cli"; text: string };
  codeSubmitted?: boolean;
  failure?: LoginFailure;
};

export type AccountsView = {
  revision: number;
  providers: AccountProvider[];
  signingIn: { providerId: string; slotId: string } | null;
  loginStatus: LoginStatus | null;
  /** What came of a moveThread. */
  moved?: ThreadMove;
};

/** A thread moved to another account: mid-turn, it moves on its next start. */
type ThreadMove = { threadId: string; providerId: string; slotId: string; midTurn: boolean; restarted: boolean };

type AccountAction = HarnessAccountActionRequest["action"];

/** What some actions carry: a rename's name, a sign-in's code, a move's mid-turn note. */
type ActionExtra = Pick<HarnessAccountActionRequest, "name" | "code" | "midTurnNote">;

const EMPTY: AccountsView = { revision: 0, providers: [], signingIn: null, loginStatus: null };

/** Every Claude account is read once per window, so a duplicate is merged without the switcher being opened. */
let startupProbed = false;

/** Each view's revision as it arrives, so every other view of the hub (the bar's, a thread's) reads again at once. */
const revisions = new Set<(revision: number) => void>();
const heard = (revision: number) => revisions.forEach((listener) => listener(revision));

/** Calls [listener] with each hub revision a view hears, the same one again included; returns the unsubscribe. */
export function onAccountsRevision(listener: (revision: number) => void): () => void {
  revisions.add(listener);
  return () => void revisions.delete(listener);
}

/** Where the view each scope (workspace and thread) read last is kept, shown at once the next time one opens. */
const keptView = (scope: string) => `accounts\n${scope}`;

const viewOf = (reply: { revision: number; providers: unknown[]; signingIn?: unknown; loginStatus?: unknown; moved?: unknown }): AccountsView => ({
  revision: reply.revision,
  providers: reply.providers as AccountProvider[],
  signingIn: (reply.signingIn ?? null) as AccountsView["signingIn"],
  loginStatus: (reply.loginStatus ?? null) as LoginStatus | null,
  moved: reply.moved as ThreadMove | undefined,
});

/** Set once this window has started retiring content creator mode, so it runs once. */
let retiring = false;

/**
 * Content creator mode is gone: names keep emails off screen now. An
 * operator who had it on is not shown an email the next time the app opens:
 * each account it hid that has no name gets the name it showed it by
 * ("System account", "Account 1", …), thread names leave notifications as
 * they did, and the setting is cleared. Runs on the first view the hub sends.
 */
async function retireCreatorMode(view: AccountsView): Promise<void> {
  const s = getState();
  if (retiring || s.settings.contentCreatorMode !== true || view.providers.length === 0) return;
  retiring = true;
  try {
    for (const p of view.providers) {
      const added = p.slots.filter((slot) => !slot.isAmbient);
      for (const slot of p.slots) {
        if (nicknameOf(slot)) continue;
        const name = slot.isAmbient ? l.systemAccount : l.account(added.indexOf(slot) + 1);
        await ask({ type: "harnessAccountAction", action: "rename", providerId: p.id, slotId: slot.id, name, workspaceDir: s.workspaceDir ?? undefined }, "harnessAccounts");
      }
    }
    const notifications = s.settings.notifications && typeof s.settings.notifications === "object" ? s.settings.notifications : {};
    await setSettings({ contentCreatorMode: null, notifications: { ...notifications, showNames: false } });
  } catch {
    // Tried again by the next window; until then the names given so far hold.
    retiring = false;
  }
}

const busyOf = (view: AccountsView) => view.signingIn !== null || view.providers.some((p) => p.probing || p.restarting);

/** Whether Add account is offered for [p]. */
export const canAddTo = (p: AccountProvider): boolean => p.canAdd !== false;

export type Accounts = {
  /** Whether the engine runs the switcher at all. */
  available: boolean;
  view: AccountsView;
  /** Whether the opening read is still running, so an empty list reads as reading. */
  reading: boolean;
  refresh: (providerId?: string) => Promise<void>;
  act: (action: AccountAction, provider: string, slot?: string, extra?: ActionExtra) => Promise<AccountsView | null>;
};

/**
 * The hub's view for the workspace in front, kept fresh while [open] or busy.
 * With [thread] it says which account that thread is on, and opening reads
 * only its harness's accounts again, as the thread bar's menu does. With
 * [environmentId] it is a paired computer's hub and not this one's (env1):
 * that computer's own accounts, whatever workspace is in front here.
 */
export function useAccounts(open: boolean, thread?: { id: string; provider: string }, environmentId?: string): Accounts {
  const remote = environmentId !== undefined && environmentId !== "local";
  const available = useStore((s) =>
    remote
      ? s.environments.some((e) => e.id === environmentId && e.state === "ready" && e.capabilities?.includes("hacct1") === true)
      : s.status?.state === "ready" && s.status.capabilities?.includes("hacct1") === true,
  );
  const localDir = useStore((s) => s.workspaceDir) ?? undefined;
  const workspaceDir = remote ? undefined : localDir;
  const threadId = thread?.id;
  const threadProvider = thread?.provider;
  /** The computer, workspace and thread asked about now: a reply about another is not this view's. */
  const scope = `${remote ? `${environmentId}\n` : ""}${workspaceDir ?? ""}\n${threadId ?? ""}`;
  // The view last read for this scope shows at once; the reads below check it over the top.
  const [view, setView] = useState<AccountsView>(() => (available && recall<AccountsView>(keptView(scope))) || EMPTY);
  const [reading, setReading] = useState(false);
  const latest = useRef(view);
  latest.current = view;
  /** Asks sent so far, and the one the view held came from (none for a remembered view, so any reply replaces it). */
  const asked = useRef(0);
  const heldFrom = useRef(0);
  const scopeNow = useRef(scope);
  scopeNow.current = scope;

  /** Takes [next] as the view, unless it is about another workspace or thread, or older news than the view held. */
  const take = useCallback(
    (next: AccountsView, sent: number, about: string) => {
      // Still news of the hub: this view, and every other, reads again when it moved on.
      // Another computer's hub counts its own revisions, which are no news of this one's.
      if (scopeNow.current !== about) return remote ? undefined : heard(next.revision);
      if (outdated({ sent, revision: next.revision }, { sent: heldFrom.current, revision: latest.current.revision })) return;
      heldFrom.current = Math.max(heldFrom.current, sent);
      latest.current = next;
      remember(keptView(about), next);
      setView(next);
      if (remote) return;
      heard(next.revision);
      void retireCreatorMode(next);
    },
    [remote],
  );

  const read = useCallback(
    async (refresh: boolean, providerId?: string) => {
      if (!available) return;
      const sent = ++asked.current;
      try {
        const reply = await ask({ type: "harnessAccounts", workspaceDir, refresh, providerId, threadId }, "harnessAccounts", environmentId);
        take(viewOf(reply), sent, scope);
      } catch {
        // The view read last stays up: a missed read is not news.
      }
    },
    [available, workspaceDir, threadId, scope, take, environmentId],
  );

  useEffect(() => {
    if (!available) return setView(EMPTY);
    if (!remote && !startupProbed && threadId === undefined) {
      startupProbed = true;
      void read(true, "claude");
    } else {
      void read(false);
    }
  }, [available, read]);

  useEffect(() => {
    if (!available || remote) return;
    const listener = (revision: number) => {
      if (revision > latest.current.revision) void read(false);
    };
    revisions.add(listener);
    return () => void revisions.delete(listener);
  }, [available, remote, read]);

  // Opening reads every slot again.
  useEffect(() => {
    if (!open || !available) return;
    setReading(true);
    void read(true, threadProvider).finally(() => setReading(false));
  }, [open, available, read, threadProvider]);

  useEffect(() => {
    if (!available) return;
    let timer: number | undefined;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      if (!document.hidden) await read(false);
      if (stopped) return;
      timer = window.setTimeout(() => void tick(), open || busyOf(latest.current) ? BUSY_POLL_MS : IDLE_POLL_MS);
    };
    timer = window.setTimeout(() => void tick(), open || busyOf(latest.current) ? BUSY_POLL_MS : IDLE_POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [available, open, read, view.signingIn !== null]);

  const act = useCallback(
    async (action: AccountAction, providerId: string, slotId?: string, extra: ActionExtra = {}) => {
      const sent = ++asked.current;
      try {
        const reply = await ask({ type: "harnessAccountAction", action, providerId, slotId, workspaceDir, threadId, ...extra }, "harnessAccounts", environmentId);
        const next = viewOf(reply);
        take(next, sent, scope);
        return next;
      } catch {
        return null;
      }
    },
    [workspaceDir, threadId, scope, take, environmentId],
  );

  return { available, view, reading, refresh: (providerId) => read(true, providerId), act };
}

export const slotKey = (providerId: string, slotId: string) => `${providerId}/${slotId}`;

/** The harness a space's account shows first: [preferred] (the space's default agent) when listed, else Claude Code, else the first. */
export const leadOf = (providers: AccountProvider[], preferred: string | undefined): AccountProvider | undefined =>
  providers.find((p) => p.id === preferred) ?? providers.find((p) => p.id === "claude") ?? providers[0];

export const resolvedOf = (p: AccountProvider): AccountSlot | undefined => p.slots.find((s) => s.id === p.resolvedSlotId) ?? p.slots.find((s) => s.isAmbient);

/** The label a slot shows by: its last probe's, else the one it cached. */
const labelOf = (slot: AccountSlot): AccountLabel | undefined => slot.probedLabel ?? slot.label;

/** `AccountLabel.display`: the email (or org), with the org and plan after it. */
function labelDisplay(label: AccountLabel): string {
  const head = label.email ?? label.orgName;
  if (head === undefined) return label.subscriptionType ?? "";
  const extras = [label.email !== undefined && label.orgName !== undefined ? label.orgName : undefined, label.subscriptionType].filter((x): x is string => x !== undefined);
  return extras.length === 0 ? head : `${head} (${extras.join(" · ")})`;
}

/** The name the operator gave a slot, if any; a named slot never shows its email. */
export const nicknameOf = (slot: AccountSlot): string | undefined => slot.nickname?.trim() || undefined;

/** The name a slot is shown by everywhere: the operator's name for it, else its email, else where it signs in. */
export function nameOf(p: AccountProvider, slot: AccountSlot): string {
  const nick = nicknameOf(slot);
  if (nick) return nick;
  const probed = slot.probedLabel?.email;
  if (probed !== undefined) return probed;
  const cached = slot.label?.email;
  if (cached !== undefined) return cached;
  if (slot.isAmbient) return l.system(`~/${p.configDirName}`);
  const display = slot.label ? labelDisplay(slot.label) : "";
  return display || slot.id;
}

const PLANS: Record<string, string> = { max: "Max", pro: "Pro", team: "Team", enterprise: "Enterprise", free: "Free" };

/** The line under a slot's name: its plan. Never its email, which a name is there to keep off screen. */
export function detailOf(slot: AccountSlot): string | null {
  const plan = labelOf(slot)?.subscriptionType;
  return plan === undefined ? null : (PLANS[plan.toLowerCase()] ?? plan);
}

/**
 * The name to show for a login a CLI reports by [email]: the name the
 * operator gave the account signed in as it, else the email itself.
 */
export function nameForEmail(providers: AccountProvider[], email: string): string {
  const wanted = email.trim().toLowerCase();
  for (const p of providers) {
    const slot = p.slots.find((s) => nicknameOf(s) && labelOf(s)?.email?.trim().toLowerCase() === wanted);
    if (slot) return nameOf(p, slot);
  }
  return email;
}

const NODE_MISSING = /env:\s*'?node'?:\s*No such file or directory|'node' is not recognized as an internal or external command/i;
const NATIVE_CRASH = /assertion failed|\bassert\b|access violation|segmentation fault|core dumped|uv_handle|handle->flags|\babort(ed|ing)\b/i;

/** A missing Node.js, a crash on the way out, or a plain failure. */
function signInFailureText(failure: LoginFailure | undefined, harness: string): string {
  const tail = failure?.tail?.trim() || undefined;
  if (failure?.exitCode === 127 || (tail !== undefined && NODE_MISSING.test(tail))) return l.needsNode(harness);
  return tail !== undefined && NATIVE_CRASH.test(tail) ? l.toolCrashed : l.lastSignInFailed;
}

/** Why a slot could not be removed or merged. */
function refusalText(reason: Record<string, unknown>, configDirName: string): string {
  switch (reason.kind) {
    case "ambient":
      return l.ambientCannotGo(`~/${configDirName}`);
    case "noSuchSlot":
      return l.noSuchSlot;
    case "panesRunning": {
      const panes = (reason.panes as { label: string; workspace: string }[]).map((u) => l.paneInWorkspace(u.label, u.workspace));
      return panes.length === 1 ? l.paneRunningOn(panes[0]) : l.panesRunningOn(panes.length, panes.join(", "));
    }
    case "notInside":
      return l.notInside(String(reason.root));
    case "couldNotDelete":
      return l.couldNotDelete(String(reason.dir), String(reason.error));
    case "notMoved":
      return l.historyNotMoved(Number(reason.count));
    default:
      return String(reason.kind);
  }
}

/** A harness's notice, worded. */
export function noticeText(p: AccountProvider, notice: AccountNotice): string {
  const named = (id: unknown) => {
    const slot = p.slots.find((s) => s.id === id);
    return slot ? nameOf(p, slot) : String(id);
  };
  switch (notice.kind) {
    case "needsNode":
      return l.needsNode(p.displayName);
    case "couldNotSwitch":
      return l.couldNotSwitch(String(notice.detail));
    case "workspaceNotSaved":
      return l.workspaceNotSaved;
    case "couldNotCreate":
      return l.couldNotCreate(String(notice.detail));
    case "cliMissing":
      return l.cliMissing(String(notice.binary));
    case "signInFailed":
      return signInFailureText(notice.failure as LoginFailure | undefined, p.displayName);
    case "signInStillSignedOut":
      return l.stillSignedOut;
    case "signInUnread":
      return l.signInUnread;
    case "alreadyHere":
      return l.alreadyHere(named(notice.slotId));
    case "added":
      return l.added(named(notice.slotId));
    case "mergedDuplicate":
      return l.mergedDuplicate(p.displayName, named(notice.slotId));
    case "couldNotMerge":
      return l.couldNotMerge(p.displayName, named(notice.slotId), refusalText(notice.reason as Record<string, unknown>, p.configDirName));
    case "removeRefused":
      return refusalText(notice.reason as Record<string, unknown>, p.configDirName);
    case "restarted": {
      const count = Number(notice.count);
      const skipped = (notice.skipped as { label: string }[]).map((s) => l.midTurn(s.label));
      return [...(count > 0 ? [l.restarted(count)] : []), ...skipped].join("\n");
    }
    default:
      return notice.kind;
  }
}

/** Every account slot's name by its id, as the hub has them now; empty where it cannot be read. */
export async function accountNames(): Promise<Map<string, string>> {
  const s = getState();
  const names = new Map<string, string>();
  if (s.status?.state !== "ready" || !s.status.capabilities?.includes("hacct1")) return names;
  try {
    const reply = await ask({ type: "harnessAccounts", workspaceDir: s.workspaceDir ?? undefined, refresh: false }, "harnessAccounts");
    for (const p of viewOf(reply).providers) for (const slot of p.slots) names.set(slot.id, l10n.insights.accountOn(p.displayName, nameOf(p, slot)));
  } catch {
    // Unnamed accounts still split; they read as removed.
  }
  return names;
}

/**
 * What to show for the login a CLI reports by [email] (its `/status`), read
 * from the hub as it is now: the account's name when the operator named it,
 * else the email. A named account's email stays off screen even here.
 */
export async function shownLogin(email: string): Promise<string> {
  const s = getState();
  if (s.status?.state !== "ready" || !s.status.capabilities?.includes("hacct1")) return email;
  try {
    const reply = await ask({ type: "harnessAccounts", workspaceDir: s.workspaceDir ?? undefined, refresh: false }, "harnessAccounts");
    return nameForEmail(viewOf(reply).providers, email);
  } catch {
    return email;
  }
}

/** A slot now signed in as someone else, worded without the emails of any account the operator named. */
export function mismatchText(p: AccountProvider, slot: AccountSlot): string {
  if (nicknameOf(slot)) return l.nowSignedInAsAnother(nameOf(p, slot));
  return l.wasNowSignedInAs(slot.expected?.email ?? "", nameForEmail([p], slot.probedLabel?.email ?? ""));
}

/** A teammate's chat as the hub knows it (the engine's `team::chat_instance_id`): moved and pinned as a thread is. */
export const mateChatId = (teammateId: string): string => `team-${teammateId}`;

/** The account the thread is on. */
export const threadSlotOf = (p: AccountProvider): AccountSlot | undefined => p.slots.find((s) => s.id === p.threadSlotId) ?? resolvedOf(p);

/** An email up to its @, unless the operator named it. */
export function shortNameOf(p: AccountProvider, slot: AccountSlot): string {
  const name = nameOf(p, slot);
  if (nicknameOf(slot)) return name;
  const at = name.indexOf("@");
  return at > 0 ? name.slice(0, at) : name;
}

/**
 * Each login once (the system
 * account and an added one signed in as the same person are one), the
 * thread's own account winning, else the first.
 */
export function threadRowsOf(p: AccountProvider, currentId: string | undefined): AccountSlot[] {
  const loginOf = (s: AccountSlot) => (s.probed && s.state === "notSignedIn" ? undefined : (s.probedLabel?.email ?? s.label?.email))?.trim().toLowerCase();
  const groups = new Map<string, string[]>();
  for (const s of p.slots) {
    const login = loginOf(s);
    if (login) groups.set(login, [...(groups.get(login) ?? []), s.id]);
  }
  const drop = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const keep = currentId !== undefined && group.includes(currentId) ? currentId : group[0];
    for (const id of group) if (id !== keep) drop.add(id);
  }
  return p.slots.filter((s) => !drop.has(s.id));
}
