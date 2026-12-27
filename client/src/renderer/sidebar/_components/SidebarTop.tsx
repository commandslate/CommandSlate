// The thread list's top: the title bar, which leaves the traffic lights their
// room on macOS and holds back, forward and the toggle (with the menus'
// button before them on Linux and Windows). Search is in the bottom bar and Insights
// opens from the foot. The spaces themselves are on the rail below.
import { ArrowLeft, ArrowRight, Menu as MenuIcon, PanelLeft, X } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { goBack, goForward, useNavHistory } from "../../lib/navHistory.ts";
import { CAPABILITIES, toggleSidebar, useStore } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { useFlyoverClose } from "../../ui/Flyover.tsx";
import styles from "./SidebarTop.module.scss";

export function SidebarTop() {
  const platform = useStore((s) => s.machine?.platform);
  const flyoverClose = useFlyoverClose();
  const { canBack, canForward } = useNavHistory();

  return (
    <div className={styles.top}>
      {/* A browser tab has no traffic lights to make room for, and no menu bar of the app's. */}
      <div className={cx(styles.bar, platform === "darwin" && CAPABILITIES.windows && styles.underLights)}>
        {/* Linux and Windows hide the menu bar under this row, so its menus open from here. */}
        {(platform === "linux" || platform === "win32") && CAPABILITIES.windows && (
          <button
            className={styles.control}
            title={l10n.menu.button}
            aria-label={l10n.menu.button}
            aria-haspopup="menu"
            data-action="app-menu"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              window.commandslate.popupMenu(box.left, box.bottom + 4);
            }}
          >
            <MenuIcon size={15} />
          </button>
        )}
        <div className={styles.lead}>
          <button className={styles.control} title={l10n.navBack} aria-label={l10n.navBack} data-action="nav-back" disabled={!canBack} onClick={goBack}>
            <ArrowLeft size={15} />
          </button>
          <button className={styles.control} title={l10n.navForward} aria-label={l10n.navForward} data-action="nav-forward" disabled={!canForward} onClick={goForward}>
            <ArrowRight size={15} />
          </button>
        </div>
        {/* Over the view it is the flyover's close, an X as a dialog's is. */}
        <button
          className={styles.control}
          title={flyoverClose ? l10n.threadListClose : l10n.toggleSidebar}
          aria-label={flyoverClose ? l10n.threadListClose : l10n.toggleSidebar}
          data-action="sidebar-toggle"
          data-flyover-close={flyoverClose ? "" : undefined}
          onClick={flyoverClose ?? toggleSidebar}
        >
          {flyoverClose ? <X size={15} /> : <PanelLeft size={15} />}
        </button>
      </div>
    </div>
  );
}
