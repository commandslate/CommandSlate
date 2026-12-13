// The mic button for the composer and the idea box (`DictationButton`). It
// covers every engine state with no dialog. When dictation is unavailable or
// a take failed the mic stays clickable and opens a small popover saying why,
// with the fix. The transcript goes to [onTranscript]; the owner decides
// where it lands.
import { ChevronDown, ChevronUp, Download, Mic, MicOff, RotateCw } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { l10n } from "../l10n.ts";
import { chordLabel, useBindings } from "../lib/keybindings.ts";
import { Button } from "../ui/Button.tsx";
import { CopyButton } from "../ui/CopyButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import {
  attachedDevice,
  dictation,
  listInputDevices,
  osPlatform,
  registerDictationMic,
  saveDictationOptions,
  useDictationEngine,
  useDictationOptions,
  type DictationSession,
  type InputDevice,
} from "./dictation.ts";
import styles from "./DictationButton.module.scss";
import { installSteps } from "./problems.ts";

const v = l10n.voice;

/** The mic, hidden while dictation is off in Settings > Voice; the dictate shortcut presses the one beside the focused field. */
export function DictationButton(props: { session: DictationSession; onTranscript: (text: string) => void; disabledReason?: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const latest = useRef(props);
  latest.current = props;
  useEffect(
    () =>
      registerDictationMic({
        node: () => anchor.current,
        session: props.session,
        press: () => {
          const { session, onTranscript, disabledReason } = latest.current;
          if (session.foreignOwner || (disabledReason && !session.busy)) return;
          if (dictation.state === "recording" && dictation.owner === session) void session.finish(onTranscript);
          else if (!session.busy && (dictation.state === "idle" || dictation.state === "error" || dictation.state === "unavailable")) void session.start();
        },
      }),
    [props.session],
  );
  if (useDictationEngine() === "off") return null;
  return (
    <span ref={anchor} className={styles.anchor}>
      <MicButton {...props} />
    </span>
  );
}

function MicButton(props: { session: DictationSession; onTranscript: (text: string) => void; disabledReason?: string }) {
  const { session } = props;
  useSyncExternalStore(session.subscribe, session.getVersion);
  const shortcut = chordLabel(useBindings().chords.dictate, osPlatform());
  let tooltip: string;
  let icon = <Mic size={18} />;
  let action: (() => void) | undefined;
  if (session.foreignOwner) {
    tooltip = session.foreignOwnerReason ?? v.activeElsewhere;
  } else if (props.disabledReason && !session.busy) {
    tooltip = props.disabledReason;
  } else {
    switch (dictation.state) {
      case "idle":
        tooltip = v.dictateWithKey(shortcut);
        action = () => void session.start();
        break;
      case "recording":
        tooltip = v.stopAndTranscribe;
        action = () => void session.finish(props.onTranscript);
        break;
      case "starting":
        tooltip = v.preparingMic;
        break;
      case "downloadingModel":
        tooltip = v.downloadingModel(Math.round(dictation.downloadFraction * 100));
        icon = <Download size={18} />;
        break;
      case "transcribing":
        tooltip = v.transcribing;
        break;
      case "unavailable":
        tooltip = dictation.message ?? v.unavailable;
        icon = <MicOff size={18} />;
        break;
      case "error":
        tooltip = v.failedRetry(dictation.message ?? v.failed);
        icon = <RotateCw size={18} />;
        break;
    }
  }
  // Never a dead mic: a problem opens a popover saying why, with its fix.
  const problem = !session.foreignOwner && !(props.disabledReason && !session.busy) && (dictation.state === "unavailable" || dictation.state === "error");
  if (problem) {
    return (
      <Menu
        up
        bare
        trigger={(open, toggle) => (
          <button className={styles.mic} title={open ? undefined : tooltip} aria-label={tooltip} aria-haspopup="dialog" aria-expanded={open} data-action="dictate" data-state={dictation.state} onClick={toggle}>
            {icon}
          </button>
        )}
      >
        {(close) => <DictationProblemPanel session={session} close={close} />}
      </Menu>
    );
  }
  const waiting = !session.foreignOwner && (dictation.state === "starting" || dictation.state === "transcribing");
  const listening = !session.foreignOwner && session.busy && dictation.state === "recording";
  if (listening) return <ListeningPill tooltip={tooltip} onClick={action} />;
  if (waiting) {
    return (
      <span className={styles.waiting} title={tooltip} aria-label={tooltip} aria-live="polite" data-part="dictation-waiting">
        <span className={styles.spinner} />
      </span>
    );
  }
  return (
    <button className={styles.mic} title={tooltip} aria-label={tooltip} disabled={!action} data-action="dictate" data-state={dictation.state} onClick={action}>
      {icon}
    </button>
  );
}

/**
 * The mic's popover when dictation cannot run or a take failed: what went
 * wrong, and the fix as a button where there is one. A missing runtime
 * shows how to install it; a mic that will not open, the OS's settings.
 */
function DictationProblemPanel(props: { session: DictationSession; close: () => void }) {
  const { session, close } = props;
  const [steps, setSteps] = useState(false);
  const [noSettings, setNoSettings] = useState(false);
  const os = osPlatform();
  const unavailable = dictation.state === "unavailable";
  const fix = dictation.fix ?? (unavailable ? "installRuntime" : "retry");
  const again = () => {
    close();
    void session.start();
  };
  const settings = (pane: "sound" | "privacy") =>
    void window.commandslate.openSoundSettings(pane).then((opened) => {
      if (opened) close();
      else setNoSettings(true);
    });
  const install = installSteps(os, dictation.packaged);
  return (
    <div className={styles.problem} data-part="dictation-problem" data-fix={fix}>
      <div className={styles.problemTitle}>{unavailable ? v.problemTitleUnavailable : v.problemTitleError}</div>
      <p className={styles.problemText}>{dictation.message ?? (unavailable ? v.unavailable : v.failed)}</p>
      {fix === "installRuntime" && steps && (
        <div className={styles.steps} data-part="install-steps">
          <p className={styles.problemText}>{install.text}</p>
          {install.command && (
            <div className={styles.command}>
              <code>{install.command}</code>
              <CopyButton text={install.command} label={v.copyCommand} />
            </div>
          )}
        </div>
      )}
      {noSettings && <p className={styles.problemText}>{v.noSoundSettings}</p>}
      <div className={styles.actions}>
        {fix === "installRuntime" && !steps && (
          <Button variant="primary" data-fix-action="installRuntime" onClick={() => setSteps(true)}>
            {v.fixHowToInstall}
          </Button>
        )}
        {fix === "downloadModel" && (
          <Button variant="primary" data-fix-action="downloadModel" onClick={again}>
            {v.fixDownloadModel}
          </Button>
        )}
        {(fix === "soundSettings" || fix === "privacySettings") && (
          <Button variant="primary" data-fix-action={fix} onClick={() => settings(fix === "privacySettings" ? "privacy" : "sound")}>
            {fix === "privacySettings" ? v.fixPrivacySettings : v.fixSoundSettings}
          </Button>
        )}
        {fix !== "downloadModel" && (
          <Button variant={fix === "retry" ? "primary" : undefined} data-fix-action="retry" onClick={again}>
            {unavailable ? v.fixCheckAgain : v.fixRetry}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The four bars' share of the level, so they never move as one. */
const BAR_WEIGHTS = [0.55, 1, 0.75, 0.9];

/** The recording state: a filled pill with a live level meter, so a hot mic is never mistaken for the idle glyph. */
function ListeningPill(props: { tooltip: string; onClick?: () => void }) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    let shown = 0;
    const heard = (next: number) => {
      // Fast attack, slow release, so speech reads as movement, not flicker.
      const eased = next > shown ? next : shown * 0.6 + next * 0.4;
      if (Math.abs(eased - shown) > 0.01) setLevel((shown = eased));
    };
    dictation.levels.add(heard);
    return () => void dictation.levels.delete(heard);
  }, []);
  return (
    <button className={styles.pill} title={props.tooltip} aria-label={props.tooltip} aria-live="polite" data-action="dictate" data-state="recording" onClick={props.onClick}>
      <Mic size={14} fill="currentColor" />
      <span className={styles.bars}>
        {BAR_WEIGHTS.map((w, i) => (
          <span key={i} className={styles.bar} style={{ height: 3 + 9 * Math.min(1, Math.max(0, level * w)) }} />
        ))}
      </span>
      <span className={styles.label}>{v.listening}</span>
    </button>
  );
}

/** The small arrow beside the mic: the same choice as Settings' picker, the list read fresh on each open. */
export function MicrophoneMenuButton() {
  if (useDictationEngine() === "off") return null;
  return <MicrophoneMenu />;
}

function MicrophoneMenu() {
  const options = useDictationOptions();
  const [devices, setDevices] = useState<InputDevice[] | null>(null);
  // Before the first open the list is unread, so trust the setting.
  const attached = devices === null ? (options.inputDeviceId ? { id: options.inputDeviceId, label: options.inputDeviceLabel ?? options.inputDeviceId } : null) : attachedDevice(options, devices);
  const current = attached ? options.inputDeviceLabel || attached.label || attached.id : v.micSystemDefault;
  const choose = (device: InputDevice | null) =>
    void saveDictationOptions({ ...options, inputDeviceId: device?.id, inputDeviceLabel: device ? device.label || device.id : undefined });
  return (
    <Menu
      up
      right
      trigger={(open, toggle) => (
        <button
          className={styles.micMenu}
          title={v.micMenu(current)}
          aria-label={v.micMenu(current)}
          aria-haspopup="menu"
          aria-expanded={open}
          data-action="mic-menu"
          onClick={() => {
            if (open) return toggle();
            void listInputDevices().then((list) => {
              setDevices(list);
              toggle();
            });
          }}
        >
          {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem checked={!attached} onClick={() => (close(), choose(null))}>
            {v.micSystemDefault}
          </MenuItem>
          {devices && devices.length > 0 && <MenuSeparator />}
          {devices?.map((device) => (
            <MenuItem key={device.id} checked={attached?.id === device.id} onClick={() => (close(), choose(device))}>
              {device.label || device.id}
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
}
