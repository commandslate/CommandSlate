// The bottom bar's resource readout: CPU and memory for the app and what it
// runs, broken down on a click. The process table is read only while this
// is mounted.
import { Cpu } from "lucide-react";

import { l10n } from "../l10n.ts";
import { cx } from "../ui/cx.ts";
import { Menu } from "../ui/Menu.tsx";
import { formatBytes, formatCpu, useResources } from "./resources.ts";
import styles from "./ResourceSegment.module.scss";
import { ResourceViewer } from "./ResourceViewer.tsx";

export function ResourceSegment() {
  const snap = useResources();
  return (
    <Menu
      up
      right
      bare
      trigger={(open, toggle) => (
        <button
          className={cx(styles.segment, !snap && styles.empty)}
          aria-expanded={open}
          aria-label={snap ? l10n.resourcesSemantics(formatCpu(snap.cpuPercent), formatBytes(snap.memoryBytes)) : l10n.resourcesViewer}
          title={l10n.resourcesTooltip}
          data-action="resources"
          onClick={toggle}
        >
          <Cpu size={13} />
          {snap ? l10n.resourcesLabel(formatCpu(snap.cpuPercent), formatBytes(snap.memoryBytes)) : l10n.resourcesLabelEmpty}
        </button>
      )}
    >
      {(close) => <ResourceViewer snap={snap} close={close} />}
    </Menu>
  );
}
