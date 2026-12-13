import { CircleAlert, CircleCheck, TriangleAlert, X } from "lucide-react";
import { useEffect } from "react";

import { l10n } from "../../l10n.ts";
import { dismissNotice, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./NoticeToast.module.scss";

/** How long a notice with nothing to act on stays. */
const STAYS_MS = 9000;

const ICONS = { success: CircleCheck, warning: TriangleAlert, error: CircleAlert };

/**
 * What the last action outside a chat came to, at the window's foot. It
 * goes on its own unless it carries something to copy.
 */
export function NoticeToast() {
  const notice = useStore((s) => s.notice);
  useEffect(() => {
    if (!notice || notice.copy) return;
    const timer = window.setTimeout(dismissNotice, notice.ms ?? STAYS_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const Icon = ICONS[notice.tone];
  const { copy, action, also } = notice;
  return (
    <div className={styles.toast} role="status" data-notice={notice.tone}>
      <Icon size={16} className={styles.icon} />
      <div className={styles.lines}>
        {notice.lines.map((line, index) => (
          <p key={index}>{line}</p>
        ))}
        {(copy || action) && (
          <div className={styles.actions}>
            {copy && (
              <Button data-action="copy-notice" onClick={() => void navigator.clipboard.writeText(copy).catch(() => undefined)}>
                {l10n.threadMergeCopyInstructions}
              </Button>
            )}
            {action && (
              <Button
                data-action="notice-action"
                onClick={() => {
                  dismissNotice();
                  action.run();
                }}
              >
                {action.label}
              </Button>
            )}
            {also && (
              <Button
                data-action="notice-also"
                onClick={() => {
                  dismissNotice();
                  also.run();
                }}
              >
                {also.label}
              </Button>
            )}
          </div>
        )}
      </div>
      <IconButton title={l10n.dismiss} data-action="dismiss-notice" onClick={dismissNotice}>
        <X size={14} />
      </IconButton>
    </div>
  );
}
