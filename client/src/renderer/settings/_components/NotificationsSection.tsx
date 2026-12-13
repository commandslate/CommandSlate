// Settings > Notifications: what agents announce, how, and (on macOS) the
// Dock and the system permission behind it all.
import { Bell } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { CLEAR_AFTER_SECONDS, isPaused, MIN_REPLY_SECONDS, noticeSettingsOf, storedNoticeSettings, type NoticeSettings } from "../../notices/agentNotices.ts";
import { noticeCenter, openPermissionSettings, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useSave } from "../_lib/useSave.ts";
import { useWorkspaceSettings } from "../_lib/useWorkspaceSettings.ts";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";

/** The pause choices; a pause in force shows as `pausedNow`. */
type Pause = "off" | "hour" | "tomorrow" | "pausedNow";

const span = (seconds: number) => (seconds < 60 ? l10n.notices.seconds(seconds) : l10n.notices.minutes(Math.floor(seconds / 60)));

/** When a pause ends, as the operator reads a time: today's alone, else tomorrow's. */
function until(at: number): string {
  const end = new Date(at);
  const time = end.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return end.toDateString() === new Date().toDateString() ? time : l10n.notices.tomorrowAt(time);
}

type WatchEnd = "notify" | "wake" | "off";

/** What the space does when an agent's watch ends (watch1): the engine acts on it, so it is the space's, not the app's. */
function WatchEndGroup() {
  const settings = useWorkspaceSettings();
  const w = l10n.watching;
  const stored = settings.text("watch_end_action");
  const value: WatchEnd = stored === "wake" || stored === "off" ? stored : "notify";
  return (
    <SettingGroup title={w.endAction} workspace>
      <SettingRow name={w.endAction} about={w.endActionAbout} disabled={!settings.ready} words="watch monitor background wake" {...settings.defaultOf("watch_end_action")}>
        <Select<WatchEnd>
          label={w.endAction}
          value={value}
          disabled={!settings.ready}
          options={[
            { value: "notify", label: w.endNotify },
            { value: "wake", label: w.endWake },
            { value: "off", label: w.endOff },
          ]}
          onChange={(next) => settings.save("watch_end_action", next)}
        />
      </SettingRow>
    </SettingGroup>
  );
}

export function NotificationsSection() {
  const stored = useStore((s) => s.settings.notifications);
  const mac = useStore((s) => s.machine?.platform === "darwin");
  const step = useStore((s) => s.permissions?.steps.notifications);
  const s = noticeSettingsOf(stored);
  const { refused, save } = useSave();
  // The last test's answer; null before one is sent.
  const [testShown, setTestShown] = useState<boolean | null>(null);
  const [testing, setTesting] = useState(false);
  const t = l10n.notices;

  const change = (patch: Partial<NoticeSettings>) => save("notifications", storedNoticeSettings({ ...s, ...patch }));
  const paused = isPaused(s, Date.now());
  const pause = (choice: Pause) => {
    const now = new Date();
    if (choice === "off") change({ pausedUntil: null });
    else if (choice === "hour") change({ pausedUntil: now.getTime() + 3_600_000 });
    else if (choice === "tomorrow") change({ pausedUntil: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8).getTime() });
  };
  const sendTest = async () => {
    setTesting(true);
    const shown = await noticeCenter.postTest();
    setTesting(false);
    setTestShown(shown);
  };
  // The first run records what the OS said; a test is the newer answer, either way.
  const permission = testShown !== null ? (testShown ? "allowed" : "declined") : step === "allowed" ? "allowed" : step === "declined" ? "declined" : "pending";

  const toggle = (name: string, key: keyof NoticeSettings, about?: string, disabled?: boolean, after?: (on: boolean) => void) => (
    <SettingRow name={name} about={about} disabled={disabled}>
      <Switch
        on={s[key] as boolean}
        label={name}
        data-setting={`notifications.${key}`}
        disabled={disabled}
        onChange={(on) => {
          change({ [key]: on });
          after?.(on);
        }}
      />
    </SettingRow>
  );

  return (
    <>
      <SettingGroup title={t.whenHeader}>
        <SettingRow name={t.pause} about={paused && s.pausedUntil !== null ? t.pausedUntil(until(s.pausedUntil)) : t.pauseSubtitle}>
          <Select<Pause>
            label={t.pause}
            value={paused ? "pausedNow" : "off"}
            options={[
              { value: "off", label: t.pauseOff },
              { value: "hour", label: t.pauseHour },
              { value: "tomorrow", label: t.pauseTomorrow },
              ...(paused ? [{ value: "pausedNow" as const, label: t.pausedShort }] : []),
            ]}
            onChange={pause}
          />
        </SettingRow>
        {toggle(t.replies, "replies", t.repliesSubtitle)}
        <SettingRow name={t.minLength} about={t.minLengthSubtitle} disabled={!s.replies && !s.teammates}>
          <Select<string>
            label={t.minLength}
            value={String(MIN_REPLY_SECONDS.includes(s.minReplySeconds) ? s.minReplySeconds : 0)}
            options={MIN_REPLY_SECONDS.map((v) => ({ value: String(v), label: v === 0 ? t.anyLength : span(v) }))}
            disabled={!s.replies && !s.teammates}
            onChange={(v) => change({ minReplySeconds: Number(v) })}
          />
        </SettingRow>
        {toggle(t.teammates, "teammates")}
        {toggle(t.needsYou, "needsYou", t.needsYouSubtitle)}
        {toggle(t.failures, "failures")}
      </SettingGroup>

      <WatchEndGroup />

      <SettingGroup title={t.howHeader}>
        {toggle(t.workspaceChips, "workspaceChips", t.workspaceChipsSubtitle)}
        {toggle(t.grouped, "grouped", t.groupedSubtitle)}
        <SettingRow name={t.clearAfter} about={t.clearAfterSubtitle}>
          <Select<string>
            label={t.clearAfter}
            value={String(CLEAR_AFTER_SECONDS.includes(s.clearAfterSeconds) ? s.clearAfterSeconds : 60)}
            options={CLEAR_AFTER_SECONDS.map((v) => ({ value: String(v), label: v === 0 ? t.keep : span(v) }))}
            onChange={(v) => change({ clearAfterSeconds: Number(v) })}
          />
        </SettingRow>
        {toggle(t.clearOnFocus, "clearOnFocus", t.clearOnFocusSubtitle)}
        {toggle(t.sound, "sound")}
        {toggle(t.showNames, "showNames", t.showNamesSubtitle)}
      </SettingGroup>

      <SettingGroup title={t.systemHeader}>
        {mac && (
          <>
            {/* The count follows the switch at once, not at the next news. */}
            {toggle(t.dockBadge, "dockBadge", t.dockBadgeSubtitle, false, (on) => noticeCenter.refreshBadge(on))}
            {toggle(t.bounceDock, "bounceDock")}
            <SettingRow
              name={t.permission}
              about={permission === "allowed" ? t.permissionAllowed : permission === "declined" ? t.permissionDeclined : t.permissionPending}
            >
              <Button data-action="open-notification-settings" onClick={() => void openPermissionSettings("notifications")}>
                {t.openSystemSettings}
              </Button>
            </SettingRow>
          </>
        )}
        <SettingRow name={t.test} about={testShown === null ? t.testSubtitle : testShown ? t.testSent : t.testNotShown}>
          <Button data-action="test-notification" disabled={testing} onClick={() => void sendTest()}>
            <Bell size={15} />
            {t.testSend}
          </Button>
        </SettingRow>
      </SettingGroup>
      {refused && <Refusal>{refused}</Refusal>}
    </>
  );
}
