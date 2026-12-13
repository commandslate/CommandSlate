// The microphone chooser for Settings > Voice (`MicrophoneSelect`). It edits
// the dictation input device. A saved mic that is not attached shows as
// "System default", the device a take falls back to, with a line naming it.
import { RotateCw } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../l10n.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { Select } from "../ui/Select.tsx";
import { attachedDevice, dictationOptions, listInputDevices, saveDictationOptions, useDictationOptions, type InputDevice } from "./dictation.ts";
import styles from "./MicrophoneSelect.module.scss";

const v = l10n.voice;

/** The select's value for "let the OS choose". */
const SYSTEM_DEFAULT = "";

export function MicrophoneSelect() {
  const options = useDictationOptions();
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = async () => {
    setLoading(true);
    const list = await listInputDevices();
    setDevices(list);
    setLoading(false);
    // Keep the saved name current with what the OS calls the device now. Only
    // for this client's own id: one an older release saved is kept as it is.
    const now = dictationOptions();
    const device = list.find((d) => d.id === now.inputDeviceId);
    const label = device ? device.label || device.id : null;
    if (device && label !== now.inputDeviceLabel) void saveDictationOptions({ ...now, inputDeviceLabel: label ?? undefined });
  };

  useEffect(() => {
    void refresh();
    // A mic plugged in or out while the page is open.
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => navigator.mediaDevices.removeEventListener("devicechange", refresh);
  }, []);

  const stored = options.inputDeviceId;
  const storedLabel = options.inputDeviceLabel || stored || "";
  const attached = attachedDevice(options, devices);
  const missing = !!stored && !attached && !loading;

  const choose = (id: string) => {
    if (id === SYSTEM_DEFAULT) return void saveDictationOptions({ ...options, inputDeviceId: undefined, inputDeviceLabel: undefined });
    const device = devices.find((d) => d.id === id);
    void saveDictationOptions({ ...options, inputDeviceId: id, inputDeviceLabel: device?.label || id });
  };

  return (
    <div className={styles.field}>
      <div className={styles.control} data-part="mic-select">
        <div className={styles.select}>
          <Select
            label={v.microphone}
            value={attached?.id ?? SYSTEM_DEFAULT}
            options={[{ value: SYSTEM_DEFAULT, label: v.micSystemDefault }, ...devices.map((d) => ({ value: d.id, label: d.label || d.id }))]}
            onChange={choose}
          />
        </div>
        <IconButton title={v.micRescan} aria-label={v.micRescan} disabled={loading} data-action="mic-rescan" onClick={() => void refresh()}>
          <RotateCw size={14} />
        </IconButton>
      </div>
      {missing && (
        <p className={styles.helper} data-part="mic-missing">
          {v.micNotConnected(storedLabel)}
        </p>
      )}
    </div>
  );
}
