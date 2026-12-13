// Settings > Keyboard: every rebindable shortcut, grouped as in
// lib/keybindings.ts. Clicking a chord records the next full combination
// (Esc or clicking away cancels); while it records, no shortcut answers.
import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { l10n } from "../../l10n.ts";
import {
  allowsMouse,
  chordLabel,
  chordOf,
  chordOfMouse,
  conflictsWith,
  defaultChord,
  groupOf,
  isBindable,
  KEY_ACTIONS,
  KEY_GROUPS,
  pluginKeyId,
  pluginOverridesOf,
  sameChord,
  setCapturing,
  useBindings,
  withBinding,
  withPluginBinding,
  type Bindings,
  type Chord,
  type KeyAction,
} from "../../lib/keybindings.ts";
import { useObject } from "../../lib/settings.ts";
import { parseHotkey } from "../../plugins/_lib/containers.ts";
import { usePlugins } from "../../plugins/_lib/plugins.ts";
import type { PluginHotkeySpec } from "../../../shared/plugins.ts";
import { useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useSave } from "../_lib/useSave.ts";
import styles from "./KeyboardSection.module.scss";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

export function KeyboardSection() {
  const bindings = useBindings();
  const stored = useObject("keyBindings");
  const platform = useStore((s) => s.machine?.platform);
  const mac = platform === "darwin";
  const { refused, save } = useSave();
  const installed = usePlugins((s) => s.installed);
  const plugins = (installed ?? []).filter((p) => p.enabled && (p.manifest.contributes?.hotkeys?.length ?? 0) > 0);
  const pluginOverrides = pluginOverridesOf(stored);
  // Nothing persisted is the defaults.
  const store = (overrides: Record<string, string>) => save("keyBindings", Object.keys(overrides).length > 0 ? overrides : null);
  const set = (action: KeyAction, chord: Parameters<typeof withBinding>[2]) => store(withBinding(bindings, action, chord, mac, stored));
  const setPlugin = (keyId: string, chord: Chord | null, fallback: Chord | null) => store(withPluginBinding(stored, keyId, chord, fallback));
  const anyOverridden = bindings.overridden.size > 0 || Object.keys(pluginOverrides).length > 0;
  return (
    <>
      <SettingGroup>
        <SettingBlock about={l10n.keys.howTo} />
        <SettingRow name={l10n.keys.resetAll} about={anyOverridden ? l10n.keys.resetAllSubtitle : l10n.keys.allDefault}>
          <Button data-action="reset-all-keys" disabled={!anyOverridden} onClick={() => store({})}>
            <RotateCcw size={15} />
            {l10n.keys.resetAll}
          </Button>
        </SettingRow>
      </SettingGroup>
      {KEY_GROUPS.map((group) => (
        <SettingGroup key={group} title={l10n.keys.groups[group]}>
          {KEY_ACTIONS.filter((action) => groupOf(action) === group).map((action) => (
            <KeyBindingRow key={action} action={action} bindings={bindings} platform={platform} onSet={(chord) => set(action, chord)} />
          ))}
        </SettingGroup>
      ))}
      {plugins.map((plugin) => (
        <SettingGroup key={plugin.manifest.id} title={plugin.manifest.name}>
          {(plugin.manifest.contributes?.hotkeys ?? []).map((hk) => {
            const keyId = pluginKeyId(plugin.manifest.id, hk.id);
            const fallback = parseHotkey(hk.keys, mac);
            return (
              <PluginKeyBindingRow
                key={keyId}
                keyId={keyId}
                hotkey={hk}
                override={pluginOverrides[keyId]}
                fallback={fallback}
                bindings={bindings}
                platform={platform}
                onSet={(chord) => setPlugin(keyId, chord, fallback)}
              />
            );
          })}
        </SettingGroup>
      ))}
      {refused && <Refusal>{refused}</Refusal>}
    </>
  );
}

/** One shortcut, recorded and saved in place, for another settings page (Voice's dictate key). */
export function ShortcutSetting(props: { action: KeyAction; name?: string; about?: string }) {
  const bindings = useBindings();
  const stored = useObject("keyBindings");
  const platform = useStore((s) => s.machine?.platform);
  const { refused, save } = useSave();
  const set = (chord: Parameters<typeof withBinding>[2]) => {
    const overrides = withBinding(bindings, props.action, chord, platform === "darwin", stored);
    return save("keyBindings", Object.keys(overrides).length > 0 ? overrides : null);
  };
  return (
    <>
      <KeyBindingRow action={props.action} bindings={bindings} platform={platform} onSet={(chord) => void set(chord)} name={props.name} about={props.about} />
      {refused && <Refusal>{refused}</Refusal>}
    </>
  );
}

/** One installed plugin's contributed shortcut: records a replacement chord or resets to its manifest default. */
function PluginKeyBindingRow(props: {
  keyId: string;
  hotkey: PluginHotkeySpec;
  override: Chord | undefined;
  fallback: Chord | null;
  bindings: Bindings;
  platform: string | undefined;
  onSet: (chord: Chord | null) => void;
}) {
  const { keyId, hotkey, override, fallback, bindings, platform } = props;
  const [recording, setRecording] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => () => void (recording && setCapturing(false)), [recording]);

  const chord = override ?? fallback;
  const shown = chord ? chordLabel(chord, platform) : hotkey.keys;
  const fallbackLabel = fallback ? chordLabel(fallback, platform) : hotkey.keys;
  const isDefault = !override || (fallback !== null && sameChord(override, fallback));
  const conflicts = chord ? KEY_ACTIONS.filter((a) => sameChord(bindings.chords[a], chord)) : [];
  const about =
    conflicts.length > 0
      ? l10n.keys.alsoBoundTo(conflicts.map((a) => l10n.keys.actions[a]).join(", "))
      : isDefault
        ? undefined
        : l10n.keys.defaultChord(fallbackLabel);

  const start = () => {
    if (recording) return;
    setRefusal(null);
    setRecording(true);
    setCapturing(true);
  };
  const stop = () => {
    setRecording(false);
    setRefusal(null);
    setCapturing(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return stop();
    const pressed = chordOf(e);
    if (!pressed) return;
    if (!isBindable(pressed)) return setRefusal(l10n.keys.needsModifier);
    props.onSet(pressed);
    stop();
  };

  return (
    <SettingRow name={hotkey.title} about={about}>
      {!isDefault && !recording && (
        <IconButton title={l10n.keys.resetTo(fallbackLabel)} data-action="reset-key" onClick={() => props.onSet(null)}>
          <RotateCcw size={16} />
        </IconButton>
      )}
      <button
        className={cx(styles.chord, recording && styles.recording, conflicts.length > 0 && !recording && styles.warning)}
        aria-label={l10n.keys.shortcutSemantic(hotkey.title, shown)}
        data-key-action={keyId}
        onClick={start}
        onKeyDown={onKey}
        onBlur={() => recording && stop()}
      >
        {recording ? (refusal ?? l10n.keys.pressKeys) : shown}
      </button>
    </SettingRow>
  );
}

/** One shortcut: the action, its chord, and a reset when it is rebound. */
function KeyBindingRow(props: {
  action: KeyAction;
  bindings: Bindings;
  platform: string | undefined;
  onSet: (chord: Parameters<typeof withBinding>[2]) => void;
  name?: string;
  about?: string;
}) {
  const { action, bindings, platform } = props;
  const [recording, setRecording] = useState(false);
  // Why the last press was refused, shown in place of the chord until the next key.
  const [refusal, setRefusal] = useState<string | null>(null);
  // A row left while recording hands the shortcuts back.
  useEffect(() => () => void (recording && setCapturing(false)), [recording]);
  // An action that takes the mouse also records its middle, back or forward button.
  const mouse = allowsMouse(action);
  const onSetRef = useRef(props.onSet);
  onSetRef.current = props.onSet;
  useEffect(() => {
    const onSet = (chord: Parameters<typeof props.onSet>[0]) => onSetRef.current(chord);
    if (!recording || !mouse) return;
    const swallow = (e: MouseEvent) => {
      if (chordOfMouse(e) === null) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onDown = (e: MouseEvent) => {
      const pressed = chordOfMouse(e);
      if (!pressed) return;
      swallow(e);
      onSet(pressed);
      setRecording(false);
      setRefusal(null);
      setCapturing(false);
    };
    window.addEventListener("mousedown", onDown, true);
    // The release after it must not paste (Linux) or go back a page.
    window.addEventListener("auxclick", swallow, true);
    window.addEventListener("mouseup", swallow, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      // Removed a moment later, so the button's own release is still swallowed.
      setTimeout(() => {
        window.removeEventListener("auxclick", swallow, true);
        window.removeEventListener("mouseup", swallow, true);
      }, 500);
    };
  }, [recording, mouse]);

  const label = (each: KeyAction) => l10n.keys.actions[each];
  const chord = bindings.chords[action];
  const shown = chordLabel(chord, platform);
  const isDefault = !bindings.overridden.has(action);
  const fallback = chordLabel(defaultChord(action, platform === "darwin"), platform);
  const conflicts = conflictsWith(bindings, action);
  const about = conflicts.length > 0 ? l10n.keys.alsoBoundTo(conflicts.map(label).join(", ")) : isDefault ? props.about : l10n.keys.defaultChord(fallback);

  const start = () => {
    if (recording) return;
    setRefusal(null);
    setRecording(true);
    setCapturing(true);
  };
  const stop = () => {
    setRecording(false);
    setRefusal(null);
    setCapturing(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!recording) return;
    // Every key is swallowed while recording, so nothing reaches the dialog or the rail.
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return stop();
    const pressed = chordOf(e);
    if (!pressed) return; // a modifier: keep going
    if (!isBindable(pressed)) return setRefusal(l10n.keys.needsModifier);
    props.onSet(pressed);
    stop();
  };

  return (
    <SettingRow name={props.name ?? label(action)} about={about}>
      {!isDefault && !recording && (
        <IconButton title={l10n.keys.resetTo(fallback)} data-action="reset-key" onClick={() => props.onSet(null)}>
          <RotateCcw size={16} />
        </IconButton>
      )}
      <button
        className={cx(styles.chord, recording && styles.recording, conflicts.length > 0 && !recording && styles.warning)}
        aria-label={l10n.keys.shortcutSemantic(label(action), shown)}
        data-key-action={action}
        onClick={start}
        onKeyDown={onKey}
        onBlur={() => recording && stop()}
      >
        {recording ? (refusal ?? (mouse ? l10n.keys.pressKeysOrMouse : l10n.keys.pressKeys)) : shown}
      </button>
    </SettingRow>
  );
}
