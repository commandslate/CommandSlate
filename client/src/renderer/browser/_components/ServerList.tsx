import { Globe } from "lucide-react";

import { l10n } from "../../l10n.ts";
import type { RunRow } from "../../run/_lib/runTools.ts";
import styles from "./ServerList.module.scss";

/**
 * What an empty Browser page offers while dev servers are up: each one that
 * has printed an address, opened here by a click.
 */
export function ServerList(props: { runs: readonly RunRow[]; onOpen: (url: string) => void }) {
  return (
    <div className={styles.list} data-empty="browser-servers">
      <div className={styles.heading}>{l10n.browserServers.running}</div>
      {props.runs.map((run) => (
        <button key={run.sessionId} className={styles.row} title={l10n.runOpenUrl(run.url!)} data-action="open-server" data-server={run.sessionId} onClick={() => props.onOpen(run.url!)}>
          <span className={styles.icon}>
            <Globe size={15} />
          </span>
          <span className={styles.words}>
            <span className={styles.title}>{run.title}</span>
            <span className={styles.url}>{run.url!.replace(/^https?:\/\//, "")}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
