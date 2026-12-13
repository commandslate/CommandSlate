// The thread list foot's update arrow, before Settings: shown while an update
// waits for the operator, which is every update with "Install updates when
// CommandSlate starts" off. Pressing it shows the update's details first.
// While the update downloads and installs, a ring in its place fills with the
// download and says how far it has got.
import { ArrowDown, CircleArrowUp } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";

import type { UpdateDownload } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";
import { CAPABILITIES } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./UpdateArrow.module.scss";

/** None in a browser tab: the app installs its own updates. */
export function UpdateArrow() {
  return CAPABILITIES.updates ? <Arrow /> : null;
}

function Arrow() {
  const [version, setVersion] = useState<string | null>(null);
  const [download, setDownload] = useState<UpdateDownload | null>(null);
  useEffect(() => {
    let live = true;
    void window.commandslate.pendingUpdate().then((found) => live && setVersion(found));
    const off = window.commandslate.onEvent((event) => {
      if (event.type === "update") setVersion(event.version);
      else if (event.type === "updateDownload") setDownload(event.download);
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  if (download) return <UpdateProgress download={download} />;
  if (!version) return null;
  const label = l10n.update.arrow(version);
  return (
    <IconButton className={styles.arrow} title={label} aria-label={label} data-action="update" onClick={() => window.commandslate.installUpdate()}>
      <CircleArrowUp size={17} />
    </IconButton>
  );
}

/** The download's ring and percent; spins until the first report and while the update goes in. */
export function UpdateProgress(props: { download: UpdateDownload }) {
  const { version, phase, fraction } = props.download;
  const installing = phase === "installing";
  const percent = fraction === null || installing ? null : Math.round(fraction * 100);
  const label = installing ? l10n.update.installing(version) : l10n.update.downloading(version, percent);
  return (
    <div
      className={styles.progress}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      title={label}
      data-action="update-progress"
      data-phase={phase}
      data-indeterminate={percent === null || undefined}
      style={{ "--update-percent": percent ?? 25 } as CSSProperties}
    >
      <span className={styles.dial}>
        <svg className={styles.ring} viewBox="0 0 20 20" aria-hidden>
          <circle className={styles.track} cx="10" cy="10" r="8.5" />
          <circle className={styles.fill} cx="10" cy="10" r="8.5" pathLength={100} />
        </svg>
        <ArrowDown className={styles.glyph} size={10} strokeWidth={2.5} aria-hidden />
      </span>
      {percent !== null && <span className={styles.percent}>{percent}%</span>}
    </div>
  );
}
